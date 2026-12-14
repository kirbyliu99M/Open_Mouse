/**
 * `POST /api/oauth/token` (spec 3.5 with decisions 2026-12-13 and red-team
 * 4, 5, 9; candidate, 未拍板). Clock, randomness, store and limiter are
 * injected.
 *
 * authorization_code: client → decrypt code (exp + 10 s) → client hash →
 * exact redirect_uri → `code.res === config.resource` → resource → PKCE → limiter → ONE statement that
 * consumes the code, checks the user and inserts the grant (red-team 9d).
 * The code is consumed only AFTER PKCE passes, so a stolen code cannot be
 * burnt by someone without the verifier.
 *
 * refresh_token: client → decrypt (exp) → client hash,
 * `rt.res === config.resource`, scope subset, canonical resource (9b) → family cap (`min(now+15d, fiat+90d) <= now` →
 * invalid_grant without rotating, 9c) → limiter → rotate in one statement.
 * A replay inside the 60 s grace is refused without revoking; outside it the
 * family is revoked (decisions #3).
 *
 * `last_active_at` is NOT touched here (decisions #6 / red-team 5): only a
 * successful tools/call counts as activity.
 */
import type { RateLimiter } from "../../scans/rate-limit-config";
import {
  PASSPORT_SCOPE,
  canonicalResource,
  isUserAllowed,
  nowSeconds,
  type OAuthConfig,
  type OAuthRuntime,
} from "./config";
import { canReport, hasScope, wantsRefreshToken } from "./authorize-params";
import { clientIdHash, resolveClient } from "./clients";
import { makeFamilyId, type GrantStore } from "./grant-store";
import { verifyPkce } from "./pkce";
import {
  ACCESS_TTL_S,
  hashToken,
  mintAccess,
  mintRefresh,
  openCode,
  openRefresh,
} from "./tokens";

export const MAX_TOKEN_BODY_BYTES = 8 * 1024;
/** Per user, candidate (spec 3.5): never keyed on IP, Claude calls from shared egress. */
export const OAUTH_TOKEN_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
export const OAUTH_TOKEN_RATE_LIMIT_MAX = 30;

export interface TokenDeps {
  config: OAuthConfig | null;
  store: Pick<GrantStore, "redeemCode" | "rotateRefresh" | "revokeFamily">;
  runtime: OAuthRuntime;
  /** Keyed by user id after a token decrypts; optional so tests can omit it. */
  limiter?: RateLimiter;
  onError?: (stage: string, error: unknown) => void;
}

const TOKEN_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
  pragma: "no-cache",
} as const;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: TOKEN_HEADERS });
}

/** Errors carry only a fixed code: never an echo of the input. */
function oauthError(error: string, status = 400): Response {
  return json(status, { error });
}

function single(form: URLSearchParams, name: string): string | null | false {
  const all = form.getAll(name);
  if (all.length > 1) return false;
  return all[0] ?? null;
}

async function readTokenForm(
  request: Request,
): Promise<URLSearchParams | null> {
  // startsWith: a client may add "; charset=UTF-8" (red-team 9e).
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!type.startsWith("application/x-www-form-urlencoded")) return null;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_TOKEN_BODY_BYTES) return null;
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > MAX_TOKEN_BODY_BYTES) return null;
  return new URLSearchParams(text);
}

export async function handleTokenRequest(
  request: Request,
  deps: TokenDeps,
): Promise<Response> {
  const { config } = deps;
  if (!config) return new Response(null, { status: 404 });
  if (request.method !== "POST") {
    return new Response(null, {
      status: 405,
      headers: { allow: "POST", "cache-control": "no-store" },
    });
  }
  const form = await readTokenForm(request);
  if (!form) return oauthError("invalid_request");
  for (const name of new Set(form.keys())) {
    if (form.getAll(name).length > 1) return oauthError("invalid_request");
  }
  const grantType = form.get("grant_type");
  if (grantType !== "authorization_code" && grantType !== "refresh_token") {
    return oauthError(
      grantType === null ? "invalid_request" : "unsupported_grant_type",
    );
  }
  const client = resolveClient(form.get("client_id"), config);
  if (!client) return oauthError("invalid_client", 401);
  return grantType === "authorization_code"
    ? redeem(form, client.clientId, config, deps)
    : refresh(form, client.clientId, config, deps);
}

async function limited(uid: string, deps: TokenDeps): Promise<Response | null> {
  if (!deps.limiter) return null;
  try {
    if (await deps.limiter.allow(uid)) return null;
  } catch (error) {
    deps.onError?.("token_limiter", error);
    return oauthError("server_error", 500);
  }
  return oauthError("temporarily_unavailable", 429);
}

