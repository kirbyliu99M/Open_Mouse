/**
 * The authorization request (spec 3.3 steps 1–3, candidate, 未拍板), parsed
 * by one pure function used by both the GET page and the consent POST.
 *
 * Two kinds of failure, never mixed up:
 *  - "error-page": the client or redirect URI cannot be trusted, so we must
 *    NEVER redirect (OAuth 2.1: exact redirect URI match). No URL is built.
 *  - "redirect-error": the client and redirect URI are fine; the error goes
 *    back to the redirect URI with `error`, `state` and `iss`.
 */
import {
  OFFLINE_SCOPE,
  PASSPORT_SCOPE,
  REPORT_SCOPE,
  RESOURCE_SCOPES,
  SUPPORTED_SCOPES,
  canonicalResource,
  type OAuthConfig,
} from "./config";
import { resolveClient, type ResolvedClient } from "./clients";
import { isValidChallenge } from "./pkce";

export const MAX_STATE_LENGTH = 1024;
/**
 * RFC 6749 appendix A: `state = 1*VSCHAR`, VSCHAR = %x20-7E (an empty value is
 * tolerated, as before). Anything else (CR/LF, a lone surrogate, CJK) would
 * pass this GET but change on its way through the consent form (HTML
 * newline normalisation, UTF-8 replacement, a body over MAX_FORM_BYTES), so
 * the POST would fail with a misleading "expired" page. Refused up front
 * instead (hardening 2026-12-13, candidate). 1024 printable ASCII characters
 * encode to at most 3 KiB in the form, well inside MAX_FORM_BYTES.
 */
const STATE_RE = /^[\x20-\x7E]*$/;

export interface AuthorizeRequest {
  client: ResolvedClient;
  clientId: string;
  redirectUri: string;
  /** Echoed verbatim; null when the client sent none. */
  state: string | null;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  /** Canonical form; equals `config.resource`. */
  resource: string;
  /**
   * Space-separated, sorted, always includes `passport:read`; includes
   * `passport:report` unless the client asked for resource scopes without it
   * (`normaliseScope`).
   */
  scope: string;
}

export type ErrorPageReason =
  "unknown_client" | "bad_redirect_uri" | "duplicate_param";

export type AuthorizeParseResult =
  | { kind: "error-page"; reason: ErrorPageReason }
  | { kind: "redirect-error"; error: string; url: string }
  | { kind: "ok"; req: AuthorizeRequest };

export type ParamSource =
  | URLSearchParams
  | Readonly<Record<string, string | readonly string[] | undefined>>;

interface Param {
  value: string | null;
  duplicate: boolean;
}

function param(source: ParamSource, name: string): Param {
  if (source instanceof URLSearchParams) {
    const all = source.getAll(name);
    return { value: all[0] ?? null, duplicate: all.length > 1 };
  }
  const raw = source[name];
  if (raw === undefined) return { value: null, duplicate: false };
  if (typeof raw === "string") return { value: raw, duplicate: false };
  const list = raw as readonly string[];
  return { value: list[0] ?? null, duplicate: list.length > 1 };
}

/** `redirectUri` with the given query parameters appended (URLSearchParams encoding). */
export function buildRedirectUrl(
  redirectUri: string,
  params: Readonly<Record<string, string | null | undefined>>,
): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined) url.searchParams.set(k, v);
  }
  return url.toString();
}

/**
 * Normalised scope, or null when it asks for something we do not offer.
 *
 * The rule (2026-12-15, Kirby's option B; candidate, 未拍板):
 *  - `passport:read` is always granted: every tool needs it.
 *  - No resource scope asked (no `scope`, an empty one, or only
 *    `offline_access`) grants EVERY resource scope, so `passport:report` too.
 *    That is what Claude asks for anyway: its documented rule is "the `scope`
 *    of the 401's WWW-Authenticate, else the PRM `scopes_supported`, plus
 *    `offline_access` when the AS metadata lists it" (claude.com/docs,
 *    connectors/building/authentication, checked 2026-12-15). Our 401 and
 *    PRM both name `passport:read passport:report` (`./metadata.ts`), so a
 *    fresh connect from claude.ai asks for, and gets, both.
 *  - A client that names resource scopes gets exactly those (plus read): a
 *    client asking only `passport:read` gets a read-only connection, and
 *    `report_outcome` then stores nothing.
 * The consent screen shows the 「可以存到你的帳號」 section only when
 * `passport:report` is in the result.
 */
