/**
 * The copyable 手型護照 (demo prep 2026-12-15; candidate, 未拍板): the same
 * band words, reasons and caveats as the connector (`presentEntry`), the
 * person's own hand numbers, and no number about any mouse.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { FIXTURES } from "../../src/components/results/fixtures";
import type { FitCoverage, FitResponse } from "../../src/lib/contracts/fit";
import { en as enBands, zhTW as zhBands } from "../../src/lib/copy/fit-bands";
import { en, zhTW } from "../../src/lib/copy/results-additions";
import { RESULTS_PAGE_COPY } from "../../src/lib/copy/results-page";
import {
  buildPassportText,
  PASSPORT_PICKS,
  PASSPORT_WHY_MAX,
  passportDate,
  passportHandOf,
} from "../../src/lib/results/passportText";
import {
  presentEntry,
  scoresHiddenNoteOf,
  RECOMMEND_DEFAULT_LIMIT,
  WHY_MAX,
} from "../../src/server/passport-mcp/present";
import {
  G4_V1,
  G703_185_84_V1,
  REPRODUCTIONS,
} from "./fixtures/caveat-entries";

const BASE = FIXTURES["many-results"];
const HAND = { handLengthMm: 186.6, palmWidthMm: 84.4 };
const SCANNED = new Date("2026-12-14T17:30:00Z"); // 2026-12-15 in Taipei
const ORIGINS = { site: "https://example.test", asset: "https://example.test" };

/** The many-results fit with hand-made caveat entries in front. */
const MIXED: FitResponse = {
  ...BASE,
  results: [G4_V1, G703_185_84_V1, ...BASE.results].map((e, i) => ({
    ...e,
    rank: i + 1,
  })),
};

const OUT_OF_RANGE: FitCoverage = {
  lengthOutOfRange: true,
  direction: "above",
  usedGripLengthTargetMm: 140,
  catalogueLengthRangeMm: [100, 135],
};

function text(
  fit: FitResponse = MIXED,
  language: "zh-TW" | "en" = "zh-TW",
  scannedAt: Date | null = SCANNED,
) {
  return buildPassportText({ fit, hand: HAND, scannedAt, language });
}

/** Removes everything a number may legitimately be part of. */
function withoutAllowedNumbers(out: string, fit: FitResponse): string {
  let rest = out;
  for (const e of fit.results.slice(0, PASSPORT_PICKS)) {
    rest = rest.split(`${e.mouse.brand} ${e.mouse.model}`).join("");
  }
  rest = rest.split(passportDate(SCANNED)).join("");
  rest = rest.split(` ${Math.round(HAND.handLengthMm)} mm`).join("");
  rest = rest.split(` ${Math.round(HAND.palmWidthMm)} mm`).join("");
  // List places at the start of a line.
  return rest.replace(/^\d+\. /gm, "");
}

