/**
 * `POST /api/mcp`: the public, OAuth-protected hand-passport connector (spec
 * 3.1, 4.6 and 5.7 with decisions 2026-12-13; candidate, 未拍板).
 *
 * Order: config (404) → method (405) → Origin (403) → bearer token (401 with
 * WWW-Authenticate, even for `initialize`: Claude starts sign-in only on a
 * 401) → scope (403) → allow list → one query for user + grant (401; a
 * database error is 503, so Claude does not ask the user to sign in again)
 * → body read ONCE → per-user limiter for counted methods (429) → MCP.
 *
 * The identity is the token's `sub` and nothing else; it goes straight to
 * the same `buildDeps(userId)` the legacy route uses. Tokens are read from
 * the Authorization header only, never from the query or body.
 *
 * `passport:report` (2026-12-15, Kirby's option B; candidate, 未拍板): a
 * token without it still calls every tool, but `saveOutcome` is removed
 * before the protocol layer sees the deps, so `report_outcome` cannot store
 * anything, and it answers with how to reconnect (`reportNeedsReconnect`).
 * Not a 403 step-up: Claude's handling of that was not verified here.
 */
import { ALLOWED_ORIGINS } from "./handler";
import { handleParsedMcp, readMcpBody, type PassportDeps } from "./protocol";
import type { RateLimiter } from "../scans/rate-limit-config";
import {
  PASSPORT_SCOPE,
  isUserAllowed,
  type OAuthConfig,
  type OAuthRuntime,
} from "./oauth/config";
import { canReport, hasScope } from "./oauth/authorize-params";
import type { GrantStore } from "./oauth/grant-store";
import { buildWwwAuthenticate, type BearerChallenge } from "./oauth/metadata";
import { MAX_TOKEN_LENGTH } from "./oauth/seal";
import { openAccess } from "./oauth/tokens";

/**
 * Methods that still need a valid token but do not use up the per-user
 * budget (decisions #12): the card's resources/read would otherwise roughly
 * double the count. tools/call and anything unknown are counted.
 */
export const UNCOUNTED_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "ping",
  "tools/list",
  "resources/list",
  "resources/read",
  "resources/templates/list",
]);

export interface BearerHandlerDeps {
  config: OAuthConfig | null;
  store: Pick<GrantStore, "checkAccess">;
  limiter: RateLimiter;
  runtime: Pick<OAuthRuntime, "now">;
  buildDeps: (userId: string) => PassportDeps;
  /**
   * The throttled `last_active_at` write, after a successful tools/call only
   * (decisions #6). Optional; errors are swallowed by the protocol layer.
   */
  recordActivity?: (userId: string) => Promise<void>;
  /** Stage and error class only. */
  onError?: (stage: string, error: unknown) => void;
}

export type ParsedBearer =
  | { kind: "missing" }
  | { kind: "malformed" }
  | { kind: "token"; token: string };

const BEARER = /^Bearer +([A-Za-z0-9\-._~+/]+=*) *$/i;

/**
 * The Authorization header, read as RFC 6750 §2.1. Another scheme (Basic)
 * counts as no credentials, so the 401 carries no error code (§3.1).
 */
export function parseBearer(header: string | null): ParsedBearer {
  if (header === null) return { kind: "missing" };
  const value = header.trim();
  if (value.length === 0) return { kind: "missing" };
  if (!/^bearer(\s|$)/i.test(value)) return { kind: "missing" };
  if (value.length > MAX_TOKEN_LENGTH + 16) return { kind: "malformed" };
  const match = BEARER.exec(value);
  if (!match) return { kind: "malformed" };
  return { kind: "token", token: match[1]! };
}

/** Whether this parsed JSON-RPC message uses up the per-user budget. */
export function isCountedMessage(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  if (Array.isArray(message)) return false; // refused with 400 anyway
  const method = (message as { method?: unknown }).method;
  if (typeof method !== "string") return false; // a client response
  if (!("id" in message)) return false; // a notification
  return !UNCOUNTED_METHODS.has(method);
}

function bare(status: number, headers?: Record<string, string>): Response {
  return new Response(null, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

function challenge(
  config: OAuthConfig,
  status: 401 | 403,
  kind: BearerChallenge,
): Response {
  return bare(status, {
    "www-authenticate": buildWwwAuthenticate(config, kind),
  });
}

export async function handleBearerMcpRequest(
  request: Request,
  deps: BearerHandlerDeps,
): Promise<Response> {
  const { config } = deps;
  if (!config) return bare(404);
  if (request.method !== "POST") return bare(405, { allow: "POST" });
  const origin = request.headers.get("origin");
  if (origin !== null && !ALLOWED_ORIGINS.has(origin)) return bare(403);

  const bearer = parseBearer(request.headers.get("authorization"));
  if (bearer.kind === "missing") return challenge(config, 401, "missing");
  if (bearer.kind === "malformed") {
    return challenge(config, 401, "invalid_token");
  }
  const access = openAccess(bearer.token, config, deps.runtime);
  if (!access) return challenge(config, 401, "invalid_token");
  if (!hasScope(access.sc, PASSPORT_SCOPE)) {
    return challenge(config, 403, "insufficient_scope");
  }
  if (!isUserAllowed(config, access.sub)) {
    return challenge(config, 401, "invalid_token");
  }
  let state: { userExists: boolean; grantActive: boolean };
  try {
    state = await deps.store.checkAccess(access.sub, access.fam);
  } catch (error) {
    deps.onError?.("check_access", error);
    return bare(503);
  }
  if (!state.userExists || !state.grantActive) {
    return challenge(config, 401, "invalid_token");
  }

  const body = await readMcpBody(request);
  if (!body.ok) return body.response;
  if (isCountedMessage(body.message)) {
    let allowed: boolean;
    try {
      allowed = await deps.limiter.allow(access.sub);
    } catch (error) {
      deps.onError?.("limiter", error);
      return bare(503);
    }
    if (!allowed) return bare(429);
  }

  const sub = access.sub;
  const built = deps.buildDeps(sub);
  // Old tokens (issued before passport:report existed) land here too.
  const base: PassportDeps = canReport(access.sc)
    ? built
    : { ...built, saveOutcome: undefined, reportNeedsReconnect: true };
  const recordActivity = deps.recordActivity;
  const passportDeps: PassportDeps = recordActivity
    ? {
        ...base,
        onToolSuccess: async (tool) => {
          await base.onToolSuccess?.(tool);
          await recordActivity(sub);
        },
      }
    : base;
  return handleParsedMcp(body.message, request.headers, passportDeps);
}
