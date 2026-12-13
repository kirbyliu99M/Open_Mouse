import { createDrizzleRateLimiter } from "../../../../server/analysis/drizzle-rate-limiter";
import { log } from "../../../../server/log";
import { systemRuntime } from "../../../../server/passport-mcp/oauth/config";
import { createDrizzleGrantStore } from "../../../../server/passport-mcp/oauth/drizzle-grant-store";
import {
  errorKind,
  oauthConfigFromEnv,
} from "../../../../server/passport-mcp/oauth/env";
import {
  OAUTH_TOKEN_RATE_LIMIT_MAX,
  OAUTH_TOKEN_RATE_LIMIT_WINDOW_MS,
  handleTokenRequest,
} from "../../../../server/passport-mcp/oauth/token-endpoint";

/**
 * `POST /api/oauth/token` (spec 3.5, decisions 2026-12-13; candidate,
 * 未拍板): authorization_code and refresh_token grants, form-encoded only,
 * `Cache-Control: no-store`. No CORS: Claude calls it from its servers. The
 * limiter is keyed by user id, and only after a token decrypts (Claude's
 * egress IPs are shared). `last_active_at` is not touched here (decisions #6).
 * The store and the limiter are built lazily, so a request that fails before
 * them costs no database work.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handleTokenRequest(request, {
    config: oauthConfigFromEnv(),
    store: {
      redeemCode: (input) => createDrizzleGrantStore().redeemCode(input),
      rotateRefresh: (input) => createDrizzleGrantStore().rotateRefresh(input),
      revokeFamily: (uid, fam) =>
        createDrizzleGrantStore().revokeFamily(uid, fam),
    },
    runtime: systemRuntime,
    limiter: {
      allow: (key) =>
        createDrizzleRateLimiter({
          windowMs: OAUTH_TOKEN_RATE_LIMIT_WINDOW_MS,
          limit: OAUTH_TOKEN_RATE_LIMIT_MAX,
          keyPrefix: "oauth-token:",
        }).allow(key),
    },
    onError: (stage, error) =>
      log.error("passport_oauth.failed", { stage, kind: errorKind(error) }),
  });
}
