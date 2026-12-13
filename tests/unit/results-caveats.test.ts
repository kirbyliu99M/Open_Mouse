/**
 * The one shared strengths-and-caveats rule (src/lib/results/caveats.ts,
 * 2026-12-14; candidate, 未拍板). Entries are built by hand, no engine.
 */
import { describe, expect, it } from "vitest";
import { FIT_BANDS } from "../../src/lib/contracts/fit-bands";
import { en, zhTW } from "../../src/lib/copy/fit-bands";
import { GOOD_MIN } from "../../src/lib/fit/bands";
import {
  CAVEAT_CODES,
  CAVEAT_MAX,
  CAVEAT_STRONG_BELOW,
  NEGATIVE_REASON_CODES,
  POSITIVE_REASON_CODES,
  bandMeaning,
  caveatLevelOf,
  caveatSentence,
  caveatsOf,
  shownCaveats,
  strengthsOf,
} from "../../src/lib/results/caveats";
import * as reasonText from "../../src/server/analysis/reasonText";
import {
  DEATHADDER_185_78_V1,
  G4_V1,
  G703_175_80_V1,
  G703_185_84_V1,
  MM720_160_82_V3_MILD_ONLY,
  X2F_160_70_V1_MILD_ONLY,
  caveatEntry,
  sub,
} from "./fixtures/caveat-entries";

const graded = (e: Parameters<typeof caveatsOf>[0]) =>
  caveatsOf(e).map((c) => [c.subscore, c.level]);

describe("caveat grading", () => {
  it("cuts at the good band floor: below is strong, at or above is mild", () => {
    expect(CAVEAT_STRONG_BELOW).toBe(GOOD_MIN);
    expect(caveatLevelOf(69)).toBe("strong");
    expect(caveatLevelOf(70)).toBe("mild");
    expect(
      graded(caveatEntry({ length: sub(69, 0.3, "length_long") })),
    ).toEqual([["length", "strong"]]);
    expect(
      graded(caveatEntry({ length: sub(70, 0.3, "length_long") })),
    ).toEqual([["length", "mild"]]);
  });

  it("grades the fixed-table codes where their only values land", () => {
    expect(
      graded(caveatEntry({ frontFlare: sub(60, 0.1, "flare_crowds_fingers") })),
    ).toEqual([["frontFlare", "strong"]]);
    expect(
      graded(caveatEntry({ thumb: sub(75, 0.1, "thumb_rest_missing") })),
    ).toEqual([["thumb", "mild"]]);
    expect(
      graded(caveatEntry({ heightHump: sub(94, 0.2, "hump_mismatch_grip") })),
    ).toEqual([["heightHump", "mild"]]);
    expect(
      graded(caveatEntry({ heightHump: sub(60, 0.2, "hump_mismatch_grip") })),
    ).toEqual([["heightHump", "strong"]]);
  });

  it("never counts neutral or positive codes, and ignores a null score", () => {
    const e = caveatEntry({
      length: sub(95, 0.3, "length_ideal"),
      gripWidth: sub(null, 0.25, "width_narrow"),
      heightHump: sub(40, 0.2, "hump_matches_grip"),
      frontFlare: sub(80, 0.1, "flare_neutral"),
      thumb: sub(65, 0.1, "thumb_rest_unneeded"),
      weight: sub(null, 0.05, "no_preference"),
    });
    expect(caveatsOf(e)).toEqual([]);
    const thumbNeutral = caveatEntry({ thumb: sub(85, 0.1, "thumb_neutral") });
    expect(caveatsOf(thumbNeutral)).toEqual([]);
    expect(caveatsOf(caveatEntry({}))).toEqual([]);
  });
});

