import "server-only";
import type { RateLimiter } from "../scans/rate-limit-config";
import { verifyPassportKey, type PassportMcpConfig } from "./link";
import { handleMcpPost, type PassportDeps } from "./protocol";

/** Per user: enough for a demo conversation, not for scraping. Candidate. */
export const PASSPORT_MCP_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
export const PASSPORT_MCP_RATE_LIMIT_MAX = 60;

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
}

function bare(status: number, headers?: HeadersInit): Response {
  return new Response(null, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

/**
 * `/api/mcp/{key}`. Off, a bad key and an unlisted user all get the same 404
 * as a path that does not exist, so a probe learns nothing. Only then: POST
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
  if (!(await deps.limiter.allow(userId))) return bare(429);
  return handleMcpPost(request, deps.buildDeps(userId));
}
