/**
 * Builds the compact JSON Gemini sees. Every number in here is engine-made
 * (fit.ts scoring output or browser-measured mm) — the LLM never computes,
 * it only writes prose about numbers that already exist. This is also the
 * source of truth `analyse.ts` checks model output against: any numeral in
 * the model's answer that doesn't trace back to a value in this object is a
 * no-new-numerals violation.
 */
import { isLowConfidence } from "../../components/results/format";
import type { FitBand } from "../../lib/contracts/fit-bands";
import type {
  CalibrationMethod,
  HandMeasurements,
} from "../../lib/contracts/measurement";
import { en, zhTW, type FitBandCopy } from "../../lib/copy/fit-bands";
import type { Locale } from "../../lib/contracts/locale";
import { bandOf } from "../../lib/fit/bands";
import {
  bandMeaning,
  caveatLevelOf,
  caveatSentence,
  isCaveatCode,
  lengthReasonsHidden,
  nearReasonOf,
  POSITIVE_REASON_CODES,
  reasonsOf,
  shownCaveats,
  type CaveatLevel,
} from "../../lib/results/caveats";
import { ENGINE_IS_PROVISIONAL } from "../fit/coefficients";
import type {
  FitCoverage,
  FitEntry,
  FitResponse,
  ReasonCode,
  Subscore,
} from "../../lib/contracts/fit";

export interface AnalysisInputSubscore {
  /**
   * The sub-score, or `null` for an unrated one. Absent in the unscored mode:
   * a number the model could quote as "the score" is not sent there (A1-02);
   * the reason code and the impact sentence carry what it has to say.
   */
  score?: number | null;
  /**
   * Where the score falls; `null` for an unrated sub-score (not a band).
   * Absent in the unscored mode (the hand is outside the catalogue's length
   * range): no band of any kind goes to the model then.
   */
  band?: FitBand | null;
  reasonCode: ReasonCode;
  /**
   * What the reason means for how the mouse feels in use, from the fit-band
   * copy (candidate wording, 未拍板), in the prose's language; carries no
   * digit, so it adds no numeral to what the model may repeat. For a mild
   * caveat it is the softer `impactMild` sentence. For the near reason of a
   * good / very good pick with no positive code (`nearReasonOf` in
   * `src/lib/results/caveats.ts`) it is the `impactNear` sentence, and that
   * sub-score carries no `caveat` (2026-12-14, candidate, 未拍板).
   */
  impact: string;
  /**
   * Present only on a sub-score that is one of the caveats every surface
   * shows (`shownCaveats` in `src/lib/results/caveats.ts`, at most
   * `CAVEAT_MAX`): `strong` = clearly off; `mild` = a small deviation. A
   * caveat code past that cut carries no grade, so the model has nothing to
   * name that the results page and the connector leave out (review
   * 2026-12-14). Its `impact` is still graded (the softer `impactMild` when
   * mild), so no sentence asserts a problem the shown list calls small. A
   * word, not a number: sent in both modes. 2026-12-14, candidate (未拍板).
   */
  caveat?: CaveatLevel;
  /**
   * The reason's numbers (mm, g, ratios), rounded. Absent in the unscored mode:
   * the params sit on the true target, which may be far outside the catalogue,
   * and the contract (`fitCoverageSchema`) keeps them out of the input then.
   */
  params?: Record<string, number>;
}

export interface AnalysisInputEntry {
  rank: number;
  slug: string;
  brand: string;
  model: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  weightG: number | null;
  /** Absent in the unscored mode: out of the catalogue's range `total` is a sort value, not a distance to this hand. */
  total?: number;
  /** The band `total` falls in (`../../lib/fit/bands`; thresholds are candidates). Absent when unscored. */
  band?: FitBand;
  /**
   * What that band means for using the mouse, no digit. Absent when unscored,
   * and when the band is fair or poor with no STRONG caveat to show
   * (`bandMeaning` in `src/lib/results/caveats.ts`: a sentence never claims
   * mismatches the reader cannot see, and a small note is not one).
   */
  bandMeaning?: string;
  /**
   * The sub-scores of the caveats every surface shows, in the shared order
   * (`shownCaveats`), at most `CAVEAT_MAX`: the fallback's tradeoffs.
   * 2026-12-14, candidate (未拍板).
   */
  caveatOrder: Subscore[];
  /**
   * The sub-scores of the entry's reasons in the shared order (`reasonsOf`:
   * the strengths, or the one near reason; the results page's 為什麼是這支
   * and the connector's `why` read the same list): the fallback's positives.
   * Review 2026-12-14, near reason 2026-12-14; candidate (未拍板).
   */
  strengthOrder: Subscore[];
  confidencePercent: number;
  /**
   * Decided on the raw 0..1 confidence with the results UI's own threshold,
   * so the prose and the page can never disagree about "provisional" near
   * the boundary (a rounded percent could land either side of it).
   */
  lowConfidence: boolean;
  subscores: Record<Subscore, AnalysisInputSubscore>;
}