describe("caveat order", () => {
  it("puts strong before mild even when the mild one has the larger deficit", () => {
    const e = caveatEntry({
      length: sub(71, 0.3, "length_long"), // mild, deficit 8.7
      frontFlare: sub(60, 0.1, "flare_crowds_fingers"), // strong, deficit 4
    });
    expect(graded(e)).toEqual([
      ["frontFlare", "strong"],
      ["length", "mild"],
    ]);
  });

  it("orders within a level by weight x (100 - score), then weight, then sub-score order", () => {
    const e = caveatEntry({
      length: sub(60, 0.3, "length_long"), // 12
      gripWidth: sub(40, 0.25, "width_narrow"), // 15
      heightHump: sub(40, 0.2, "height_high"), // 12, lighter than length
    });
    expect(caveatsOf(e).map((c) => c.subscore)).toEqual([
      "gripWidth",
      "length",
      "heightHump",
    ]);
    // Same deficit and same weight: sub-score order decides.
    const tie = caveatEntry({
      frontFlare: sub(60, 0.1, "flare_crowds_fingers"),
      thumb: sub(60, 0.1, "thumb_rest_missing"),
    });
    expect(caveatsOf(tie).map((c) => c.subscore)).toEqual([
      "frontFlare",
      "thumb",
    ]);
  });

  it("keeps one caveat per code (the first in the shared order)", () => {
    const e = caveatEntry({
      length: sub(40, 0.3, "length_long"),
      gripWidth: sub(50, 0.25, "length_long"),
    });
    expect(caveatsOf(e)).toEqual([
      { subscore: "length", code: "length_long", level: "strong" },
    ]);
  });

  it("shows at most three", () => {
    const e = caveatEntry({
      length: sub(40, 0.3, "length_long"),
      gripWidth: sub(40, 0.25, "width_narrow"),
      heightHump: sub(40, 0.2, "height_high"),
      frontFlare: sub(60, 0.1, "flare_crowds_fingers"),
      thumb: sub(75, 0.1, "thumb_rest_missing"),
    });
    expect(caveatsOf(e)).toHaveLength(5);
    expect(CAVEAT_MAX).toBe(3);
    expect(shownCaveats(e).map((c) => c.subscore)).toEqual([
      "length",
      "gripWidth",
      "heightHump",
    ]);
  });
});

describe("strengthsOf", () => {
  it("returns the highest-scoring positive sub-scores, highest first", () => {
    const e = caveatEntry({
      length: sub(95, 0.2, "length_ideal"),
      gripWidth: sub(90, 0.2, "width_ideal"),
      heightHump: sub(85, 0.15, "height_ideal"),
      frontFlare: sub(10, 0.15, "flare_supports_fingers"),
      thumb: sub(20, 0.15, "thumb_rest_supports"),
      weight: sub(30, 0.15, "weight_in_range"),
    });
    expect(
      strengthsOf(e)
        .slice(0, 3)
        .map((s) => s.subscore),
    ).toEqual(["length", "gripWidth", "heightHump"]);
  });

  it("never includes a sub-score with a null score", () => {
    const e = caveatEntry({
      length: sub(null, 0.2, "length_ideal"),
      gripWidth: sub(null, 0.2, "width_ideal"),
      heightHump: sub(70, 0.15, "height_ideal"),
      frontFlare: sub(60, 0.15, "flare_supports_fingers"),
      thumb: sub(null, 0.15, "thumb_rest_supports"),
      weight: sub(40, 0.15, "weight_in_range"),
    });
    expect(strengthsOf(e).map((s) => s.subscore)).toEqual([
      "heightHump",
      "frontFlare",
      "weight",
    ]);
  });

  it("breaks ties on score by weight, heavier first", () => {
    const e = caveatEntry({
      length: sub(80, 0.2, "length_ideal"),
      gripWidth: sub(80, 0.05, "width_ideal"),
      heightHump: sub(80, 0.15, "height_ideal"),
    });
    expect(
      strengthsOf(e)
        .slice(0, 2)
        .map((s) => s.subscore),
    ).toEqual(["length", "heightHump"]);
  });

  it("returns fewer when fewer positives exist, and never a neutral or negative code", () => {
    const e = caveatEntry({
      length: sub(90, 0.2, "length_ideal"),
      gripWidth: sub(100, 0.25, "width_narrow"),
      frontFlare: sub(80, 0.1, "flare_neutral"),
      thumb: sub(85, 0.1, "thumb_neutral"),
    });
    expect(strengthsOf(e)).toEqual([
      { subscore: "length", code: "length_ideal" },
    ]);
  });
});

describe("caveatSentence", () => {
  it("uses the mild sentence for mild and the impact sentence for strong", () => {
    expect(caveatSentence({ code: "length_long", level: "mild" }, zhTW)).toBe(
      zhTW.impactMild.length_long,
    );
    expect(caveatSentence({ code: "length_long", level: "strong" }, zhTW)).toBe(
      zhTW.impact.length_long,
    );
    expect(caveatSentence({ code: "width_wide", level: "mild" }, en)).toBe(
      en.impactMild.width_wide,
    );
  });
});

