import { auth } from "../../../../../auth";
import { createDrizzleAnalysisCache } from "../../../../../server/analysis/drizzle-cache";
import { createDrizzleRateLimiter } from "../../../../../server/analysis/drizzle-rate-limiter";
import { createAnalysisModel } from "../../../../../server/analysis/gemini";
import { resolveAnalysisModelName } from "../../../../../server/analysis/model-config";
import {
  ANALYSIS_DAILY_MODEL_CAP_WINDOW_MS,
  ANALYSIS_RATE_LIMIT_WINDOW_MS,
  parseAnalysisDailyModelCap,
  parseAnalysisRateLimitMax,
} from "../../../../../server/analysis/rate-limit-config";
import { computeAnalysisForScan } from "../../../../../server/analysis/service";
import { createDrizzleFitRepo } from "../../../../../server/fit/drizzle-repo";
import { createDrizzleSurveyReferenceSource } from "../../../../../server/fit/survey-reference-source";
import { createDrizzleScanRepo } from "../../../../../server/scans/drizzle-repo";

export const dynamic = "force-dynamic";

/**
 * One Gemini call plus `./analyse.ts`'s single built-in retry
 * (MAX_ATTEMPTS = 2), plus a handful of small DB round trips (rate-limiter
 * upsert, cache get/set, catalogue load) that each
 * run in well under a second on Neon's HTTP driver. Vercel Hobby's
 * serverless function ceiling is 60 seconds; 30 comfortably covers two
 * sequential `gemini-4-hydrogen` calls even under elevated latency while
 * leaving half the ceiling as headroom, rather than sizing to the edge of
 * what the plan allows.
 */
export const maxDuration = 30;

async function getUserId(): Promise<string | null> {
  const session = await auth();
  return session?.user?.id ?? null;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ scanId: string }> },
): Promise<Response> {
  const { scanId } = await context.params;
  return computeAnalysisForScan(request, scanId, {
    scanRepo: createDrizzleScanRepo(),
    fitRepo: createDrizzleFitRepo(),
    surveyReferences: createDrizzleSurveyReferenceSource(),
    client: createAnalysisModel(process.env),
    configuredModelName: resolveAnalysisModelName(process.env),
    cache: createDrizzleAnalysisCache(),
    limiter: createDrizzleRateLimiter({
      windowMs: ANALYSIS_RATE_LIMIT_WINDOW_MS,
      // Per IP; `ANALYSIS_RATE_LIMIT_MAX` overrides the default 5 (demo quota).
      limit: parseAnalysisRateLimitMax(process.env.ANALYSIS_RATE_LIMIT_MAX),
      keyPrefix: "analysis:",
    }),
    // Site-wide daily cap on real model calls (M1 hardening). A separate
    // limiter instance — different window, different (date-scoped) key —
    // over the same `rate_limits` table and DB-backed implementation.
    // keyPrefix is "" deliberately: globalModelCallRateLimitKey's own key
    // already embeds "global:analysis:<date>", so it needs no further
    // namespacing (see DrizzleRateLimiterOptions.keyPrefix's doc comment).
    globalLimiter: createDrizzleRateLimiter({
      windowMs: ANALYSIS_DAILY_MODEL_CAP_WINDOW_MS,
      limit: parseAnalysisDailyModelCap(process.env.ANALYSIS_DAILY_MODEL_CAP),
      keyPrefix: "",
    }),
    getUserId,
  });
}