export interface AnalysisInput {
  /** The language the prose is written in; the band wording below is in it too. */
  locale: Locale;
  /**
   * "unscored" while the hand is outside the catalogue's length range
   * (`coverage.lengthOutOfRange`): the entries then carry no `total`, `band`
   * or `bandMeaning`, their sub-scores no `band`, and the prompt and the
   * fallback are the ones written for that mode. Absent means scored, the
   * only mode before fit-v3. The coverage block itself, its direction and its
   * numbers never enter the input (contract, hard rule 2): this flag is all
   * the model is told.
   */
  scoreMode?: "unscored";
  /**
   * True only when the target sizes already include a personal calibration
   * shift (a v3 response whose `calibration` has a non-zero shift): the prose
   * must not call the targets "measured from your hand alone". A bare flag:
   * none of the calibration block's numbers enter the input (hard rule 2).
   * Absent otherwise.
   */
  targetsPersonallyAdjusted?: true;
  rankingProvisional: boolean;
  /**
   * One caveat that goes with any band: an estimate, method still being tuned.
   * English, no digit.
   */
  estimateNote: string;
  gripStyle: FitResponse["gripStyle"];
  targets: FitResponse["targets"];
  /**
   * Only the hand numbers guaranteed present on every submission. The palm
   * length is left out for a typed hand size (manual-entry): it is an estimate
   * (a fixed fraction of the typed length), not a measurement, and the model
   * must not talk about it as one.
   */
  hand: {
    handLengthMm: number;
    palmLengthMm?: number;
    palmWidthMm: number;
  };
  /**
   * Who was left out and why. Deliberately without `total`: an excluded
   * wrong_hand entry may carry one in the fit response, but the prompt never
   * sends it, and every number in this object becomes an allowed numeral
   * (`collectNumbers`), so copying it would widen the guard.
   */
  excluded: Pick<
    FitResponse["excluded"][number],
    "slug" | "brand" | "model" | "reason"
  >[];
  /** Up to 3, in rank order — the fit engine's own top picks. */
  topPicks: AnalysisInputEntry[];
}

function copyFor(locale: Locale): FitBandCopy {
  return locale === "zh-TW" ? zhTW : en;
}

function oneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function twoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Under fit-v1 `gripStyle.weights` are raw floats (0.4781...). The model sees
 * them rounded to two decimals, like every other number it may restate: "0.48"
 * and "48%" (the numeral check reads a percent as value / 100) both pass, the
 * raw float is never in the input. The fit response itself is not changed.
 */
function roundedGripStyle(
  gripStyle: FitResponse["gripStyle"],
): FitResponse["gripStyle"] {
  if (!gripStyle.weights) return gripStyle;
  const { palm, claw, fingertip } = gripStyle.weights;
  return {
    ...gripStyle,
    weights: {
      palm: twoDecimals(palm),
      claw: twoDecimals(claw),
      fingertip: twoDecimals(fingertip),
    },
  };
}

/** Every reason param (mm, g, ratios) to one decimal: the engine's
 * subtractions leave float noise such as 1.4000000000000057 g otherwise. */
function roundedParams(params: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => [key, oneDecimal(value)]),
  );
}

/** `total` is always a whole number from 0 to 100 (the contract), so it has a band. */
function bandOfTotal(total: number): FitBand {
  const band = bandOf(total);
  if (band === null) throw new RangeError("A fit total is never null.");
  return band;
}

