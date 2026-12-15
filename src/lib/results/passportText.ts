/**
 * The copyable 手型護照 (demo prep 2026-12-15; candidate, 未拍板): a short
 * plain text a person pastes into any AI (ChatGPT, Gemini, a local model).
 *
 * What it says comes from the same places as the connector
 * (`src/server/passport-mcp/present.ts`) and the results page: the band word
 * (`bandOf` → `fit-bands.ts` label), the reasons (`reasonsOf`, the first
 * `PASSPORT_WHY_MAX`, as the connector's `WHY_MAX`) and the caveats
 * (`shownCaveats`, strong then mild) of `caveats.ts`, worded by
 * `reasonSentence` / `caveatSentence`. Out of the catalogue's length range no
 * band is named and the results page's own coverage notice is put right
 * under the picks heading (it says 「下面是最接近的幾支」), as the card draws
 * it above the list. Typed sizes (manual entry) get the date line
 * 「輸入日期」 and a line saying they were typed, not scanned, as the results
 * page's manual-entry notice and the connector's `typedByHand` do. A scan
 * gets a line under the hand line instead, saying the palm width is a scan
 * number, smaller than a ruler width (the length is not called one: a
 * `user-length` scan's length is the person's ruler number), and the line for
 * the AI says not to type the numbers in again as ruler numbers (option A,
 * Kirby 2026-12-15; candidate, 未拍板): typed sizes in an assistant mean a
 * ruler width, which the engine scales down.
 *
 * Numbers: the only millimetres are the person's own hand length and palm
 * width (engine scale, rounded to whole mm as the connector does), plus the
 * scan date and list places. No mouse dimension, weight or score is ever
 * written (the connector's rule). Pure and client-safe: relative imports only.
 */
import type { FitResponse } from "../contracts/fit";
import type { Locale } from "../contracts/locale";
import type { ScanMeasurementsResponse } from "../contracts/measurement";
import { en as enBands, zhTW as zhBands } from "../copy/fit-bands";
import { resultsAdditionsCopy } from "../copy/results-additions";
import { RESULTS_PAGE_COPY } from "../copy/results-page";
import { bandOf } from "../fit/bands";
import {
  caveatSentence,
  reasonSentence,
  reasonsOf,
  shownCaveats,
  type CaveatLevel,
} from "./caveats";

/**
 * Picks in the text: the overall top of the ranking, as many as the
 * connector's `recommend` gives by default. candidate, 未拍板 (2026-12-15).
 */
export const PASSPORT_PICKS = 3;
/**
 * Reasons per pick: the connector's `WHY_MAX`, so the sentences are the
 * connector's. candidate, 未拍板 (2026-12-15).
 */
export const PASSPORT_WHY_MAX = 2;

/** The person's own hand numbers, on the engine's scale (`shownMm`). */
export interface PassportHand {
  handLengthMm: number;
  palmWidthMm: number;
}

export interface PassportInput {
  fit: Pick<
    FitResponse,
    "hand" | "gripStyle" | "handType" | "results" | "coverage"
  >;
  hand: PassportHand;
  /** When the scan was made; null leaves the date line out. */
  scannedAt: Date | null;
  /** The sizes were typed in (manual entry), not scanned. */
  typedByHand?: boolean;
  language: Locale;
}

/**
 * The hand numbers and date of a `GET /api/scans/{id}/measurements` answer:
 * `shownMm` (engine scale) when the server sent it, otherwise the stored pair;
 * `scannedAt` as a Date, or null when absent or unreadable.
 */
export function passportHandOf(m: ScanMeasurementsResponse): {
  hand: PassportHand;
  scannedAt: Date | null;
  typedByHand: boolean;
} {
  const hand = m.shownMm ?? {
    handLengthMm: m.measurements.handLengthMm,
    palmWidthMm: m.measurements.palmWidthMm,
  };
  const at = m.scannedAt === undefined ? null : new Date(m.scannedAt);
  return {
    hand: { handLengthMm: hand.handLengthMm, palmWidthMm: hand.palmWidthMm },
    scannedAt: at !== null && !Number.isNaN(at.getTime()) ? at : null,
    typedByHand: m.typedByHand === true,
  };
}

const BAND_COPY = { "zh-TW": zhBands, en: enBands } as const;
const INDENT = "   ";

/** Taipei calendar date, YYYY-MM-DD (the connector's `taipeiDate`). */
export function passportDate(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/** The text, lines joined with "\n". */
export function buildPassportText({
  fit,
  hand,
  scannedAt,
  typedByHand = false,
  language,
}: PassportInput): string {
  const copy = resultsAdditionsCopy(language).passport;
  const page = RESULTS_PAGE_COPY[language];
  const bands = BAND_COPY[language];
  const scoresHidden = fit.coverage?.lengthOutOfRange === true;

  const lines: string[] = [copy.title];
  if (scannedAt !== null && !Number.isNaN(scannedAt.getTime())) {
    const date = passportDate(scannedAt);
    lines.push(typedByHand ? copy.enteredOn(date) : copy.scannedOn(date));
  }
  lines.push(
    [
      copy.hand[fit.hand],
      copy.handLength(Math.round(hand.handLengthMm)),
      copy.palmWidth(Math.round(hand.palmWidthMm)),
      copy.grip(
        page.handGrip[fit.gripStyle.used],
        fit.gripStyle.stated ? copy.gripStated : copy.gripPredicted,
      ),
    ].join(copy.separator),
  );
  // Option A (Kirby 2026-12-15; candidate, 未拍板): typed sizes say they
  // were typed; a scan says its palm width is not a ruler width.
  lines.push(typedByHand ? copy.typedNote : copy.scanNote);
  if (fit.handType) {
    const t = fit.handType;
    lines.push(
      copy.labelled(
        page.handKicker,
        [
          page.handSize[t.size],
          page.handGrip[t.grip],
          page.handWidth[t.width],
        ].join(page.handTitleSeparator),
      ),
    );
  }

  lines.push("", copy.picksHeading);
  if (scoresHidden) {
    lines.push(page.coverageNotice[fit.coverage?.direction ?? "partial"]);
  }
  fit.results.slice(0, PASSPORT_PICKS).forEach((entry, i) => {
    const band = scoresHidden ? null : bandOf(entry.total);
    lines.push(
      copy.pick(
        i + 1,
        `${entry.mouse.brand} ${entry.mouse.model}`,
        band ? bands.bands[band].label : null,
      ),
    );
    const why = reasonsOf(entry, fit.coverage)
      .slice(0, PASSPORT_WHY_MAX)
      .map((r) => reasonSentence(r, bands));
    if (why.length > 0) {
      lines.push(
        INDENT + copy.labelled(page.whyHeading, copy.joinSentences(why)),
      );
    }
    const caveats = shownCaveats(entry, fit.coverage);
    for (const level of ["strong", "mild"] as const satisfies CaveatLevel[]) {
      const sentences = caveats
        .filter((c) => c.level === level)
        .map((c) => caveatSentence(c, bands));
      if (sentences.length > 0) {
        lines.push(
          INDENT +
            copy.labelled(
              bands.caveatLabel[level],
              copy.joinSentences(sentences),
            ),
        );
      }
    }
  });

  lines.push(
    "",
    bands.provisional,
    typedByHand
      ? copy.aiNote
      : copy.joinSentences([copy.aiNote, copy.aiScanNote]),
  );
  return lines.join("\n");
}