describe("buildPassportText", () => {
  it("uses the connector's counts", () => {
    expect(PASSPORT_WHY_MAX).toBe(WHY_MAX);
    expect(PASSPORT_PICKS).toBe(RECOMMEND_DEFAULT_LIMIT);
  });

  it("names the same band word, reasons and caveats as the connector, pick by pick", () => {
    const out = text();
    for (const entry of MIXED.results.slice(0, PASSPORT_PICKS)) {
      const c = presentEntry(entry, MIXED.coverage, ORIGINS);
      const name = `${entry.mouse.brand} ${entry.mouse.model}`;
      expect(out).toContain(`${name}（${c.band}）`);
      if (c.why.length > 0) {
        expect(out).toContain(`為什麼是這支：${c.why.join("")}`);
      }
      const strong = c.watchOut.filter(
        (_, i) => c.watchOutLevels[i] === "strong",
      );
      const mild = c.watchOut.filter((_, i) => c.watchOutLevels[i] === "mild");
      if (strong.length > 0) {
        expect(out).toContain(`要注意：${strong.join("")}`);
      }
      if (mild.length > 0) {
        expect(out).toContain(`小提醒：${mild.join("")}`);
      }
    }
    // The fair G703 has strong caveats, so the test is not vacuous.
    expect(out).toContain("要注意：");
  });

  it("holds for every reproduction entry of the shared rule", () => {
    for (const entry of Object.values(REPRODUCTIONS)) {
      const fit: FitResponse = { ...BASE, results: [{ ...entry, rank: 1 }] };
      const out = text(fit);
      const c = presentEntry(entry, undefined, ORIGINS);
      for (const s of [...c.why, ...c.watchOut]) expect(out).toContain(s);
    }
  });

  it("carries no number about any mouse", () => {
    for (const fit of [MIXED, BASE, { ...MIXED, coverage: OUT_OF_RANGE }]) {
      for (const language of ["zh-TW", "en"] as const) {
        const out = text(fit, language);
        expect(withoutAllowedNumbers(out, fit)).not.toMatch(/\d/);
      }
    }
  });

  it("gives the hand, the engine-scale pair rounded like the connector, the grip and its source", () => {
    const out = text();
    const lines = out.split("\n");
    expect(lines[0]).toBe(zhTW.passport.title);
    expect(lines[1]).toBe("掃描日期：2026-12-15");
    expect(lines[2]).toBe(
      "右手｜手長 187 mm｜掌寬 84 mm｜抓握（使用者自己選的）",
    );
    expect(lines[3]).toBe(zhTW.passport.scanNote);
    expect(lines[4]).toBe("適合你的滑鼠型：中型滑鼠・抓握・寬身");
  });

  // Option A (Kirby 2026-12-15; candidate, 未拍板): a scan's numbers are
  // marked as scan numbers, and the AI is told not to type them in again.
  it("a scan: marks the hand numbers as scan numbers, in zh and en", () => {
    const out = text();
    expect(zhTW.passport.scanNote).toContain("掌寬是掃描量的");
    expect(zhTW.passport.scanNote).toContain("比用尺量的小");
    // Only the width is called a scan number: a `user-length` scan's hand
    // length is the person's own ruler number (fix round 2026-12-15).
    expect(zhTW.passport.scanNote).not.toContain("手長");
    expect(en.passport.scanNote).not.toMatch(/hand length/i);
    expect(zhTW.passport.aiScanNote).toContain("用尺量的數字");
    expect(out.split("\n").at(-1)).toBe(
      zhTW.passport.aiNote + zhTW.passport.aiScanNote,
    );
    const enOut = text(MIXED, "en");
    expect(enOut.split("\n")[3]).toBe(en.passport.scanNote);
    expect(en.passport.scanNote).toContain("smaller than a ruler");
    expect(enOut.split("\n").at(-1)).toBe(
      `${en.passport.aiNote} ${en.passport.aiScanNote}`,
    );
    expect(en.passport.aiScanNote).toContain("ruler measurements");
  });

  it("says the grip was estimated when the person did not state one", () => {
    const fit: FitResponse = {
      ...MIXED,
      gripStyle: { ...MIXED.gripStyle, stated: null },
    };
    expect(text(fit)).toContain(`（${zhTW.passport.gripPredicted}）`);
  });

  it("leaves the date out when it is not known", () => {
    expect(text(MIXED, "zh-TW", null)).not.toContain("掃描日期");
  });

  it("names no band and adds the connector's coverage note out of range", () => {
    const fit: FitResponse = { ...MIXED, coverage: OUT_OF_RANGE };
    const out = text(fit);
    for (const b of Object.values(zhBands.bands)) {
      expect(out).not.toContain(`（${b.label}）`);
    }
    expect(out).toContain(scoresHiddenNoteOf(OUT_OF_RANGE)!);
    expect(out).toContain(RESULTS_PAGE_COPY["zh-TW"].coverageNotice.above);
    // Right under the picks heading, above the list it points at (「下面」).
    const lines = out.split("\n");
    const heading = lines.indexOf(zhTW.passport.picksHeading);
    expect(lines[heading + 1]).toBe(
      RESULTS_PAGE_COPY["zh-TW"].coverageNotice.above,
    );
    expect(lines[heading + 2]).toMatch(/^1\. /);
  });

  it("typed sizes: an 輸入日期 line and a typed-not-scanned line, never 掃描日期", () => {
    const out = buildPassportText({
      fit: MIXED,
      hand: HAND,
      scannedAt: SCANNED,
      typedByHand: true,
      language: "zh-TW",
    });
    const lines = out.split("\n");
    expect(lines[1]).toBe("輸入日期：2026-12-15");
    expect(lines[3]).toBe(zhTW.passport.typedNote);
    expect(out).not.toContain("掃描日期");
    // Typed sizes are ruler sizes: no scan mark, the plain line for the AI.
    expect(out).not.toContain(zhTW.passport.scanNote);
    expect(out).not.toContain(zhTW.passport.aiScanNote);
    expect(lines.at(-1)).toBe(zhTW.passport.aiNote);
    expect(zhTW.passport.typedNote).toContain("掌長為估計值");
    const enOut = buildPassportText({
      fit: MIXED,
      hand: HAND,
      scannedAt: SCANNED,
      typedByHand: true,
      language: "en",
    });
    expect(enOut).toContain(en.passport.typedNote);
    expect(enOut).not.toContain(en.passport.scanNote);
    expect(enOut).not.toContain(en.passport.aiScanNote);
    expect(enOut).toContain("Entered: 2026-12-15");
    expect(enOut).not.toMatch(/[㐀-鿿]/);
  });

  it("ends with the provisional note and the line for the AI", () => {
    const lines = text().split("\n");
    expect(lines.at(-2)).toBe(zhBands.provisional);
    expect(lines.at(-1)).toBe(zhTW.passport.aiNote + zhTW.passport.aiScanNote);
  });

  it("writes English with the English tables and no Chinese", () => {
    const out = text(MIXED, "en");
    expect(out).not.toMatch(/[㐀-鿿]/);
    expect(out).toContain(en.passport.aiNote);
    expect(out).toContain(enBands.provisional);
    expect(out).toContain("Right hand | hand length 187 mm | palm width 84 mm");
  });

  it("lists at most PASSPORT_PICKS mice", () => {
    const out = text(BASE);
    const listed = out.split("\n").filter((l) => /^\d+\. /.test(l));
    expect(listed).toHaveLength(Math.min(PASSPORT_PICKS, BASE.results.length));
  });
});

