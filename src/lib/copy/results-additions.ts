/**
 * Words of two additions to the results page (Kirby, 2026-10-12): the block
 * "People with a similar hand size rated these" and the reminder icon in the
 * top bar that leads to the profile page. Every zh-TW string is a CANDIDATE
 * (未拍板) until Kirby has read it, Claude's Taiwan wording.
 *
 * The numbers in these sentences (a count, a mean) are made in TypeScript
 * (`src/lib/results/similarHands.ts`) and only placed here (hard rule 2).
 * Nothing in this module says "more accurate" or compares the person's own fit
 * score with the ratings: they are different things.
 */
import type { Locale } from "../contracts/locale";
import { pickCopy } from "../i18n/copy";

/**
 * The copyable 手型護照 (demo prep 2026-12-15): a button on the results page
 * and the plain text it copies (`src/lib/results/passportText.ts`), for
 * pasting into any AI. Every string: candidate, 未拍板 (2026-12-15). Hand
 * numbers are placed by TypeScript; no mouse number ever goes in.
 */
export interface PassportCopy {
  /** The button (a secondary text button). */
  button: string;
  /** The button while the hand data loads. */
  preparing: string;
  /** One line under the button: what it does. */
  hint: string;
  /** Status after the text is on the clipboard. */
  copied: string;
  /** Status when the clipboard refused: the text is shown to select by hand. */
  copyFailed: string;
  /** Status when the hand data could not be read. */
  loadFailed: string;
  /** Accessible name of the text box shown when copying failed. */
  textLabel: string;
  /** First line of the text. */
  title: string;
  scannedOn: (date: string) => string;
  /** The date line when the sizes were typed in, not scanned. */
  enteredOn: (date: string) => string;
  /** Under the hand line when the sizes were typed in. */
  typedNote: string;
  /**
   * Under the hand line for a scan (option A, Kirby 2026-12-15): the palm
   * width is a scan number, smaller than a ruler width. Only the width is
   * called a scan number: a `user-length` scan's hand length is the person's
   * own ruler number. Also the connector's `measurementsNote` (zh).
   */
  scanNote: string;
  hand: Record<"left" | "right", string>;
  handLength: (mm: number) => string;
  palmWidth: (mm: number) => string;
  /** Between the parts of the hand line. */
  separator: string;
  /** The grip used and where it came from. */
  grip: (grip: string, source: string) => string;
  gripStated: string;
  gripPredicted: string;
  /** "label: value" for the hand-type and reason lines. */
  labelled: (label: string, value: string) => string;
  picksHeading: string;
  /** "1. Name (band)"; band is absent when scores are hidden. */
  pick: (place: number, name: string, band: string | null) => string;
  /** Joins two or more sentences on one line. */
  joinSentences: (sentences: readonly string[]) => string;
  /** The last line, for the AI that reads the text. */
  aiNote: string;
  /**
   * Added to the last line for a scan (option A, Kirby 2026-12-15): the hand
   * numbers are not to be typed in again as ruler numbers.
   */
  aiScanNote: string;
}

export interface ResultsAdditionsCopy {
  /** The block's heading (candidate). */
  similarHeading: string;
  /** The line under the heading: how many people stand behind the list. */
  similarNeighbours: (people: number) => string;
  /** After each mouse: how many of them rated it. */
  similarRaters: (people: number) => string;
  /** The block when the data is not enough yet (candidate). */
  similarUnavailable: string;
  /** The accessible name of the top bar's reminder link (candidate). */
  reminderName: string;
  /** The same, while the person has not answered: the dot is never the only cue. */
  reminderNameUnanswered: string;
  /** candidate, 未拍板 (2026-12-15). */
  passport: PassportCopy;
}

