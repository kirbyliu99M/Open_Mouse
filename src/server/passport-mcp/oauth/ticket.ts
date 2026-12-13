/**
 * The consent ticket (spec 4.4, candidate, 未拍板): a sealed `pct1` token put
 * in a hidden field of the consent form. It binds the signed-in user and the
 * exact request parameters, and lives 10 minutes (decisions 2026-12-13).
 * Re-submitting the same ticket is allowed (a reload); each submit mints a new
 * one-time code.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { nowSeconds, type OAuthConfig, type OAuthRuntime } from "./config";
import type { AuthorizeRequest } from "./authorize-params";
import { open, seal } from "./seal";

export const TICKET_TTL_S = 600;
/** Allowed clock skew on `iat`, shared by every token type. */
export const CLOCK_SKEW_S = 30;

const ticketSchema = z.strictObject({
  uid: z.string().min(1),
  rq: z.string().min(1),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().nonnegative(),
});

/** `b64url(sha256(JSON.stringify([...])))` over every parameter the code will carry. */
export function requestHash(
  req: Pick<
    AuthorizeRequest,
    | "clientId"
    | "redirectUri"
    | "state"
    | "codeChallenge"
    | "codeChallengeMethod"
    | "resource"
    | "scope"
  >,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        req.clientId,
        req.redirectUri,
        req.state ?? "",
        req.codeChallenge,
        req.codeChallengeMethod,
        req.resource,
        req.scope,
      ]),
      "utf8",
    )
    .digest("base64url");
}

export function mintTicket(
  input: { uid: string; rq: string },
  config: OAuthConfig,
  runtime: OAuthRuntime,
): string {
  const iat = nowSeconds(runtime);
  return seal(
    "pct1",
    { uid: input.uid, rq: input.rq, iat, exp: iat + TICKET_TTL_S },
    config,
    runtime,
  );
}

/** Whether the ticket is genuine, unexpired, for this user and this exact request. */
export function verifyTicket(
  ticket: string | null | undefined,
  expected: { uid: string; rq: string },
  config: OAuthConfig,
  runtime: Pick<OAuthRuntime, "now">,
): boolean {
  if (typeof ticket !== "string") return false;
  const t = open("pct1", ticket, config, ticketSchema);
  if (!t) return false;
  const now = nowSeconds(runtime);
  return (
    t.uid === expected.uid &&
    t.rq === expected.rq &&
    now < t.exp &&
    t.iat <= now + CLOCK_SKEW_S
  );
}