export function normaliseScope(raw: string | null): string | null {
  const asked = (raw ?? "").split(" ").filter((s) => s.length > 0);
  if (!asked.every((s) => (SUPPORTED_SCOPES as readonly string[]).includes(s)))
    return null;
  const namesResource = asked.some((s) =>
    (RESOURCE_SCOPES as readonly string[]).includes(s),
  );
  const granted = new Set([
    PASSPORT_SCOPE,
    ...(namesResource ? [] : RESOURCE_SCOPES),
    ...asked,
  ]);
  return [...granted].sort().join(" ");
}

export function hasScope(scope: string, wanted: string): boolean {
  return scope.split(" ").includes(wanted);
}

export function wantsRefreshToken(scope: string): boolean {
  return hasScope(scope, OFFLINE_SCOPE);
}

/**
 * Whether `report_outcome` may store (2026-12-15, candidate). A token or
 * grant issued before `passport:report` existed never has it: read-only.
 */
export function canReport(scope: string): boolean {
  return hasScope(scope, REPORT_SCOPE);
}

export function parseAuthorizeRequest(
  source: ParamSource,
  config: OAuthConfig,
): AuthorizeParseResult {
  const clientIdP = param(source, "client_id");
  const redirectP = param(source, "redirect_uri");
  if (clientIdP.duplicate || redirectP.duplicate) {
    return { kind: "error-page", reason: "duplicate_param" };
  }
  const client = resolveClient(clientIdP.value, config);
  if (!client) return { kind: "error-page", reason: "unknown_client" };
  const redirectUri = redirectP.value;
  if (redirectUri === null || !client.redirectUris.includes(redirectUri)) {
    return { kind: "error-page", reason: "bad_redirect_uri" };
  }

  const stateP = param(source, "state");
  // An overlong or non-VSCHAR state is not echoed: the error URL would carry
  // it to the client.
  const stateBad =
    stateP.value !== null &&
    (stateP.value.length > MAX_STATE_LENGTH || !STATE_RE.test(stateP.value));
  const state = stateP.duplicate || stateBad ? null : stateP.value;
  const fail = (error: string): AuthorizeParseResult => ({
    kind: "redirect-error",
    error,
    url: buildRedirectUrl(redirectUri, { error, state, iss: config.issuer }),
  });

  const responseType = param(source, "response_type");
  const challenge = param(source, "code_challenge");
  const method = param(source, "code_challenge_method");
  const resource = param(source, "resource");
  const scope = param(source, "scope");
  if (
    [responseType, challenge, method, resource, scope, stateP].some(
      (p) => p.duplicate,
    )
  ) {
    return fail("invalid_request");
  }
  if (responseType.value !== "code") return fail("unsupported_response_type");
  if (stateBad) return fail("invalid_request");
  if (
    method.value !== "S256" ||
    challenge.value === null ||
    !isValidChallenge(challenge.value)
  ) {
    return fail("invalid_request");
  }
  const canonical =
    resource.value === null ? null : canonicalResource(resource.value);
  if (canonical === null || canonical !== config.resource) {
    return fail("invalid_target");
  }
  const grantedScope = normaliseScope(scope.value);
  if (grantedScope === null) return fail("invalid_scope");

  return {
    kind: "ok",
    req: {
      client,
      clientId: client.clientId,
      redirectUri,
      state,
      codeChallenge: challenge.value,
      codeChallengeMethod: "S256",
      resource: canonical,
      scope: grantedScope,
    },
  };
}

/**
 * The authorize query rebuilt from validated fields only (spec 3.3 step 4),
 * for the sign-in `redirectTo`: stray parameters never ride along.
 */
export function buildAuthorizeQuery(req: AuthorizeRequest): string {
  const q = new URLSearchParams();
  q.set("response_type", "code");
  q.set("client_id", req.clientId);
  q.set("redirect_uri", req.redirectUri);
  if (req.state !== null) q.set("state", req.state);
  q.set("code_challenge", req.codeChallenge);
  q.set("code_challenge_method", req.codeChallengeMethod);
  q.set("resource", req.resource);
  q.set("scope", req.scope);
  return q.toString();
}
