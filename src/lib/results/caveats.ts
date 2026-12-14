/**
 * Strengths and caveats of one fit entry: the ONE rule every surface uses
 * (connector feedback 2026-12-14, Kirby item 3 option a; candidate, 未拍板).
 * The connector (`src/server/passport-mcp/present.ts`), the results page
 * (`WhyList` / `CaveatList`) and the written analysis (`input.ts` → the
 * `analyse.ts` fallback and the Gemini input) call it, so the same mouse names
 * the same strengths and caveats, in the same order, everywhere.
 *
 * Reads the DISPLAYED sub-scores (`entry.subscores`: the grip used, the true
 * targets), never the ranking ones. `total` is read for one thing only: its
 * band (`bandOf`), which decides whether a "near" reason is added (below).
 * In range that is the band every surface shows. When the hand is outside
 * the catalogue's length range (`coverage.lengthOutOfRange`, scoresHidden)
 * no band is shown and `total` is the edge-clamped value the engine sorted
 * by, so the near gate reads that value there; the reason itself is still
 * true to its own sub-score, and every surface makes the same call.
 * Candidate, 未拍板 (2026-12-14): Kirby to confirm this gate for out-of-range
 * hands. Scores grade and order; nothing returned
 * carries a number (hard rule 2 for the connector). Unscored modes
 * (scoresHidden) follow the same rule: the sentences hold in every mode, so
 * the same mouse says the same thing everywhere.
 *
 * Near reason (2026-12-14, candidate, 未拍板; Kirby's connector test: a
 * 適合你 mouse came back with no reason): an entry in a `NEAR_BANDS` band with
 * no positive code gets ONE "roughly matches" reason (`nearReasonOf`): the
 * best `NEAR_CODES` sub-score at or above `NEAR_MIN`, size codes
 * (`NEAR_SIZE_CODES`) before the others (`NEAR_OTHER_CODES`), then highest
 * score, heavier weight, SUBSCORES order. That sub-score is then a reason and
 * no longer a caveat (`caveatsOf` drops it), so a dimension is never both. It
 * is always a mild caveat otherwise, so the strong count and `bandMeaning`
 * do not change. Nothing qualifies → no reason (never padded).
 *
 * Two more rules (2026-12-15, candidate, 未拍板):
 * - a height near code is skipped when the hump of the same sub-score does
 *   not match the grip (`humpMismatched`): the column is 「高度與駝峰」, so
 *   「高度大致相符」 beside a mismatched hump misleads;
 * - when the hand's length is outside the catalogue for the grip used
 *   (`lengthReasonsHidden`: `coverage.lengthOutOfRange` with a direction),
 *   the length sub-score is never a reason, neither `length_ideal` nor a
 *   near one; the coverage notice already says the length is beyond the
 *   catalogue. Its caveats stay. Every surface passes the response's
 *   `coverage` as the second argument, so they stay identical.
 *
 * Pure and client-safe: relative imports only, and only a type from the copy.
 */
import {
  SUBSCORES,
  type FitCoverage,
  type FitEntry,
  type ReasonCode,
  type Subscore,
} from "../contracts/fit";
import type { FitBand } from "../contracts/fit-bands";
import type { FitBandCopy } from "../copy/fit-bands";
import { bandOf, GOOD_MIN } from "../fit/bands";

/** Codes that speak in the mouse's favour (moved here from `server/analysis/reasonText.ts`, unchanged). */
export const POSITIVE_REASON_CODES: ReadonlySet<ReasonCode> =
  new Set<ReasonCode>([
    "length_ideal",
    "width_ideal",
    "height_ideal",
    "hump_matches_grip",
    "flare_supports_fingers",
    "thumb_rest_supports",
    "weight_in_range",
  ]);

/** Codes that are a caveat (moved here from `server/analysis/reasonText.ts`, the same eleven). */
export const CAVEAT_CODES = [
  "length_short",
  "length_long",
  "width_narrow",
  "width_wide",
  "height_low",
  "height_high",
  "hump_mismatch_grip",
  "flare_crowds_fingers",
  "thumb_rest_missing",
  "weight_heavier",
  "weight_lighter",
] as const satisfies readonly ReasonCode[];
export type CaveatCode = (typeof CAVEAT_CODES)[number];

/** True for reason codes worth surfacing as a caveat (tradeoff, watch-out). */
export const NEGATIVE_REASON_CODES: ReadonlySet<ReasonCode> =
  new Set<ReasonCode>(CAVEAT_CODES);

