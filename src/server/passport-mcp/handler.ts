import "server-only";
import type { RateLimiter } from "../scans/rate-limit-config";
import { verifyPassportKey, type PassportMcpConfig } from "./link";
import { handleMcpPost, type PassportDeps } from "./protocol";

/** Per user: enough for a demo conversation, not for scraping. Candidate. */
export const PASSPORT_MCP_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
export const PASSPORT_MCP_RATE_LIMIT_MAX = 60;
/** `rate_limits` key prefix of the public OAuth route `/api/mcp`. */
export const PASSPORT_MCP_RATE_LIMIT_PREFIX = "mcp:";
/**
 * Key prefix of the legacy signed-link route `/api/mcp/[key]` (hardening
 * 2026-12-13, candidate, 未拍板): its own budget. That route still counts
 * every request, card reads and initialize included (decisions #10 keeps its
 * behaviour), so sharing `mcp:` with the OAuth route would let one member's
 * legacy card reads eat that member's OAuth tools/call budget.
 */
export const PASSPORT_MCP_LEGACY_RATE_LIMIT_PREFIX = "mcp-legacy:";

/**
 * Browsers that may call the connector directly. Assistant platforms call
 * from their servers and send no Origin; a browser page on any other origin
 * is refused (MCP Streamable HTTP: servers must validate Origin).
 */
export const ALLOWED_ORIGINS: ReadonlySet<string> = new Set([
  "https://claude.ai",
  "https://claude.com",
]);

export interface PassportHandlerDeps {
  /** null = the connector is off. */
  config: PassportMcpConfig | null;
  limiter: RateLimiter;
  buildDeps: (userId: string) => PassportDeps;
  /** Records an internal failure by stage and error class only. */
  onError?: (stage: string, error: unknown) => void;
}

function bare(status: number, headers?: HeadersInit): Response {
  return new Response(null, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

/**
 * `/api/mcp/{key}`. Off, a bad key and an unlisted user all get the same empty
 * 404, so a probe cannot tell them apart or find a user. (The endpoint itself
 * can be seen to exist: Next answers OPTIONS and unknown methods here.) Only then: POST
 * only (405), Origin check (403), per-user rate limit (429), then MCP.
 */
export async function handlePassportRequest(
  request: Request,
  key: string,
  deps: PassportHandlerDeps,
): Promise<Response> {
  if (!deps.config) return bare(404);
  const userId = verifyPassportKey(deps.config, key);
  if (!userId) return bare(404);
  if (request.method !== "POST") return bare(405, { allow: "POST" });
  const origin = request.headers.get("origin");
  if (origin !== null && !ALLOWED_ORIGINS.has(origin)) return bare(403);
  let allowed: boolean;
  try {
    allowed = await deps.limiter.allow(userId);
  } catch (error) {
    deps.onError?.("limiter", error);
    return bare(503);
  }
  if (!allowed) return bare(429);
  return handleMcpPost(request, deps.buildDeps(userId));
}
