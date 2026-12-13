/**
 * Strengths and caveats of one fit entry: the ONE rule every surface uses
 * (connector feedback 2026-12-14, Kirby item 3 option a; candidate, 未拍板).
 * The connector (`src/server/passport-mcp/present.ts`), the results page
 * (`WhyList` / `CaveatList`) and the written analysis (`input.ts` → the
 * `analyse.ts` fallback and the Gemini input) call it, so the same mouse names
 * the same strengths and caveats, in the same order, everywhere.
 *
 * Reads the DISPLAYED sub-scores (`entry.subscores`: the grip used, the true
 * targets), never the ranking ones and never `total`. Scores grade and order;
 * nothing returned carries a number (hard rule 2 for the connector).
 *
 * Pure and client-safe: relative imports only, and only a type from the copy.
 */
import {
  SUBSCORES,
  type FitEntry,
  type ReasonCode,
  type Subscore,
} from "../contracts/fit";
import type { FitBand } from "../contracts/fit-bands";
import type { FitBandCopy } from "../copy/fit-bands";
import { GOOD_MIN } from "../fit/bands";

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
type Scored = Pick<FitEntry, "subscores">;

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
function rowsOf(entry: Scored): Row[] {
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
 */
export function strengthsOf(entry: Scored): Strength[] {
  const rows = rowsOf(entry)
    .filter((r) => POSITIVE_REASON_CODES.has(r.code))
    .sort(
      (a, b) => b.score - a.score || b.weight - a.weight || a.index - b.index,
    );
  return onePerCode(rows).map(({ subscore, code }) => ({ subscore, code }));
}

/**
 * Every caveat (negative code with a score), graded: strong before mild;
 * within a level, larger deficit = weight × (100 − score) first, then heavier
 * weight, then SUBSCORES order; one per code (the first kept). Uncapped.
 */
export function caveatsOf(entry: Scored): Caveat[] {
  const rows = rowsOf(entry)
    .filter((r) => isCaveatCode(r.code))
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

/** What every surface shows: `caveatsOf(entry)` cut to `CAVEAT_MAX`. */
export function shownCaveats(entry: Scored): Caveat[] {
  return caveatsOf(entry).slice(0, CAVEAT_MAX);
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
