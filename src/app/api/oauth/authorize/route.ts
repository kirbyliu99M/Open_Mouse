import { auth } from "../../../../auth";
import { oauthCopy } from "../../../../lib/copy/oauth";
import { getLocale } from "../../../../server/i18n/getLocale";
import { log } from "../../../../server/log";
import { systemRuntime } from "../../../../server/passport-mcp/oauth/config";
import { handleConsentDecision } from "../../../../server/passport-mcp/oauth/decision";
import { createDrizzleGrantStore } from "../../../../server/passport-mcp/oauth/drizzle-grant-store";
import {
  errorKind,
  oauthConfigFromEnv,
} from "../../../../server/passport-mcp/oauth/env";

/**
 * `POST /api/oauth/authorize`: the consent form's decision (spec 3.4 with
 * red-team 1 and 9; candidate, 未拍板). Logic in `handleConsentDecision`:
 * same-origin check (Origin is the issuer, or `null` with `Sec-Fetch-Site:
 * same-origin`), re-validation, session + ticket, then a 200 redirect page
 * (meta refresh, `Referrer-Policy: no-referrer`) back to the client with a
 * one-time code or `error=access_denied`. Only POST is exported; Next answers
 * any other method with 405.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const config = oauthConfigFromEnv();
  if (!config) return new Response(null, { status: 404 });
  const copy = oauthCopy(await getLocale()).interstitial;
  return handleConsentDecision(request, {
    config,
    store: {
      saveCode: (input) => createDrizzleGrantStore().saveCode(input),
    },
    auth: async () => (await auth())?.user?.id ?? null,
    runtime: systemRuntime,
    copy,
    onError: (stage, error) =>
      log.error("passport_oauth.failed", { stage, kind: errorKind(error) }),
  });
}