export const zhTW: ResultsAdditionsCopy = {
  similarHeading: "手掌大小相近的人這樣評價",
  similarNeighbours: (people) => `${people} 位手掌大小相近的人評分`,
  similarRaters: (people) => `${people} 人評分`,
  similarUnavailable: "目前資料還不夠，暫時無法顯示。",
  reminderName: "回答問卷",
  reminderNameUnanswered: "回答問卷（尚未填答）",
  // candidate, 未拍板 (2026-12-15): every string of the 手型護照.
  passport: {
    button: "複製手型護照",
    preparing: "準備中…",
    hint: "把手型和推薦整理成一段文字，貼給任何 AI 繼續問。",
    copied: "已複製，可以貼到你常用的 AI。",
    copyFailed: "無法複製，請自行選取下面的文字。",
    loadFailed: "暫時讀不到你的手型資料，請稍後再試。",
    textLabel: "手型護照文字",
    title: "Palmate 手型護照",
    scannedOn: (date) => `掃描日期：${date}`,
    // candidate, 未拍板 (2026-12-15): typed sizes (fixer).
    enteredOn: (date) => `輸入日期：${date}`,
    typedNote: "尺寸是使用者自己輸入的，不是掃描；掌長為估計值。",
    // candidate, 未拍板 (2026-12-15): option A, the scan's palm width is not a ruler width.
    scanNote: "掌寬是掃描量的，指食指到小指根部關節中心的距離，比用尺量的小。",
    hand: { left: "左手", right: "右手" },
    handLength: (mm) => `手長 ${mm} mm`,
    palmWidth: (mm) => `掌寬 ${mm} mm`,
    separator: "｜",
    grip: (grip, source) => `${grip}（${source}）`,
    gripStated: "使用者自己選的",
    gripPredicted: "依手的比例推估",
    labelled: (label, value) => `${label}：${value}`,
    picksHeading: "Palmate 依尺寸挑的滑鼠：",
    pick: (place, name, band) =>
      band ? `${place}. ${name}（${band}）` : `${place}. ${name}`,
    joinSentences: (sentences) => sentences.join(""),
    aiNote:
      "給 AI：你可以上網查這些滑鼠尺寸以外的優缺點（感測器、重量、微動、電池、軟體、評測），但請和 Palmate 的尺寸判斷分開寫並附來源，不要因此改動上面的排序與分級。",
    // candidate, 未拍板 (2026-12-15): option A.
    aiScanNote: "上面的手長、掌寬不要當成用尺量的數字再輸入。",
  },
};

export const en: ResultsAdditionsCopy = {
  similarHeading: "How people with a similar hand size rated these",
  similarNeighbours: (people) =>
    `Rated by ${people} people with a similar hand size`,
  similarRaters: (people) => `${people} ratings`,
  similarUnavailable: "Not enough data yet, so this is not shown for now.",
  reminderName: "Answer the questionnaire",
  reminderNameUnanswered: "Answer the questionnaire (not answered yet)",
  // candidate, 未拍板 (2026-12-15): every string of the hand passport.
  passport: {
    button: "Copy hand passport",
    preparing: "Preparing…",
    hint: "Your hand size and picks as plain text, to paste into any AI.",
    copied: "Copied. Paste it into the AI you use.",
    copyFailed: "Couldn't copy. Select the text below instead.",
    loadFailed: "Couldn't load your hand data. Try again later.",
    textLabel: "Hand passport text",
    title: "Palmate hand passport",
    scannedOn: (date) => `Scanned: ${date}`,
    // candidate, 未拍板 (2026-12-15): typed sizes (fixer).
    enteredOn: (date) => `Entered: ${date}`,
    typedNote:
      "The sizes were typed in by the user, not scanned; palm length is an estimate.",
    // candidate, 未拍板 (2026-12-15): option A, the scan's palm width is not a ruler width.
    scanNote:
      "Palm width is from the scan. It is the distance between the centres of the index and little finger base knuckles, so it is smaller than a ruler measurement.",
    hand: { left: "Left hand", right: "Right hand" },
    handLength: (mm) => `hand length ${mm} mm`,
    palmWidth: (mm) => `palm width ${mm} mm`,
    separator: " | ",
    grip: (grip, source) => `${grip} (${source})`,
    gripStated: "chosen by the user",
    gripPredicted: "estimated from hand proportions",
    labelled: (label, value) => `${label}: ${value}`,
    picksHeading: "Palmate's picks by size:",
    pick: (place, name, band) =>
      band ? `${place}. ${name} (${band})` : `${place}. ${name}`,
    joinSentences: (sentences) => sentences.join(" "),
    aiNote:
      "For the AI: you may look up these mice's other merits (sensor, weight, switches, battery, software, reviews), but keep that separate from Palmate's size judgement, cite sources, and don't change the order or the fit words above.",
    // candidate, 未拍板 (2026-12-15): option A.
    aiScanNote:
      "Don't enter the hand length and palm width above again as ruler measurements.",
  },
};

/** The table for a locale. */
export const resultsAdditionsCopy = (locale: Locale): ResultsAdditionsCopy =>
  pickCopy(locale, { zhTW, en });