describe("bandMeaning", () => {
  const strong = { level: "strong" } as const;
  const mild = { level: "mild" } as const;
  it("never claims mismatches the reader cannot see", () => {
    for (const copy of [zhTW, en]) {
      expect(bandMeaning("very_good", [], copy)).toBe(
        copy.bands.very_good.meaning,
      );
      expect(bandMeaning("very_good", [strong], copy)).toBe(
        copy.bands.very_good.meaning,
      );
      expect(bandMeaning("very_good", [mild], copy)).toBe(
        copy.bands.very_good.meaning,
      );
      expect(bandMeaning("good", [], copy)).toBe(copy.goodMeaningNoCaveat);
      expect(bandMeaning("good", [strong], copy)).toBe(copy.bands.good.meaning);
      expect(bandMeaning("good", [strong, mild], copy)).toBe(
        copy.bands.good.meaning,
      );
      for (const band of ["fair", "poor"] as const) {
        expect(bandMeaning(band, [], copy)).toBeNull();
        expect(bandMeaning(band, [strong], copy)).toBe(
          copy.bands[band].meaning,
        );
        expect(bandMeaning(band, [mild, mild, strong], copy)).toBe(
          copy.bands[band].meaning,
        );
      }
    }
    expect(FIT_BANDS).toEqual(["very_good", "good", "fair", "poor"]);
  });

  it("counts only strong caveats: a small note is not a mismatch (review 2026-12-14)", () => {
    for (const copy of [zhTW, en]) {
      expect(bandMeaning("good", [mild, mild], copy)).toBe(
        copy.goodMeaningNoCaveat,
      );
      for (const band of ["fair", "poor"] as const) {
        expect(bandMeaning(band, [mild], copy)).toBeNull();
        expect(bandMeaning(band, [mild, mild, mild], copy)).toBeNull();
      }
    }
  });

  it("MM720 v3, grip unstated, fair with small notes only: no fair sentence", () => {
    const shown = shownCaveats(MM720_160_82_V3_MILD_ONLY);
    expect(shown.map((c) => [c.subscore, c.level])).toEqual([
      ["heightHump", "mild"],
      ["gripWidth", "mild"],
      ["thumb", "mild"],
    ]);
    expect(bandMeaning("fair", shown, zhTW)).toBeNull();
    const x2f = shownCaveats(X2F_160_70_V1_MILD_ONLY);
    expect(x2f.every((c) => c.level === "mild")).toBe(true);
    expect(bandMeaning("good", x2f, zhTW)).toBe(zhTW.goodMeaningNoCaveat);
  });
});

describe("reproductions (displayed sub-scores, 2026-12-14 build spec §7)", () => {
  const list = (e: Parameters<typeof caveatsOf>[0]) =>
    shownCaveats(e).map((c) => [c.subscore, c.level]);

  it("Keychron G4, v1 claw, very_good: two small notes", () => {
    expect(list(G4_V1)).toEqual([
      ["length", "mild"],
      ["heightHump", "mild"],
    ]);
  });

  it("G703 185/84, v1 claw, fair: three strong caveats, worst first", () => {
    expect(list(G703_185_84_V1)).toEqual([
      ["length", "strong"],
      ["heightHump", "strong"],
      ["gripWidth", "strong"],
    ]);
  });

  it("G703 175/80, v1 claw, fair: length and height, both strong", () => {
    expect(list(G703_175_80_V1)).toEqual([
      ["length", "strong"],
      ["heightHump", "strong"],
    ]);
  });

  it("DeathAdder V3 185/78, v1 palm, good: height strong, length and thumb mild", () => {
    expect(list(DEATHADDER_185_78_V1)).toEqual([
      ["heightHump", "strong"],
      ["length", "mild"],
      ["thumb", "mild"],
    ]);
  });
});

describe("copy and sets", () => {
  it("has a mild sentence for every caveat code in both languages", () => {
    for (const copy of [zhTW, en]) {
      expect(Object.keys(copy.impactMild).sort()).toEqual(
        [...CAVEAT_CODES].sort(),
      );
      for (const code of CAVEAT_CODES) {
        expect(copy.impactMild[code].length).toBeGreaterThan(0);
        expect(copy.impactMild[code]).not.toBe(copy.impact[code]);
      }
    }
  });

  it("NEGATIVE_REASON_CODES is the caveat list, and reasonText re-exports the same sets", () => {
    expect([...NEGATIVE_REASON_CODES].sort()).toEqual(
      [...new Set(CAVEAT_CODES)].sort(),
    );
    expect(reasonText.NEGATIVE_REASON_CODES).toBe(NEGATIVE_REASON_CODES);
    expect(reasonText.POSITIVE_REASON_CODES).toBe(POSITIVE_REASON_CODES);
    for (const code of POSITIVE_REASON_CODES) {
      expect(NEGATIVE_REASON_CODES.has(code)).toBe(false);
    }
  });
});
