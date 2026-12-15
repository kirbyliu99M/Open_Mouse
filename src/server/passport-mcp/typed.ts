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
import { GRIP_STYLES, type GripStyle } from "../../lib/contracts/fit";
import {
  estimatePalmLengthMm,
  MANUAL_ENTRY,
} from "../../lib/contracts/measurement";
import { zhTW as MANUAL_ZH } from "../../lib/copy/manualEntry";
import { zhTW as ANSWERS_ZH } from "../../lib/copy/scan-answers";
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

// Tool error texts, zh-TW; candidate, 未拍板 (2026-12-15). Each one tells
// the assistant what to ask next (Kirby 2026-12-15, 「可以設計一下流程」;
// the flow is in `TYPED_FLOW`). The measuring and grip words are the site's
// own (manual-entry sheet, the scan's grip page), read, never copied. The
// numbers are the contract's own limits on a HAND (never a mouse value).

/** 「手長（用尺量：手腕橫紋到中指指尖）」: the site's manual-entry help line. */
export const LENGTH_ASK = `手長（${MANUAL_ZH.lengthHelp}）`;
/** 「掌寬（用尺量：四指根部關節處，手掌最寬的地方）」. */
export const WIDTH_ASK = `掌寬（${MANUAL_ZH.widthHelp}）`;
/** 「palm 趴握（整個手掌貼在滑鼠上）、claw 抓握（…）、fingertip 指握（…）」: the scan's grip page. */
export const GRIP_CHOICES = GRIP_STYLES.map(
  (g) => `${g} ${ANSWERS_ZH.grip[g].name}（${ANSWERS_ZH.grip[g].hint}）`,
).join("、");
/** What to do when the person cannot name a grip: ask once more, then the scan; never pick. */
export const GRIP_UNSURE =
  "說不出握法時，再描述一次三種握法，請他選最像平常的；還是不確定，就建議改用掃描（start_scan，掃描能從手的比例推估握法），不要替他選。";

export type TypedPart = "length" | "width" | "grip";
const PART_NAME: Record<TypedPart, string> = {
  length: "手長",
  width: "掌寬",
  grip: "握法",
};
const PART_ASK: Record<TypedPart, string> = {
  length: LENGTH_ASK,
  width: WIDTH_ASK,
  grip: `平常怎麼握滑鼠：${GRIP_CHOICES}`,
};

/**
 * Typed sizes given but something missing: everything missing in one
 * message, so the assistant asks once.
 */
export function typedMissing(parts: readonly TypedPart[]): string {
  const sizes = parts.includes("length") || parts.includes("width");
  return [
    `還缺${parts.map((p) => PART_NAME[p]).join("、")}，這次沒有估算。`,
    `請一次問使用者：${parts.map((p) => PART_ASK[p]).join("；")}。`,
    sizes ? "公分換成整數 mm（乘以 10）。" : "",
    parts.includes("grip") ? GRIP_UNSURE : "",
    "問到後，連同已經有的數字再呼叫一次。",
  ].join("");
}
const CM_HINT =
  "如果使用者給的是公分，換成 mm（乘以 10）再呼叫；不是的話，請他再量一次。";
/**
 * Option A (Kirby 2026-12-15): the scan's 掌寬 is the distance between the
 * knuckle joint centres (landmarks 5-17), 10-20 mm under a ruler width, but
 * a typed width means a ruler width. One clause for the palmWidthMm
 * description and both width errors, so a scan or passport number is not
 * sent back as a typed size. candidate, 未拍板 (2026-12-15).
 */
export const SCAN_WIDTH_HINT =
  "如果這個數字來自 Palmate 的掃描或手型護照，請使用者用尺量掌寬，或不填尺寸，用掃描結果。";
export const typedLengthRange = () =>
  `手長要在 ${L.min} 到 ${L.max} mm 之間（手腕橫紋到中指指尖）。${CM_HINT}`;
// candidate, 未拍板 (2026-12-15): `SCAN_WIDTH_HINT` added to both width errors.
export const typedWidthRange = () =>
  `掌寬要在 ${W.min} 到 ${W.max} mm 之間（四指根部關節處，手掌最寬的地方）。${CM_HINT}${SCAN_WIDTH_HINT}`;