async function redeem(
  form: URLSearchParams,
  clientId: string,
  config: OAuthConfig,
  deps: TokenDeps,
): Promise<Response> {
  const { runtime } = deps;
  const codeText = single(form, "code");
  if (!codeText) return oauthError("invalid_request");
  const code = openCode(codeText, config, runtime);
  if (!code) return oauthError("invalid_grant");
  if (code.cid !== clientIdHash(clientId)) return oauthError("invalid_grant");
  if (form.get("redirect_uri") !== code.ru) return oauthError("invalid_grant");
  // Always, whether or not the client sent `resource` (hardening 2026-12-13):
  // a code minted for another environment's resource is never redeemed here.
  if (code.res !== config.resource) return oauthError("invalid_grant");
  const resource = form.get("resource");
  if (resource !== null && canonicalResource(resource) !== code.res) {
    return oauthError("invalid_target");
  }
  const verifier = form.get("code_verifier");
  if (verifier === null || !verifyPkce(verifier, code.cc)) {
    return oauthError("invalid_grant");
  }
  if (!isUserAllowed(config, code.uid)) return oauthError("invalid_grant");
  const limit = await limited(code.uid, deps);
  if (limit) return limit;

  const now = nowSeconds(runtime);
  // The family id carries the code's issue time, for the account page's
  // 「連接時間」, and `.w` when the consent included passport:report (display
  // only, 2026-12-15); deterministic, so a replayed code revokes this same
  // family.
  const fam = makeFamilyId(code.iat, code.jti, canReport(code.sc));
  const cid = code.cid;
  const offline = wantsRefreshToken(code.sc);
  const rt = offline
    ? mintRefresh(
        { sub: code.uid, cid, sc: code.sc, res: code.res, fam, fiat: now },
        config,
        runtime,
      )
    : null;
  // Without offline_access the grant row still exists (access tokens are
  // checked against it) but holds a random hash that is never sent out, and
  // ends with the access token.
  const grantHash = rt
    ? hashToken(rt.token)
    : runtime.randomBytes(32).toString("base64url");
  const grantExp = rt ? rt.payload.exp : now + ACCESS_TTL_S;

  let outcome;
  try {
    outcome = await deps.store.redeemCode({
      uid: code.uid,
      jti: code.jti,
      codeHash: hashToken(codeText),
      fam,
      grantHash,
      grantExpires: new Date(grantExp * 1000),
    });
  } catch (error) {
    deps.onError?.("token_redeem", error);
    return oauthError("server_error", 500);
  }
  if (outcome === "replayed") {
    // OAuth 2.1 §4.1.3: a reused code revokes what it issued.
    try {
      await deps.store.revokeFamily(code.uid, fam);
    } catch (error) {
      deps.onError?.("token_revoke", error);
    }
    return oauthError("invalid_grant");
  }
  if (outcome !== "ok") return oauthError("invalid_grant");

  const at = mintAccess(
    { sub: code.uid, cid, sc: code.sc, fam, notAfter: grantExp },
    config,
    runtime,
  );
  return json(200, {
    access_token: at.token,
    token_type: "Bearer",
    expires_in: at.expiresIn,
    ...(rt ? { refresh_token: rt.token } : {}),
    scope: code.sc,
  });
}

async function refresh(
  form: URLSearchParams,
  clientId: string,
  config: OAuthConfig,
  deps: TokenDeps,
): Promise<Response> {
  const { runtime } = deps;
  const oldToken = single(form, "refresh_token");
  if (!oldToken) return oauthError("invalid_request");
  const rt = openRefresh(oldToken, config, runtime);
  if (!rt) return oauthError("invalid_grant");
  if (rt.cid !== clientIdHash(clientId)) return oauthError("invalid_grant");
  // Same as the code: the family must belong to THIS resource, whether or not
  // the request names one (hardening 2026-12-13).
  if (rt.res !== config.resource) return oauthError("invalid_grant");

  // Never wider than the family's consent (2026-12-15): a refresh token
  // minted before passport:report existed has no `passport:report` in `sc`,
  // so asking for it here is invalid_scope and its access tokens stay
  // read-only. Only a new consent adds it.
  let scope = rt.sc;
  const asked = form.get("scope");
  if (asked !== null) {
    const wanted = asked.split(" ").filter((s) => s.length > 0);
    if (wanted.length === 0 || !wanted.every((s) => hasScope(rt.sc, s))) {
      return oauthError("invalid_scope");
    }
    scope = [...new Set(wanted)].sort().join(" ");
  }
  if (!hasScope(scope, PASSPORT_SCOPE)) return oauthError("invalid_scope");
  const resource = form.get("resource");
  if (resource !== null && canonicalResource(resource) !== rt.res) {
    return oauthError("invalid_target");
  }
  if (!isUserAllowed(config, rt.sub)) return oauthError("invalid_grant");

  // The new refresh token keeps the family's full scope; only the access
  // token is narrowed. null = the 90-day family cap is reached: no rotation.
  const next = mintRefresh(
    {
      sub: rt.sub,
      cid: rt.cid,
      sc: rt.sc,
      res: rt.res,
      fam: rt.fam,
      fiat: rt.fiat,
    },
    config,
    runtime,
  );
  if (!next) return oauthError("invalid_grant");
  const limit = await limited(rt.sub, deps);
  if (limit) return limit;

  let outcome;
  try {
    outcome = await deps.store.rotateRefresh({
      uid: rt.sub,
      fam: rt.fam,
      oldHash: hashToken(oldToken),
      newHash: hashToken(next.token),
      newExpires: new Date(next.payload.exp * 1000),
    });
  } catch (error) {
    deps.onError?.("token_rotate", error);
    return oauthError("server_error", 500);
  }
  if (outcome === "replay") {
    try {
      await deps.store.revokeFamily(rt.sub, rt.fam);
    } catch (error) {
      deps.onError?.("token_revoke", error);
    }
    return oauthError("invalid_grant");
  }
  if (outcome !== "ok") return oauthError("invalid_grant");

  const at = mintAccess(
    {
      sub: rt.sub,
      cid: rt.cid,
      sc: scope,
      fam: rt.fam,
      notAfter: next.payload.exp,
    },
    config,
    runtime,
  );
  return json(200, {
    access_token: at.token,
    token_type: "Bearer",
    expires_in: at.expiresIn,
    refresh_token: next.token,
    scope,
  });
}