/**
 * A caveat whose displayed sub-score is below this is "strong" (the dimension
 * is clearly off); at or above it, "mild" (a small deviation). Equal to the
 * `good` floor of totals (`../fit/bands`), so it moves with that floor.
 * Candidate, 未拍板 (2026-12-14); the possible values of each code's sub-score
 * are tabled in the 2026-12-14 build spec (inward front flare, 60, is always
 * strong; a missing thumb rest for palm, 75, is always mild).
 */
export const CAVEAT_STRONG_BELOW = GOOD_MIN;
/** At most this many caveats on any surface (connector, results page, analysis). Candidate, 未拍板 (2026-12-14). */
export const CAVEAT_MAX = 3;

export type CaveatLevel = "strong" | "mild";
/** Strong first: the order the levels are shown in. */
export const CAVEAT_LEVELS = [
  "strong",
  "mild",
] as const satisfies readonly CaveatLevel[];

export interface Strength {
  subscore: Subscore;
  code: ReasonCode;
}
export interface Caveat {
  subscore: Subscore;
  code: CaveatCode;
  level: CaveatLevel;
}
/** Sub-scores only: enough for strengths (`strengthsOf`). */
type WithSubscores = Pick<FitEntry, "subscores">;
/** Sub-scores plus `total`, read only for its band (near reason). */
type Scored = Pick<FitEntry, "subscores" | "total">;
/**
 * What the shared rule reads of the response's `coverage`: absent (v0/v1, or
 * nothing rankable) means in range. candidate, 未拍板 (2026-12-15).
 */
export type ReasonCoverage =
  Pick<FitCoverage, "lengthOutOfRange" | "direction"> | null | undefined;

/**
 * True when no surface may give a length reason: the hand's length is outside
 * the catalogue for the grip USED (`lengthOutOfRange` with direction "above"
 * or "below"). A partial case (direction null: only another grip in the blend
 * is clamped) keeps today's rule, because the grip used is not clamped there.
 * candidate, 未拍板 (2026-12-15).
 */
export function lengthReasonsHidden(coverage: ReasonCoverage): boolean {
  return coverage?.lengthOutOfRange === true && coverage.direction !== null;
}

/** Near codes about height alone (the height half of `heightHump`). */
const HEIGHT_NEAR_CODES: ReadonlySet<ReasonCode> = new Set<ReasonCode>([
  "height_low",
  "height_high",
]);

/**
 * True when the `heightHump` sub-score's hump does NOT match the grip: the
 * engine's `params.humpLevelsOff` is above 0 (`scoreHeightHump*` in
 * `src/server/fit/subscores*.ts`). A height code is still possible then (the
 * code names whichever half scored lower), but a 「高度大致相符」 reason next
 * to the 「高度與駝峰」 label would hide the mismatch, so it is no near
 * reason. A hump that is not rated (`humpPlacement` null) has no
 * `humpLevelsOff`: the sub-score is then height alone and the height sentence
 * is true, so it stays eligible (the MX Anywhere 3S case). candidate, 未拍板
 * (2026-12-15).
 */
export function humpMismatched(entry: WithSubscores): boolean {
  const off = entry.subscores.heightHump.reason.params.humpLevelsOff;
  return typeof off === "number" && off > 0;
}

/** A row that may never be a reason (either kind) under these rules. */
function reasonBlocked(
  row: { subscore: Subscore },
  coverage: ReasonCoverage,
): boolean {
  return row.subscore === "length" && lengthReasonsHidden(coverage);
}

/**
 * Near-reason size codes, tried first. candidate, 未拍板 (2026-12-14).
 * `hump_mismatch_grip` is not one (review 2026-12-14): the engine calls the
 * hump a mismatch, and the 詳細 line for that code says 「不太相符」, so a
 * 「大致相符」 reason would contradict it on the same page. It stays a caveat.
 */
export const NEAR_SIZE_CODES = [
  "length_short",
  "length_long",
  "width_narrow",
  "width_wide",
  "height_low",
  "height_high",
] as const satisfies readonly CaveatCode[];
/**
 * Near-reason other codes, tried after the size codes. Never a reason:
 * `hump_mismatch_grip`, `thumb_rest_missing`, `flare_crowds_fingers`,
 * `thumb_rest_unneeded`, `no_preference`, `descriptor_unknown`. candidate,
 * 未拍板 (2026-12-14).
 */
