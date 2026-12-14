/**
 * Hand sizes typed in the person's own assistant (demo prep 2026-12-15,
 * candidate, 未拍板): `recommend` and `check_fit` may take a hand length and a
 * palm (hand) width in mm instead of the stored scan. Pure.
 *
 * It follows the site's manual-entry path (`src/lib/scan/manualEntry.ts`,
 * contract `MANUAL_ENTRY`): the same limits (read, never copied), whole
 * millimetres, palm length ESTIMATED by `estimatePalmLengthMm`, the method
 * `manual-entry` (so the engine reads the typed width on the scan's scale,
 * `fitScaleMeasurements`), and a grip the person states, because an estimated
 * palm length carries no grip information (the contract's own reason). The
 * values live only for the one call: nothing here or in `load.ts` writes them.
 * The connector's sign-in still decides who may call; typed values never
 * replace it.
 */
import type { GripStyle } from "../../lib/contracts/fit";
import {
  estimatePalmLengthMm,
  MANUAL_ENTRY,
} from "../../lib/contracts/measurement";
import {
  formatCentimetres,
  widthRangeForLength,
} from "../../lib/scan/manualEntry";
import type { OwnedScan } from "../scans/repo";

export interface TypedHand {
  hand: "left" | "right";
  /** Whole mm, inside `MANUAL_ENTRY.handLengthRangeMm`. */
  handLengthMm: number;
  /** Whole mm, skin to skin, inside the range and the width / length band. */
  palmWidthMm: number;
  gripStyle: GripStyle;
}

export interface TypedArgs {
  handLengthMm?: number;
  palmWidthMm?: number;
  hand?: "left" | "right";
  grip?: GripStyle;
}

export type TypedParse =
  | { status: "none" }
  | { status: "ok"; typed: TypedHand }
  | { status: "error"; message: string };

const L = MANUAL_ENTRY.handLengthRangeMm;
const W = MANUAL_ENTRY.handWidthRangeMm;

// Tool error texts, zh-TW; candidate, 未拍板 (2026-12-15). The numbers are the
// contract's own limits on a HAND (never a mouse value).
export const TYPED_BOTH_NEEDED =
  "手長和掌寬要一起給（mm），或兩個都不給、改用掃描結果。";
export const TYPED_GRIP_NEEDED =
  "用輸入的尺寸估算時，請一併給握法 grip（palm 趴握、claw 抓握、fingertip 指握）：掌長只能用平均比例估計，推估不出握法。";
export const typedLengthRange = () =>
  `手長請給 ${L.min} 到 ${L.max} mm（手腕橫紋到中指指尖）。`;
export const typedWidthRange = () =>
  `掌寬請給 ${W.min} 到 ${W.max} mm（四指根部關節處，手掌最寬的地方）。`;
export const typedWidthForLength = (len: number, min: number, max: number) =>
  `手長 ${len} mm 時，掌寬要在 ${min} 到 ${max} mm 之間，請再量一次。`;

/**
 * The typed pair, checked the way the site's form checks it (range, then the
 * width / length band), after rounding to whole mm (the form's resolution).
 * Neither value: `none` (the stored scan is used). One of them, or no grip, or
 * a value out of range: `error` with a sentence the assistant can pass on.
 */
export function parseTypedHand(args: TypedArgs): TypedParse {
  const hasLength = args.handLengthMm !== undefined;
  const hasWidth = args.palmWidthMm !== undefined;
  if (!hasLength && !hasWidth) return { status: "none" };
  if (!hasLength || !hasWidth)
    return { status: "error", message: TYPED_BOTH_NEEDED };
  const length = Math.round(args.handLengthMm as number);
  const width = Math.round(args.palmWidthMm as number);
  if (!Number.isFinite(length) || length < L.min || length > L.max)
    return { status: "error", message: typedLengthRange() };
  if (!Number.isFinite(width) || width < W.min || width > W.max)
    return { status: "error", message: typedWidthRange() };
  const allowed = widthRangeForLength(length);
  if (!allowed || width < allowed.minMm || width > allowed.maxMm) {
    return {
      status: "error",
      message: allowed
        ? typedWidthForLength(length, allowed.minMm, allowed.maxMm)
        : typedWidthRange(),
    };
  }
  if (!args.grip) return { status: "error", message: TYPED_GRIP_NEEDED };
  return {
    status: "ok",
    typed: {
      hand: args.hand ?? "right",
      handLengthMm: length,
      palmWidthMm: width,
      gripStyle: args.grip,
    },
  };
}

/**
 * The typed hand as the in-memory record the fit core scores, shaped like the
 * site's manual-entry submission (`buildManualEntrySubmission`): the three
 * numbers only, palm length estimated, no thickness answer, never
 * parallax-corrected. Never stored.
 */
export function typedOwnedScan(t: TypedHand): OwnedScan {
  return {
    hand: t.hand,
    gripStyleStated: t.gripStyle,
    palmThicknessStated: null,
    measurements: {
      handLengthMm: t.handLengthMm,
      palmLengthMm: estimatePalmLengthMm(t.handLengthMm),
      palmWidthMm: t.palmWidthMm,
    },
    calibrationMethod: "manual-entry",
    parallaxCorrected: false,
  };
}

/** candidate, 未拍板 (2026-12-15): says the typed sizes were not a scan and are not kept. */
export const TYPED_NOT_SCAN = "這次不是用掃描結果，輸入的數字也不會存檔。";

const NBSP = "\u00a0";

/**
 * The results page's manual-entry sentence (`resultsNotice`, the same
 * centimetre formatting and no-break spaces) with one word changed: 掌寬, not
 * 手寬, because the connector names that measure 掌寬 everywhere else (its
 * inputs, errors, instructions and hand profile), and one answer must not
 * use two words for it (fixer 2026-12-15). The site's form still says 手寬:
 * a site-wide word choice is Kirby's. candidate, 未拍板 (2026-12-15).
 */
export const typedSizeSentence = (lengthCm: string, widthCm: string) =>
  `依你輸入的手長 ${lengthCm}${NBSP}公分、掌寬 ${widthCm}${NBSP}公分估算；掌長為估計值。`;

/**
 * The line `recommend` / `check_fit` add when they used typed sizes:
 * `typedSizeSentence` plus `TYPED_NOT_SCAN`. candidate, 未拍板 (2026-12-15).
 */
export function typedNoteOf(t: TypedHand): string {
  return `${typedSizeSentence(
    formatCentimetres(t.handLengthMm),
    formatCentimetres(t.palmWidthMm),
  )}${TYPED_NOT_SCAN}`;
}