describe("passportHandOf", () => {
  const SCAN_ID = "5f0c6f7e-1c2d-4b8a-9d3e-2a1b0c9d8e7f";
  const stored = {
    handLengthMm: 183.4,
    palmLengthMm: 101.2,
    palmWidthMm: 84.7,
  };

  it("prefers the engine-scale pair and reads the date", () => {
    expect(
      passportHandOf({
        scanId: SCAN_ID,
        hand: "right",
        measurements: stored,
        scannedAt: "2026-12-14T17:30:00.000Z",
        shownMm: { handLengthMm: 186.2, palmWidthMm: 85.1 },
      }),
    ).toEqual({
      hand: { handLengthMm: 186.2, palmWidthMm: 85.1 },
      scannedAt: new Date("2026-12-14T17:30:00.000Z"),
      typedByHand: false,
    });
    expect(
      passportHandOf({
        scanId: SCAN_ID,
        hand: "right",
        measurements: stored,
        typedByHand: true,
      }).typedByHand,
    ).toBe(true);
  });

  it("falls back to the stored pair and no date from an older server", () => {
    expect(
      passportHandOf({ scanId: SCAN_ID, hand: "left", measurements: stored }),
    ).toEqual({
      hand: { handLengthMm: 183.4, palmWidthMm: 84.7 },
      scannedAt: null,
      typedByHand: false,
    });
  });
});