export const NEAR_OTHER_CODES = [
  "weight_heavier",
  "weight_lighter",
  "thumb_neutral",
  "flare_neutral",
] as const satisfies readonly ReasonCode[];
/** candidate, 未拍板 (2026-12-14). */
export const NEAR_CODES = [...NEAR_SIZE_CODES, ...NEAR_OTHER_CODES] as const;
export type NearCode = (typeof NEAR_CODES)[number];
/**
 * The lowest sub-score a near code needs to be a reason: a strong caveat is
 * never a reason. candidate, 未拍板 (2026-12-14).
 */
export const NEAR_MIN = CAVEAT_STRONG_BELOW;
/** Bands that get a near reason. candidate, 未拍板 (2026-12-14). */
export const NEAR_BANDS: readonly FitBand[] = ["very_good", "good"];

const NEAR_SIZE_SET: ReadonlySet<ReasonCode> = new Set<ReasonCode>(
  NEAR_SIZE_CODES,
);
const NEAR_CODE_SET: ReadonlySet<ReasonCode> = new Set<ReasonCode>(NEAR_CODES);

function isNearCode(code: ReasonCode): code is NearCode {
  return NEAR_CODE_SET.has(code);
}

/**
 * One reason under 「為什麼是這支」: a positive code (`near: false`) or the one
 * near reason (`near: true`, worded by `impactNear`).
 */
export type Reason =
  | { subscore: Subscore; code: ReasonCode; near: false }
  | { subscore: Subscore; code: NearCode; near: true };

export function isCaveatCode(code: ReasonCode): code is CaveatCode {
  return NEGATIVE_REASON_CODES.has(code);
}

export function caveatLevelOf(score: number): CaveatLevel {
  return score < CAVEAT_STRONG_BELOW ? "strong" : "mild";
}

interface Row {
  subscore: Subscore;
  code: ReasonCode;
  score: number;
  weight: number;
  index: number;
}

/** Every sub-score with a score, in SUBSCORES order. */
function rowsOf(entry: WithSubscores): Row[] {
  return SUBSCORES.map((subscore, index) => {
    const sub = entry.subscores[subscore];
    return {
      subscore,
      code: sub.reason.code,
      score: sub.score,
      weight: sub.weight,
      index,
    };
  }).filter((r): r is Row => r.score !== null);
}

/** Keeps the first row of each code (real entries never repeat one; test fixtures do). */
function onePerCode<T extends { code: ReasonCode }>(rows: T[]): T[] {
  const seen = new Set<ReasonCode>();
  return rows.filter((r) => {
    if (seen.has(r.code)) return false;
    seen.add(r.code);
    return true;
  });
}

/**
 * Positive codes with a score: highest score first, then heavier weight, then
 * SUBSCORES order; one per code. Neutral codes (`flare_neutral`,
 * `thumb_neutral`, `thumb_rest_unneeded`, …) are neither strengths nor caveats.
 * An internal helper since 2026-12-14: surfaces show `reasonsOf`.
 * Out of the catalogue's length range (`lengthReasonsHidden`) a
 * `length_ideal` is no strength (2026-12-15, candidate, 未拍板).
 */
export function strengthsOf(
  entry: WithSubscores,
  coverage?: ReasonCoverage,
): Strength[] {
  const rows = rowsOf(entry)
    .filter(
      (r) => POSITIVE_REASON_CODES.has(r.code) && !reasonBlocked(r, coverage),
    )
    .sort(
      (a, b) => b.score - a.score || b.weight - a.weight || a.index - b.index,
    );
  return onePerCode(rows).map(({ subscore, code }) => ({ subscore, code }));
}

/**
 * The one "roughly matches" reason, or null. Only for an entry whose band is
 * in `NEAR_BANDS` and that has no strength; the sub-score must have a
 * `NEAR_CODES` code at or above `NEAR_MIN`. Size codes first, then the
 * others; within a tier highest score, heavier weight, SUBSCORES order (the
 * `strengthsOf` tie-break). Does not call `caveatsOf` (that calls this).
 * candidate, 未拍板 (2026-12-14).
 *
 * Skipped, so the next eligible code is taken (2026-12-15, candidate,
 * 未拍板): a height code when the hump mismatches (`humpMismatched`), and the
 * length sub-score when `lengthReasonsHidden(coverage)`. The gate still reads
 * `bandOf(total)`; out of range that is the clamped total (D5: kept as is).
 */
