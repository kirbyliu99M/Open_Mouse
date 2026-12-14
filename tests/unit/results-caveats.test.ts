/**
 * The one shared strengths-and-caveats rule (src/lib/results/caveats.ts,
 * 2026-12-14; candidate, 未拍板). Entries are built by hand, no engine.
 */
import { describe, expect, it } from "vitest";
import { REASON_CODES } from "../../src/lib/contracts/fit";
import { FIT_BANDS } from "../../src/lib/contracts/fit-bands";
import { en, zhTW } from "../../src/lib/copy/fit-bands";
import { GOOD_MIN } from "../../src/lib/fit/bands";
import {
  CAVEAT_CODES,
  CAVEAT_MAX,
  CAVEAT_STRONG_BELOW,
  NEAR_BANDS,
  NEAR_CODES,
  NEAR_MIN,
  NEAR_SIZE_CODES,
  NEGATIVE_REASON_CODES,
  POSITIVE_REASON_CODES,
  bandMeaning,
  caveatLevelOf,
  caveatSentence,
  caveatsOf,
  nearReasonOf,
  reasonSentence,
  reasonsOf,
  shownCaveats,
  strengthsOf,
} from "../../src/lib/results/caveats";
import * as reasonText from "../../src/server/analysis/reasonText";
import {
  DEATHADDER_185_78_V1,
  FANTECH_ARIA_E_165_76_V1,
  G4_172_70_V3_PALM_HUMP2,
  G4_174_70_V3_PALM,
  G4_V1,
  G703_175_80_V1,
  G703_185_84_V1,
  HASTE_2_MINI_175_76_V1_HUMP1,
  MM720_160_82_V3_MILD_ONLY,
  MX_ANYWHERE_3S_182_70_V3_NULL_HUMP,
  REDRAGON_M813_189_80_V1,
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
      // fair: no near reason (good / very good only)
      graded(caveatEntry({ length: sub(70, 0.3, "length_long") }, 60)),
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
      // fair: no near reason (good / very good only)
      graded(
        caveatEntry({ heightHump: sub(94, 0.2, "hump_mismatch_grip") }, 60),
      ),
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
    const e = caveatEntry(
      {
        length: sub(71, 0.3, "length_long"), // mild, deficit 8.7
        frontFlare: sub(60, 0.1, "flare_crowds_fingers"), // strong, deficit 4
      },
      60, // fair: no near reason (good / very good only)
    );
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

describe("near reason (candidate, 未拍板 2026-12-14)", () => {
  const reasons = (e: Parameters<typeof reasonsOf>[0]) =>
    reasonsOf(e).map((r) => [r.subscore, r.code, r.near]);
  const list = (e: Parameters<typeof caveatsOf>[0]) =>
    shownCaveats(e).map((c) => [c.subscore, c.level]);

  it("Fantech Aria E 165/76, v1 palm, good: grip width roughly matches", () => {
    expect(reasons(FANTECH_ARIA_E_165_76_V1)).toEqual([
      ["gripWidth", "width_narrow", true],
    ]);
    expect(list(FANTECH_ARIA_E_165_76_V1)).toEqual([
      ["heightHump", "strong"],
      ["length", "mild"],
      ["thumb", "mild"],
    ]);
    const [r] = reasonsOf(FANTECH_ARIA_E_165_76_V1);
    expect(reasonSentence(r!, zhTW)).toBe("握寬和你的手大致相符。");
    expect(reasonSentence(r!, en)).toBe(en.impactNear.width_narrow);
    // The strong caveat count does not change, so neither does the band sentence.
    expect(
      bandMeaning("good", shownCaveats(FANTECH_ARIA_E_165_76_V1), zhTW),
    ).toBe(zhTW.bands.good.meaning);
  });

  it("Keychron G4 174/70, v3 palm, good: length roughly matches", () => {
    expect(reasons(G4_174_70_V3_PALM)).toEqual([
      ["length", "length_long", true],
    ]);
    expect(list(G4_174_70_V3_PALM)).toEqual([
      ["gripWidth", "strong"],
      ["heightHump", "mild"],
      ["thumb", "mild"],
    ]);
  });

  it("Keychron G4 172/70, v3 palm: a hump mismatch (81) is never the reason", () => {
    expect(reasons(G4_172_70_V3_PALM_HUMP2)).toEqual([
      ["length", "length_long", true],
    ]);
    expect(list(G4_172_70_V3_PALM_HUMP2)).toEqual([
      ["gripWidth", "strong"],
      ["heightHump", "mild"],
      ["thumb", "mild"],
    ]);
  });

  it("Redragon M813 Pro 189/80, v1 grip unstated, good: front flare, three strong caveats", () => {
    expect(reasons(REDRAGON_M813_189_80_V1)).toEqual([
      ["frontFlare", "flare_neutral", true],
    ]);
    expect(list(REDRAGON_M813_189_80_V1)).toEqual([
      ["length", "strong"],
      ["gripWidth", "strong"],
      ["heightHump", "strong"],
    ]);
  });

  it("only good and very good get one", () => {
    const at = (total: number) => ({
      ...FANTECH_ARIA_E_165_76_V1,
      total,
    });
    expect(reasonsOf(at(69))).toEqual([]);
    expect(graded(at(69))).toContainEqual(["gripWidth", "mild"]);
    expect(reasonsOf(at(30))).toEqual([]);
    expect(reasons(at(85))).toEqual([["gripWidth", "width_narrow", true]]);
  });

  // Review 2026-12-14 (candidate, 未拍板): the engine calls the hump a
  // mismatch and the 詳細 line says 「不太相符」, so it stays a caveat at any
  // score, never a 「大致相符」 reason.
  it("a hump mismatch is never a near reason, at any score; it stays a caveat", () => {
    for (const score of [70, 84, 85, 95]) {
      const e = caveatEntry(
        {
          length: sub(50, 0.3, "length_long"),
          gripWidth: sub(50, 0.25, "width_narrow"),
          heightHump: sub(score, 0.2, "hump_mismatch_grip"),
        },
        75,
      );
      expect(reasonsOf(e), String(score)).toEqual([]);
      expect(graded(e), String(score)).toContainEqual(["heightHump", "mild"]);
    }
    expect(
      (NEAR_CODES as readonly string[]).includes("hump_mismatch_grip"),
    ).toBe(false);
  });

  it("HyperX Pulsefire Haste 2 Mini 175/76, v1 claw, good: grip width, and the hump stays a 小提醒", () => {
    expect(reasons(HASTE_2_MINI_175_76_V1_HUMP1)).toEqual([
      ["gripWidth", "width_narrow", true],
    ]);
    expect(list(HASTE_2_MINI_175_76_V1_HUMP1)).toEqual([
      ["length", "strong"],
      ["heightHump", "mild"],
    ]);
  });

  it("Logitech MX Anywhere 3S 182/70, v3 fingertip, hump not rated: the height reason names height only", () => {
    expect(reasons(MX_ANYWHERE_3S_182_70_V3_NULL_HUMP)).toEqual([
      ["heightHump", "height_high", true],
    ]);
    const [r] = reasonsOf(MX_ANYWHERE_3S_182_70_V3_NULL_HUMP);
    expect(reasonSentence(r!, zhTW)).toBe("高度和你的手大致相符。");
    expect(reasonSentence(r!, zhTW)).not.toContain("駝峰");
    expect(reasonSentence(r!, en)).toBe(
      "The height roughly matches your hand.",
    );
    expect(reasonSentence(r!, en)).not.toMatch(/hump/i);
    expect(list(MX_ANYWHERE_3S_182_70_V3_NULL_HUMP)).toEqual([
      ["length", "mild"],
      ["gripWidth", "mild"],
    ]);
  });

  it("never turns a strong caveat into a reason", () => {
    const e = caveatEntry({ length: sub(69, 0.3, "length_long") }, 80);
    expect(reasonsOf(e)).toEqual([]);
    expect(graded(e)).toEqual([["length", "strong"]]);
  });

  it("tries the size codes before the others", () => {
    const e = caveatEntry(
      {
        length: sub(75, 0.3, "length_long"),
        thumb: sub(85, 0.1, "thumb_neutral"),
      },
      80,
    );
    expect(reasons(e)).toEqual([["length", "length_long", true]]);
    const none = caveatEntry(
      {
        length: sub(50, 0.3, "length_long"),
        thumb: sub(75, 0.1, "thumb_rest_missing"),
      },
      72,
    );
    expect(reasonsOf(none)).toEqual([]);
  });

  it("adds nothing when a positive code exists", () => {
    for (const e of [X2F_160_70_V1_MILD_ONLY, DEATHADDER_185_78_V1, G4_V1]) {
      expect(nearReasonOf(e)).toBeNull();
      expect(reasonsOf(e)).toEqual(
        strengthsOf(e).map((s) => ({ ...s, near: false })),
      );
    }
    expect(graded(X2F_160_70_V1_MILD_ONLY)).toEqual([
      ["length", "mild"],
      ["heightHump", "mild"],
    ]);
    expect(graded(DEATHADDER_185_78_V1)).toEqual([
      ["heightHump", "strong"],
      ["length", "mild"],
      ["thumb", "mild"],
    ]);
  });

  it("a dimension is a reason or a caveat, never both", () => {
    const scores = [40, 69, 70, 79, 80, 84, 85, 88, 95];
    const totals = [40, 60, 75, 90];
    for (const code of REASON_CODES) {
      for (const other of REASON_CODES) {
        for (const score of scores) {
          for (const total of totals) {
            const e = caveatEntry(
              {
                length: sub(score, 0.3, code),
                heightHump: sub(80, 0.2, other),
              },
              total,
            );
            const why = new Set(reasonsOf(e).map((r) => r.subscore));
            for (const c of caveatsOf(e)) {
              expect(why.has(c.subscore)).toBe(false);
            }
            const near = nearReasonOf(e);
            if (near) {
              expect(e.subscores[near.subscore].score!).toBeGreaterThanOrEqual(
                NEAR_MIN,
              );
              expect(near.code).not.toBe("hump_mismatch_grip");
            }
          }
        }
      }
    }
  });

  it("constants", () => {
    expect(NEAR_MIN).toBe(CAVEAT_STRONG_BELOW);
    expect(NEAR_BANDS).toEqual(["very_good", "good"]);
    for (const code of NEAR_SIZE_CODES) {
      expect((CAVEAT_CODES as readonly string[]).includes(code)).toBe(true);
    }
    for (const code of NEAR_CODES) {
      expect(POSITIVE_REASON_CODES.has(code)).toBe(false);
    }
  });
});
