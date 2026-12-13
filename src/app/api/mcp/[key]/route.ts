import { createDrizzleRateLimiter } from "../../../../server/analysis/drizzle-rate-limiter";
import {
  PASSPORT_MCP_LEGACY_RATE_LIMIT_PREFIX,
  PASSPORT_MCP_RATE_LIMIT_MAX,
  PASSPORT_MCP_RATE_LIMIT_WINDOW_MS,
  handlePassportRequest,
} from "../../../../server/passport-mcp/handler";
import { readPassportMcpConfig } from "../../../../server/passport-mcp/link";
import { createLoadHand } from "../../../../server/passport-mcp/load";
import { log } from "../../../../server/log";

/** Error class only: a message could carry data, and the key is in the URL. */
function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Hand-passport MCP connector (2026-12-13, candidate, 未拍板): the signed link
 * a claude.ai custom connector is added with. Off unless `PASSPORT_MCP_SECRET`
 * and `PASSPORT_MCP_USERS` are set (src/server/passport-mcp/link.ts).
 */
export const dynamic = "force-dynamic";

async function handle(
  request: Request,
  context: { params: Promise<{ key: string }> },
): Promise<Response> {
  const { key } = await context.params;
  return handlePassportRequest(request, key, {
    config: readPassportMcpConfig({
      PASSPORT_MCP_SECRET: process.env.PASSPORT_MCP_SECRET,
      PASSPORT_MCP_USERS: process.env.PASSPORT_MCP_USERS,
    }),
    limiter: createDrizzleRateLimiter({
      windowMs: PASSPORT_MCP_RATE_LIMIT_WINDOW_MS,
      limit: PASSPORT_MCP_RATE_LIMIT_MAX,
      // Its own budget, apart from the OAuth route's `mcp:` (hardening
      // 2026-12-13, candidate).
      keyPrefix: PASSPORT_MCP_LEGACY_RATE_LIMIT_PREFIX,
    }),
    buildDeps: (userId) => ({
      loadHand: createLoadHand(userId),
      siteOrigin: new URL(request.url).origin,
      onToolError: (tool, error) =>
        log.error("passport_mcp.tool_failed", { tool, kind: errorKind(error) }),
    }),
    onError: (stage, error) =>
      log.error("passport_mcp.failed", { stage, kind: errorKind(error) }),
  });
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;
