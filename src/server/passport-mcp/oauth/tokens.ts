/**
 * Authorization codes, access tokens and refresh tokens (spec 4.2 and 4.5;
 * lifetimes from decisions 2026-12-13). All candidate, 未拍板.
 *
 *  - code    `pco1`: 120 s, plus a 10 s grace on `exp` (the store row uses
 *                     the same exp + 10 s, red-team 9a)
 *  - access  `pat1`: 1 hour, never past its grant row
 *  - refresh `prt1`: 15 days, sliding on every refresh, family capped at
 *                     90 days: `exp = min(now + 15d, fiat + 90d)`
 *
 * Every time is an integer number of epoch seconds. A token's family (`fam`)
 * is `<code iat, base36>.<code jti>` of the code that started it
 * (`makeFamilyId`); `fiat` is when that code was redeemed.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { nowSeconds, type OAuthConfig, type OAuthRuntime } from "./config";
import { clientIdHash } from "./clients";
import { open, seal } from "./seal";
import { CLOCK_SKEW_S } from "./ticket";

export const CODE_TTL_S = 120;
export const CODE_GRACE_S = 10;
export const ACCESS_TTL_S = 3600;
export const REFRESH_TTL_S = 15 * 24 * 60 * 60;
export const FAMILY_MAX_S = 90 * 24 * 60 * 60;

const JTI = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
/**
 * A family id: `<base36 seconds>.<jti>` (`makeFamilyId`), the same with
 * `.w` when the grant includes `passport:report` (2026-12-15, candidate), or
 * a bare jti for a family started before the time format (hardening
 * 2026-12-13). Older ids still open, so tokens issued before stay valid.
 */
const FAM = z
  .string()
  .regex(/^(?:[0-9a-z]{1,10}\.[A-Za-z0-9_-]{22}(?:\.w)?|[A-Za-z0-9_-]{22})$/);
const SECONDS = z.number().int().nonnegative();

/** `b64url(sha256(token))`: the only form of a token the database ever holds. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("base64url");
}

export function newJti(runtime: Pick<OAuthRuntime, "randomBytes">): string {
  return runtime.randomBytes(16).toString("base64url");
}

// ---- code -----------------------------------------------------------------

const codeSchema = z.strictObject({
  jti: JTI,
  cid: z.string(),
  ru: z.string(),
  cc: z.string(),
  res: z.string(),
  sc: z.string(),
  uid: z.string().min(1),
  iat: SECONDS,
  exp: SECONDS,
});
export type CodePayload = z.infer<typeof codeSchema>;

export function mintCode(
  input: {
    uid: string;
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    resource: string;
    scope: string;
  },
  config: OAuthConfig,
  runtime: OAuthRuntime,
): { code: string; payload: CodePayload } {
  const iat = nowSeconds(runtime);
  const payload: CodePayload = {
    jti: newJti(runtime),
    cid: clientIdHash(input.clientId),
    ru: input.redirectUri,
    cc: input.codeChallenge,
    res: input.resource,
    sc: input.scope,
    uid: input.uid,
    iat,
    exp: iat + CODE_TTL_S,
  };
  return { code: seal("pco1", payload, config, runtime), payload };
}

/** When the code's store row stops counting: exp + the 10 s grace. */
export function codeRowExpiry(payload: Pick<CodePayload, "exp">): Date {
  return new Date((payload.exp + CODE_GRACE_S) * 1000);
}

export function openCode(
  code: string,
  config: OAuthConfig,
  runtime: Pick<OAuthRuntime, "now">,
): CodePayload | null {
  const p = open("pco1", code, config, codeSchema);
  if (!p) return null;
  const now = nowSeconds(runtime);
  if (!(now < p.exp + CODE_GRACE_S)) return null;
  if (p.iat > now + CLOCK_SKEW_S) return null;
  return p;
}

// ---- access ---------------------------------------------------------------

const accessSchema = z.strictObject({
  sub: z.string().min(1),
  aud: z.string(),
  iss: z.string(),
  cid: z.string(),
  sc: z.string(),
  fam: FAM,
  iat: SECONDS,
  exp: SECONDS,
});
export type AccessPayload = z.infer<typeof accessSchema>;

/** Never outlives its grant row: `exp = min(now + 1h, notAfter)`. */
export function mintAccess(
  input: {
    sub: string;
    cid: string;
    sc: string;
    fam: string;
    notAfter: number;
  },
  config: OAuthConfig,
  runtime: OAuthRuntime,
): { token: string; payload: AccessPayload; expiresIn: number } {
  const iat = nowSeconds(runtime);
  const exp = Math.min(iat + ACCESS_TTL_S, input.notAfter);
  const payload: AccessPayload = {
    sub: input.sub,
    aud: config.resource,
    iss: config.issuer,
    cid: input.cid,
    sc: input.sc,
    fam: input.fam,
    iat,
    exp,
  };
  return {
    token: seal("pat1", payload, config, runtime),
    payload,
    expiresIn: Math.max(0, exp - iat),
  };
}

export function openAccess(
  token: string,
  config: OAuthConfig,
  runtime: Pick<OAuthRuntime, "now">,
): AccessPayload | null {
  const p = open("pat1", token, config, accessSchema);
  if (!p) return null;
  const now = nowSeconds(runtime);
  if (p.aud !== config.resource || p.iss !== config.issuer) return null;
  if (!(now < p.exp)) return null;
  if (p.iat > now + CLOCK_SKEW_S) return null;
  return p;
}

// ---- refresh --------------------------------------------------------------

const refreshSchema = z.strictObject({
  sub: z.string().min(1),
  cid: z.string(),
  sc: z.string(),
  res: z.string(),
  fam: FAM,
  fiat: SECONDS,
  jti: JTI,
  iat: SECONDS,
  exp: SECONDS,
});
export type RefreshPayload = z.infer<typeof refreshSchema>;

/** `min(now + 15d, fiat + 90d)`: sliding, with the family cap. */
export function refreshExpiry(now: number, fiat: number): number {
  return Math.min(now + REFRESH_TTL_S, fiat + FAMILY_MAX_S);
}

/**
 * A new refresh token for the family, or null when the family cap has been
 * reached (`exp <= now`): the caller answers invalid_grant without rotating.
 */
export function mintRefresh(
  input: {
    sub: string;
    cid: string;
    sc: string;
    res: string;
    fam: string;
    fiat: number;
  },
  config: OAuthConfig,
  runtime: OAuthRuntime,
): { token: string; payload: RefreshPayload } | null {
  const iat = nowSeconds(runtime);
  const exp = refreshExpiry(iat, input.fiat);
  if (exp <= iat) return null;
  const payload: RefreshPayload = {
    sub: input.sub,
    cid: input.cid,
    sc: input.sc,
    res: input.res,
    fam: input.fam,
    fiat: input.fiat,
    jti: newJti(runtime),
    iat,
    exp,
  };
  return { token: seal("prt1", payload, config, runtime), payload };
}

export function openRefresh(
  token: string,
  config: OAuthConfig,
  runtime: Pick<OAuthRuntime, "now">,
): RefreshPayload | null {
  const p = open("prt1", token, config, refreshSchema);
  if (!p) return null;
  const now = nowSeconds(runtime);
  if (!(now < p.exp)) return null;
  if (p.iat > now + CLOCK_SKEW_S) return null;
  return p;
}
