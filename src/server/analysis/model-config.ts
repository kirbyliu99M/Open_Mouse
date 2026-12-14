/**
 * Pure env-parsing for the analysis model factory. Split out of `./gemini`
 * so it can be unit-tested without importing that file — `./gemini` imports
 * `server-only`, which throws unconditionally when loaded outside a real
 * server/bundler context (see the comment at the top of `./gemini`), so
 * nothing in `./gemini` can be imported from a test.
 *
 * Deliberately returns `null` rather than throwing when no key is set: "no
 * model configured" is a normal, expected state `analyse()` handles by
 * falling back, not an error condition.
 */

/**
 * Gemini 4 Hydrogen (Kirby, 2026-12-14; candidate, 未拍板 (2026-12-15)).
 * Supports thinking levels low/medium/high/xhigh and structured output; the
 * analysis keeps thinking at LOW (`./gemini`). Priced $1.50 / $7.50 per 1M
 * tokens in/out, the same rate the cost notes in `./rate-limit-config`
 * already assume. `GEMINI_ANALYSIS_MODEL`, when set, overrides this.
 */
export const DEFAULT_GEMINI_ANALYSIS_MODEL = "gemini-4-hydrogen";

/**
 * How long one analysis request may wait for the model, in total (the first
 * attempt and the retry share it). The route's `maxDuration` is 30 seconds;
 * 20 leaves room to read the fit, build the fallback and answer. Past it the
 * request gets the deterministic fallback (`source: "fallback"`, not cached),
 * not an error. Candidate value (未拍板).
 */
export const ANALYSIS_MODEL_TIMEOUT_MS = 20_000;

export interface AnalysisModelConfig {
  apiKey: string;
  modelName: string;
}

/**
 * The analysis model's name from `env`: `GEMINI_ANALYSIS_MODEL`, trimmed, or
 * the default when unset or blank. Read whether or not a key is set, so the
 * cache key names the configured model even when no client exists (see
 * `computeCacheKey` in `./cache`).
 */
export function resolveAnalysisModelName(
  env: Readonly<Record<string, string | undefined>>,
): string {
  return env.GEMINI_ANALYSIS_MODEL?.trim() || DEFAULT_GEMINI_ANALYSIS_MODEL;
}

/**
 * Reads `GEMINI_API_KEY` / `GEMINI_ANALYSIS_MODEL` from `env`. Returns `null`
 * when no key is set (blank/whitespace-only counts as unset); otherwise the
 * trimmed key and the model name (`GEMINI_ANALYSIS_MODEL`, trimmed, or the
 * default).
 */
export function resolveAnalysisModelConfig(
  env: Readonly<Record<string, string | undefined>>,
): AnalysisModelConfig | null {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return { apiKey, modelName: resolveAnalysisModelName(env) };
}