export function nearReasonOf(
  entry: Scored,
  coverage?: ReasonCoverage,
): Extract<Reason, { near: true }> | null {
  const band = bandOf(entry.total);
  if (band === null || !NEAR_BANDS.includes(band)) return null;
  if (strengthsOf(entry, coverage).length > 0) return null;
  const tier = (code: ReasonCode) => (NEAR_SIZE_SET.has(code) ? 0 : 1);
  const heightBlocked = humpMismatched(entry);
  const best = rowsOf(entry)
    .filter(
      (r): r is Row & { code: NearCode } =>
        isNearCode(r.code) &&
        r.score >= NEAR_MIN &&
        !reasonBlocked(r, coverage) &&
        !(heightBlocked && HEIGHT_NEAR_CODES.has(r.code)),
    )
    .sort(
      (a, b) =>
        tier(a.code) - tier(b.code) ||
        b.score - a.score ||
        b.weight - a.weight ||
        a.index - b.index,
    )[0];
  return best ? { subscore: best.subscore, code: best.code, near: true } : null;
}

/**
 * What 「為什麼是這支」 lists, on every surface: the strengths
 * (`near: false`), or when there are none the one near reason, or nothing.
 * candidate, 未拍板 (2026-12-14). `coverage` is the response's
 * (`FitResponse.coverage`); every surface passes it (2026-12-15).
 */
export function reasonsOf(entry: Scored, coverage?: ReasonCoverage): Reason[] {
  const strengths = strengthsOf(entry, coverage);
  if (strengths.length > 0) {
    return strengths.map((s) => ({ ...s, near: false as const }));
  }
  const near = nearReasonOf(entry, coverage);
  return near ? [near] : [];
}

/** The sentence for one reason: `impactNear[code]` for a near one, `impact[code]` otherwise. */
export function reasonSentence(r: Reason, copy: FitBandCopy): string {
  return r.near ? copy.impactNear[r.code] : copy.impact[r.code];
}

/**
 * Every caveat (negative code with a score), graded: strong before mild;
 * within a level, larger deficit = weight × (100 − score) first, then heavier
 * weight, then SUBSCORES order; one per code (the first kept). Uncapped.
 * The near reason's sub-score is left out (2026-12-14, candidate, 未拍板): a
 * dimension is a reason or a caveat, never both. `coverage` only changes
 * which sub-score is the near reason; the caveats themselves do not read it.
 */
export function caveatsOf(entry: Scored, coverage?: ReasonCoverage): Caveat[] {
  const nearSubscore = nearReasonOf(entry, coverage)?.subscore;
  const rows = rowsOf(entry)
    .filter((r) => isCaveatCode(r.code) && r.subscore !== nearSubscore)
    .map((r) => ({
      ...r,
      level: caveatLevelOf(r.score),
      deficit: r.weight * (100 - r.score),
    }))
    .sort(
      (a, b) =>
        CAVEAT_LEVELS.indexOf(a.level) - CAVEAT_LEVELS.indexOf(b.level) ||
        b.deficit - a.deficit ||
        b.weight - a.weight ||
        a.index - b.index,
    );
  return onePerCode(rows).map(({ subscore, code, level }) => ({
    subscore,
    code: code as CaveatCode,
    level,
  }));
}

/** What every surface shows: `caveatsOf(entry, coverage)` (near reason already out) cut to `CAVEAT_MAX`. */
export function shownCaveats(
  entry: Scored,
  coverage?: ReasonCoverage,
): Caveat[] {
  return caveatsOf(entry, coverage).slice(0, CAVEAT_MAX);
}

/** The sentence for one caveat: `impactMild[code]` for a mild one, `impact[code]` for a strong one. */
export function caveatSentence(
  c: Pick<Caveat, "code" | "level">,
  copy: FitBandCopy,
): string {
  return c.level === "mild" ? copy.impactMild[c.code] : copy.impact[c.code];
}

/**
 * The band sentence that may be shown next to `shown`, the caveats listed
 * beside it. A shown sentence never claims mismatches the reader cannot see,
 * and a mild caveat (小提醒, "mostly no difference") is not a mismatch, so
 * only STRONG caveats count (review 2026-12-14: a v1 grip blend or a v3 entry
 * can be fair with mild caveats only): `very_good` → its meaning; any band
 * with at least one strong caveat → its meaning; `good` with none →
 * `copy.goodMeaningNoCaveat`; `fair` / `poor` with none → `null` (show no
 * sentence). Candidate, 未拍板.
 */
export function bandMeaning(
  band: FitBand,
  shown: readonly Pick<Caveat, "level">[],
  copy: FitBandCopy,
): string | null {
  const strong = shown.some((c) => c.level === "strong");
  if (band === "very_good" || strong) {
    return copy.bands[band].meaning;
  }
  if (band === "good") return copy.goodMeaningNoCaveat;
  return null;
}
