/**
 * Analysis cache — scoped to a scan, then keyed by the exact input the model
 * would be shown and the model's name, so repeat requests for that scan do
 * not re-prompt Gemini and a model switch does not serve the old model's prose.
 * Cache rows are deleted with their scan; results are never reused across
 * scans. `./drizzle-cache` has the DB-backed implementation (`analysis_cache`
 * table); this defines the interface and an in-memory implementation for
 * tests and local dev.
 *
 * Only `source: "model"` results are ever cached (issue #28 acceptance
 * criterion 2): the fallback is deterministic and free to recompute from
 * the fit response alone, so caching it saves nothing, and it would keep
 * serving stale template text after a transient model failure clears. The
 * `source: "model"` literal on `CachedAnalysis` makes this a type error to
 * get wrong at the call site, not just a runtime convention — see
 * `handleAnalysisRequest` in `./handler`, the only caller.
 *
 * SECURITY (H1, red team finding): a prior version of `computeCacheKey`
 * hashed only `gripUsed`, measurements rounded to 1 mm, and the top-3
 * slugs — not the weight-preference range, not `excluded` (which
 * `includeVertical` changes), not the per-mouse totals/sub-scores/reason
 * params actually shown to the model. Two requests for the same scan with
 * different weight preferences (e.g. 20-25 g, then 195-200 g) but the same
 * top-3 mice landed on the SAME cache key, so the second request served
 * prose written for the first preference — a number ("25") not present in
 * the second request's own input, violating AGENTS.md hard rule 2. Fixed by
 * hashing the exact first prompt text the model is sent (see
 * `computeCacheKey`), so any change to what the model sees is a cache miss
 * and nothing it never sees splits the cache.
 */
import { createHash } from "node:crypto";
import type { FitResponse } from "../../lib/contracts/fit";
import type { Locale } from "../../lib/contracts/locale";
import type {
  CalibrationMethod,
  HandMeasurements,
} from "../../lib/contracts/measurement";
import { buildPrompt } from "./analyse";
import { buildAnalysisInput, type AnalysisInput } from "./input";
import type { AnalysisOutput } from "./schema";

/**
 * When to bump (Kirby, 2026-12-14; replaces the earlier "bump on any change
 * to what the model is shown" rule):
 *
 * - Bump when the prompt's instructions change (the rules text `buildPrompt`
 *   in `./analyse` writes) or when the rules a model answer must pass change
 *   (validation in `./analyse`, `./numerals`, `./medicalClaims` and the
 *   like). An old answer can match the new prompt text exactly and still
 *   not have passed the new rules, so only the version can retire it.
 * - Do NOT bump for a data-only change (a new band meaning, impact sentence,
 *   caveat order or any other value `buildAnalysisInput` in `./input` puts
 *   in the prompt data). `computeCacheKey` hashes the exact prompt text, so
 *   new data is already a cache miss.
 * - A model switch needs no bump either: the model name is part of the key.
 *
 * Bump history (kept as a record; the rule above applies from 2026-12-15):
 *
 * Bumped to 13 (near reason 2026-12-14): a good / very good pick with no
 * ideal dimension carries one sub-score's impactNear sentence in place of its
 * mild caveat sentence, and that sub-score is no longer a caveat. candidate,
 * 未拍板.
 *
 * Bumped to 12 (caveat review 2026-12-14): only the shown caveats (at most
 * three) carry a grade, the prompt data carries their order (`caveatOrder`),
 * a band sentence counts strong caveats only, and the headline line no longer
 * points at a band meaning the top pick does not have.
 *
 * Bumped to 11 (caveats 2026-12-14): sub-scores carry a strong/mild caveat,
 * mild ones a softer impact; fair/poor meanings lost their count word; new
 * tradeoffs rule. Earlier prose is not served again.
 *
 * Bumped to 4 for the no-medical-claims prompt and validation rule, so older
 * cached model prose cannot be served under the new policy.
 *
 * Bumped to 5 (G4) although `buildPrompt` itself did not change: the rules a
 * model answer must pass did (Chinese numerals now count under the
 * no-new-numerals rule, more Chinese medical terms are rejected, and the
 * low-confidence caveat must not deny it is provisional), and a palm grip with
 * no thumb rest now shows the model the `thumb_rest_missing` text instead of
 * `thumb_neutral`. Prose accepted under the old rules must not be served as if
 * it had passed the new ones.
 *
 * Bumped to 7 (v3.1 consumers): a hand outside the catalogue's length range
 * gets its own prompt and fallback with no total, band or band meaning
 * (`AnalysisInput.scoreMode`), and the prompt can say the targets include a
 * personal adjustment. The mode is part of the cache key as well (below), so a
 * scored answer can never be served for an unscored input even if the two
 * prompts were ever edited to read alike.
 *
 * Bumped to 10 (A1-02): in the unscored mode the sub-scores' scores are no
 * longer sent to the model, and an answer that states a score or a grade is
 * refused, so earlier prose for that mode is not served again.
 *
 * Bumped to 9 (A1-01): a display name no longer hides a digit, percent sign or
 * unit written right after it, so text the old check accepted ("Superlight 2１
 * mm") is not served again.
 *
 * Bumped to 8 (v3.1 consumers): in the unscored mode the sub-scores no longer
 * carry `params` (the contract keeps them out of the input there), so the
 * prompt data of that mode changed.
 *
 * Bumped to 6 (fit bands): the prompt now asks for how the mouse will feel to
 * use, and the data carries each top pick's band and meaning and each
 * sub-score's band and impact sentence, in place of the old reason text. Prose
 * written for the old prompt must not be served for the new one.
 */
