import { getDb } from "../../../db/client";
import { recordAssistantActivity } from "../../../server/account/activity";
import { createDrizzleRateLimiter } from "../../../server/analysis/drizzle-rate-limiter";
import { log } from "../../../server/log";
import { handleBearerMcpRequest } from "../../../server/passport-mcp/bearer-handler";
import {
  PASSPORT_MCP_RATE_LIMIT_MAX,
  PASSPORT_MCP_RATE_LIMIT_PREFIX,
  PASSPORT_MCP_RATE_LIMIT_WINDOW_MS,
} from "../../../server/passport-mcp/handler";
import { createLoadHand } from "../../../server/passport-mcp/load";
import { createDrizzlePassportOutcomeRepo } from "../../../server/passport-mcp/outcome-repo";
import { saveOutcome } from "../../../server/passport-mcp/outcomes";
import { createDrizzleSurveyRepo } from "../../../server/survey/drizzle-repo";
import { systemRuntime } from "../../../server/passport-mcp/oauth/config";
import { createDrizzleGrantStore } from "../../../server/passport-mcp/oauth/drizzle-grant-store";
import {
  errorKind,
  oauthConfigFromEnv,
} from "../../../server/passport-mcp/oauth/env";

/**
 * `POST /api/mcp`: the public hand-passport connector, protected by OAuth
 * (spec 3.1, decisions 2026-12-13; candidate, 未拍板). The connector URL is
 * exactly `${PASSPORT_OAUTH_ISSUER}/api/mcp`, no trailing slash. Everything is
 * decided in `handleBearerMcpRequest`; this file only wires the real
 * dependencies.
 *
 * Off (404) unless `PASSPORT_OAUTH_ISSUER` and `PASSPORT_OAUTH_KEYS` are
 * set. GET and DELETE get 405 (no SSE stream). No database client is even
 * built before the bearer token has been checked: the store, the limiter and
 * the activity write are all created lazily, on first use.
 *
 * The legacy signed-link route `/api/mcp/[key]` is a separate route and is
 * untouched (decisions #10).
 */
export const dynamic = "force-dynamic";

async function handle(request: Request): Promise<Response> {
  const config = oauthConfigFromEnv();
  const siteOrigin = config?.issuer ?? "";
  return handleBearerMcpRequest(request, {
    config,
    store: {
      checkAccess: (sub, fam) =>
        createDrizzleGrantStore().checkAccess(sub, fam),
    },
    limiter: {
      allow: (key) =>
        createDrizzleRateLimiter({
          windowMs: PASSPORT_MCP_RATE_LIMIT_WINDOW_MS,
          limit: PASSPORT_MCP_RATE_LIMIT_MAX,
          keyPrefix: PASSPORT_MCP_RATE_LIMIT_PREFIX,
        }).allow(key),
    },
    runtime: systemRuntime,
    // The fixed issuer, never `request.url` (spec 0, red-team 12): links and
    // card images point at the same origin whichever host served the call.
    // `assetOrigin` must be set too, or image URLs and the card's CSP
    // `resourceDomains` fall back to the hard-coded SITE_URL.
    buildDeps: (userId) => ({
      loadHand: createLoadHand(userId),
      siteOrigin,
      assetOrigin: siteOrigin,
      onToolError: (tool, error) =>
        log.error("passport_mcp.tool_failed", { tool, kind: errorKind(error) }),
      // report_outcome (2026-12-15, candidate, 未拍板): this route only; the
      // legacy signed-link route keeps answering that nothing is saved.
      saveOutcome: (scanId, slug, report) =>
        saveOutcome(
          {
            outcomes: createDrizzlePassportOutcomeRepo(),
            survey: createDrizzleSurveyRepo(),
            onSurveyError: (error) =>
              log.error("passport_mcp.outcome_survey_failed", {
                kind: errorKind(error),
              }),
          },
          userId,
          scanId,
          slug,
          report,
        ),
    }),
    // Only after a tools/call that succeeded (decisions #6), 24-hour throttle.
    recordActivity: (userId) => recordAssistantActivity(getDb, userId),
    onError: (stage, error) =>
      log.error("passport_mcp.failed", { stage, kind: errorKind(error) }),
  });
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;