export const typedWidthForLength = (len: number, min: number, max: number) =>
  `手長 ${len} mm 時，掌寬要在 ${min} 到 ${max} mm 之間。請使用者再量一次掌寬（四指根部關節處，手掌最寬的地方）和手長；量不準時，建議改用掃描（start_scan）。${SCAN_WIDTH_HINT}`;

/**
 * First sentence of `TYPED_FLOW` (option A, Kirby 2026-12-15): with a scan,
 * call the tools without sizes, and never send the scan's (or a pasted
 * passport's) numbers back as typed sizes; those are for ruler numbers only.
 * Only a scan's palm width is called a scan number, and only when the profile
 * is not typed (`typedByHand`) or the passport carries 掃描日期: a typed
 * profile's numbers are ruler numbers, and so is a `user-length` scan's hand
 * length. candidate, 未拍板 (2026-12-15).
 */
export const SCAN_NOT_TYPED =
  "有掃描時，呼叫工具不填尺寸。get_hand_profile 的 typedByHand 不是 true 時，或貼上的 Palmate 手型護照寫著掃描日期時，裡面的掌寬是掃描量的，比用尺量的小；手長、掌寬都不要當成 handLengthMm、palmWidthMm 傳回去。這兩欄只填使用者自己用尺量的數字。";

/**
 * The typed-size flow for the server instructions (Kirby 2026-12-15,
 * 「可以設計一下流程」): scan numbers are not typed sizes (`SCAN_NOT_TYPED`),
 * when to offer typed sizes, what to ask in one turn, what to do when the
 * grip is unknown, what to say in the answer. Kept short.
 * candidate, 未拍板 (2026-12-15).
 */
export const TYPED_FLOW = [
  SCAN_NOT_TYPED,
  // candidate, 未拍板 (2026-12-15): 「用尺量的數字」, one term with `SCAN_NOT_TYPED`.
  `改用輸入的尺寸時（沒有掃描，或使用者想用尺量的數字），一次問齊三件事：${LENGTH_ASK}；${WIDTH_ASK}；${PART_ASK.grip}。用左手握滑鼠的人，請他說一聲。`,
  `公分換成整數 mm，連同 grip 傳給 recommend 或 check_fit；hand 不填當右手。${GRIP_UNSURE}`,
  "回覆時照 typedNote 說明：依輸入的尺寸估算、掌長是估計值、數字不會存檔。",
].join("");

/**
 * Beside the scan link when there is no scan (`noProfile` in protocol.ts):
 * the typed sizes are the other way in. candidate, 未拍板 (2026-12-15).
 */
export const TYPED_OFFER =
  "不想掃描的話，也可以請使用者說出自己量的手長、掌寬和握法，用 recommend 或 check_fit 先估算一次；數字不會存檔。";

/**
 * The typed pair, checked the way the site's form checks it (range, then the
 * width / length band), after rounding to whole mm (the form's resolution).
 * Neither value: `none` (the stored scan is used). Something missing (one
 * size, or the grip), or a value out of range: `error` saying what to ask
 * the person next.
 */
export function parseTypedHand(args: TypedArgs): TypedParse {
  const hasLength = args.handLengthMm !== undefined;
  const hasWidth = args.palmWidthMm !== undefined;
  if (!hasLength && !hasWidth) return { status: "none" };
  const missing: TypedPart[] = [];
  if (!hasLength) missing.push("length");
  if (!hasWidth) missing.push("width");
  if (!args.grip) missing.push("grip");
  // `!args.grip` is already in `missing`; repeated so the grip narrows.
  if (missing.length > 0 || !args.grip)
    return { status: "error", message: typedMissing(missing) };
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

/**
 * The line `recommend` / `check_fit` add when they used typed sizes: the
 * results page's own manual-entry sentence (`resultsNotice`, the same
 * centimetre formatting and no-break spaces; it says 掌寬 since Kirby's
 * decision 5, 2026-12-15, so the connector no longer swaps the word) plus
 * `TYPED_NOT_SCAN`. candidate, 未拍板 (2026-12-15).
 */
export function typedNoteOf(t: TypedHand): string {
  return `${MANUAL_ZH.resultsNotice(
    formatCentimetres(t.handLengthMm),
    formatCentimetres(t.palmWidthMm),
  )}${TYPED_NOT_SCAN}`;
}