function toInputEntry(
  entry: FitEntry,
  locale: Locale,
  scored: boolean,
  /** The response's coverage: the shared rule reads it (caveats.ts, 2026-12-15). */
  coverage: FitCoverage | undefined,
): AnalysisInputEntry {
  const bandCopy = copyFor(locale);
  const shown = shownCaveats(entry, coverage);
  const shownSubscores = new Set<Subscore>(shown.map((c) => c.subscore));
  // The near reason's sub-score (caveats.ts): worded by `impactNear`, never a
  // caveat (shownCaveats already leaves it out). candidate, 未拍板 (2026-12-14).
  const near = nearReasonOf(entry, coverage);
  // Out of the catalogue's length range no surface gives a length reason
  // (caveats.ts `lengthReasonsHidden`), so a `length_ideal` is not worded as
  // one here either: its sentence says the length is beyond the catalogue.
  // candidate, 未拍板 (2026-12-15).
  const lengthHidden = lengthReasonsHidden(coverage);
  const subscores = Object.fromEntries(
    Object.entries(entry.subscores).map(([key, sub]) => {
      const code = sub.reason.code;
      if (near !== null && key === near.subscore) {
        return [
          key,
          {
            ...(scored ? { score: sub.score, band: bandOf(sub.score) } : {}),
            reasonCode: code,
            impact: bandCopy.impactNear[near.code],
            ...(scored ? { params: roundedParams(sub.reason.params) } : {}),
          } satisfies AnalysisInputSubscore,
        ];
      }
      // The shared caveat grade (caveats.ts), read off the displayed score.
      const level =
        sub.score !== null && isCaveatCode(code)
          ? caveatLevelOf(sub.score)
          : null;
      // Only the caveats every surface shows carry the grade.
      const caveat =
        level !== null && shownSubscores.has(key as Subscore) ? level : null;
      return [
        key,
        {
          ...(scored ? { score: sub.score, band: bandOf(sub.score) } : {}),
          reasonCode: code,
          impact:
            level && isCaveatCode(code)
              ? caveatSentence({ code, level }, bandCopy)
              : lengthHidden &&
                  key === "length" &&
                  POSITIVE_REASON_CODES.has(code)
                ? bandCopy.lengthOutOfRange
                : bandCopy.impact[code],
          ...(caveat ? { caveat } : {}),
          ...(scored ? { params: roundedParams(sub.reason.params) } : {}),
        } satisfies AnalysisInputSubscore,
      ];
    }),
  ) as Record<Subscore, AnalysisInputSubscore>;
  const band = scored ? bandOfTotal(entry.total) : null;
  const meaning = band === null ? null : bandMeaning(band, shown, bandCopy);
  return {
    rank: entry.rank,
    slug: entry.mouse.slug,
    brand: entry.mouse.brand,
    model: entry.mouse.model,
    lengthMm: oneDecimal(entry.mouse.lengthMm),
    widthMm: oneDecimal(entry.mouse.widthMm),
    heightMm: oneDecimal(entry.mouse.heightMm),
    weightG: entry.mouse.weightG,
    ...(band === null
      ? {}
      : {
          total: entry.total,
          band,
          ...(meaning === null ? {} : { bandMeaning: meaning }),
        }),
    caveatOrder: shown.map((c) => c.subscore),
    strengthOrder: reasonsOf(entry, coverage).map((r) => r.subscore),
    confidencePercent: Math.round(entry.confidence * 100),
    lowConfidence: isLowConfidence(entry.confidence),
    subscores,
  };
}

export function buildAnalysisInput(
  fit: FitResponse,
  measurements: HandMeasurements,
  locale: Locale,
  calibrationMethod?: CalibrationMethod | null,
): AnalysisInput {
  const bandCopy = copyFor(locale);
  const scored = fit.coverage?.lengthOutOfRange !== true;
  const adjusted =
    fit.calibration !== undefined &&
    Object.values(fit.calibration.dims).some((dim) => dim.shiftMm !== 0);
  return {
    locale,
    ...(scored ? {} : { scoreMode: "unscored" as const }),
    ...(adjusted ? { targetsPersonallyAdjusted: true as const } : {}),
    rankingProvisional: ENGINE_IS_PROVISIONAL,
    estimateNote: bandCopy.provisional,
    gripStyle: roundedGripStyle(fit.gripStyle),
    targets: {
      lengthMm: oneDecimal(fit.targets.lengthMm),
      gripWidthMm: oneDecimal(fit.targets.gripWidthMm),
      heightMm: oneDecimal(fit.targets.heightMm),
    },
    hand: {
      handLengthMm: oneDecimal(measurements.handLengthMm),
      ...(calibrationMethod === "manual-entry"
        ? {}
        : { palmLengthMm: oneDecimal(measurements.palmLengthMm) }),
      palmWidthMm: oneDecimal(measurements.palmWidthMm),
    },
    excluded: fit.excluded.map(({ slug, brand, model, reason }) => ({
      slug,
      brand,
      model,
      reason,
    })),
    topPicks: fit.results
      .slice(0, 3)
      .map((entry) => toInputEntry(entry, locale, scored, fit.coverage)),
  };
}