export const ANALYSIS_PROMPT_VERSION = 13;

/**
 * Recursively sorts every plain object's own keys so `JSON.stringify`'s
 * output does not depend on property insertion order — two objects with the
 * same values written in a different key order must hash identically.
 * Arrays keep their element order: order is meaningful there (e.g.
 * `topPicks` is rank order, and reordering it IS a different input).
 */
export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      out[key] = canonicalize(record[key]);
    }
    return out;
  }
  return value;
}

/**
 * `cacheKey = sha256(promptVersion + model name + score mode + the exact
 * first prompt the model is sent)`.
 *
 * `modelName` is the analysis model that would write the answer
 * (`GEMINI_ANALYSIS_MODEL` or its default, `resolveAnalysisModelName` in
 * `./model-config`). With it in the key, prose written by one model is not
 * served after a switch to another (2026-12-14, candidate, 未拍板
 * (2026-12-15)); it is required so no caller can leave it out.
 *
 * The prompt text *is* what the model sees, so keying on it is exact in
 * both directions: anything that changes what the model is shown or told
 * (weight-preference range, exclusions, totals, sub-score reasons — H1)
 * changes the key, and nothing the model never sees (slugs, the engine
 * version) fragments the cache. A hand-picked subset of fields is how H1
 * happened. `buildPrompt` is deterministic for a given input (fixed object
 * literal order in `promptData`), and the retry prompt only adds the
 * violation note to this same text, so the first prompt identifies the
 * request. Scoped to one scan by the cache itself.
 */
export function computeCacheKey(
  fit: FitResponse,
  measurements: HandMeasurements,
  locale: Locale,
  calibrationMethod: CalibrationMethod | null | undefined,
  modelName: string,
): string {
  // Canonical key order first, so two inputs with equal values but different
  // object literal order (never produced by the engine, but cheap to rule
  // out) share a key.
  const input = canonicalize(
    buildAnalysisInput(fit, measurements, locale, calibrationMethod),
  ) as AnalysisInput;
  const prompt = buildPrompt(input);
  return createHash("sha256")
    .update(
      `${ANALYSIS_PROMPT_VERSION}
model:${modelName}
${input.scoreMode ?? "scored"}
${prompt}`,
    )
    .digest("hex");
}

/** A cached analysis is always a real model answer — see the module comment. */
export interface CachedAnalysis {
  output: AnalysisOutput;
  source: "model";
}

export interface AnalysisCache {
  get(scanId: string, key: string): Promise<CachedAnalysis | null>;
  set(scanId: string, key: string, value: CachedAnalysis): Promise<void>;
}

/** In-memory `AnalysisCache` for tests and local dev; not shared across instances. */
export class InMemoryAnalysisCache implements AnalysisCache {
  private readonly store = new Map<string, Map<string, CachedAnalysis>>();

  async get(scanId: string, key: string): Promise<CachedAnalysis | null> {
    return this.store.get(scanId)?.get(key) ?? null;
  }

  async set(scanId: string, key: string, value: CachedAnalysis): Promise<void> {
    let entries = this.store.get(scanId);
    if (!entries) {
      entries = new Map<string, CachedAnalysis>();
      this.store.set(scanId, entries);
    }
    entries.set(key, value);
  }
}
