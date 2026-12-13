import { describe, expect, it } from "vitest";
import { computeCacheKey } from "../../src/server/analysis/cache";
import { buildAnalysisInput } from "../../src/server/analysis/input";
import { collectNumbers } from "../../src/server/analysis/numerals";
import type { FitEntry, ReasonCode } from "../../src/lib/contracts/fit";
import { en } from "../../src/lib/copy/fit-bands";
import { CAVEAT_MAX, shownCaveats } from "../../src/lib/results/caveats";
import { makeEntry, makeFit, makeMeasurements } from "./analysis-fixtures";

describe("buildAnalysisInput", () => {
  it("replaces the engine version with a provisional flag and keeps grip style, exclusions and already-rounded targets", () => {
    const fit = makeFit();
    const input = buildAnalysisInput(fit, makeMeasurements(), "en");
    expect(input).not.toHaveProperty("engineVersion");
    expect(input.rankingProvisional).toBe(true);
    expect(input.targets).toEqual(fit.targets);
    expect(input.gripStyle).toEqual(fit.gripStyle);
    expect(input.excluded).toEqual(fit.excluded);
  });

  it("includes only the three required hand measurements", () => {
    const input = buildAnalysisInput(
      makeFit(),
      makeMeasurements({ thumbLengthMm: 55 }),
      "en",
    );
    expect(input.hand).toEqual({
      handLengthMm: 180.4,
      palmLengthMm: 105.2,
      palmWidthMm: 84.6,
    });
    expect(input.hand).not.toHaveProperty("thumbLengthMm");
  });

  it("leaves the palm length out for a typed hand size: it is an estimate, not a measurement", () => {
    const input = buildAnalysisInput(
      makeFit(),
      makeMeasurements(),
      "en",
      "manual-entry",
    );
    expect(input.hand).toEqual({ handLengthMm: 180.4, palmWidthMm: 84.6 });
    expect(input.hand).not.toHaveProperty("palmLengthMm");
    // And the numeral guard cannot be asked about it either.
    expect(collectNumbers(input)).not.toContain(105.2);
  });

  it.each([
    "paper-edge",
    "user-length",
    "printed-sheet",
    null,
    undefined,
  ] as const)("keeps the palm length for %s", (method) => {
    const input = buildAnalysisInput(
      makeFit(),
      makeMeasurements(),
      "en",
      method,
    );
    expect(input.hand.palmLengthMm).toBe(105.2);
  });

  it("a typed hand size and a measured one do not share a cached answer", () => {
    const fit = makeFit();
    const measurements = makeMeasurements();
    expect(computeCacheKey(fit, measurements, "en", "manual-entry")).not.toBe(
      computeCacheKey(fit, measurements, "en", "paper-edge"),
    );
    expect(computeCacheKey(fit, measurements, "en", null)).toBe(
      computeCacheKey(fit, measurements, "en"),
    );
  });

  it("takes at most the top 3 results, in rank order, with sub-score reasons", () => {
    const entries = [1, 2, 3, 4].map((rank) => ({
      ...makeFit().results[0]!,
      rank,
      mouse: { ...makeFit().results[0]!.mouse, slug: `mouse-${rank}` },
    }));
    const input = buildAnalysisInput(
      makeFit({ results: entries }),
      makeMeasurements(),
      "en",
    );
    expect(input.topPicks).toHaveLength(3);
    expect(input.topPicks.map((p) => p.rank)).toEqual([1, 2, 3]);
    expect(input.topPicks[0]!.subscores.length).toEqual({
      score: 90,
      band: "very_good",
      reasonCode: "length_ideal",
      impact:
        "The length lets your palm and fingers rest where they naturally fall.",
      params: { deltaMm: 1.5 },
    });
  });

  it("carries mouse dimensions engine-made numbers can be checked against", () => {
    const input = buildAnalysisInput(makeFit(), makeMeasurements(), "en");
    expect(input.topPicks[0]).toMatchObject({
      slug: "logitech-g-pro-x-superlight-2",
      lengthMm: 125,
      widthMm: 63.5,
      heightMm: 40,
      weightG: 60,
      total: 88,
      confidencePercent: 90,
    });
  });

  it("decides low confidence on the raw value, as the results page does", () => {
    // 0.597 rounds to 60%, which is not below 60 — but the page's own
    // isLowConfidence(0.597) is true, and the prose must agree with the page.
    const fit = makeFit({
      results: [{ ...makeFit().results[0]!, confidence: 0.597 }],
    });
    const entry = buildAnalysisInput(fit, makeMeasurements(), "en")
      .topPicks[0]!;
    expect(entry.confidencePercent).toBe(60);
    expect(entry.lowConfidence).toBe(true);
  });

  it("rounds mouse dimensions and every reason param, grams included, to one decimal", () => {
    const base = makeFit().results[0]!;
    const fit = makeFit({
      results: [
        {
          ...base,
          mouse: { ...base.mouse, lengthMm: 125.04, widthMm: 63.46 },
          subscores: {
            ...base.subscores,
            length: {
              ...base.subscores.length,
              reason: { code: "length_ideal", params: { deltaMm: 1.4999999 } },
            },
            weight: {
              ...base.subscores.weight,
              reason: {
                code: "weight_in_range",
                params: { deltaG: 1.4000000000000057 },
              },
            },
          },
        },
      ],
    });
    const entry = buildAnalysisInput(fit, makeMeasurements(), "en")
      .topPicks[0]!;
    expect(entry.lengthMm).toBe(125);
    expect(entry.widthMm).toBe(63.5);
    expect(entry.subscores.length.params).toEqual({ deltaMm: 1.5 });
    expect(entry.subscores.weight.params).toEqual({ deltaG: 1.4 });
  });

  it("rounds confidence to a whole percent, and targets and hand to one decimal", () => {
    const fit = makeFit({
      targets: { lengthMm: 118.456, gripWidthMm: 62.456, heightMm: 39.456 },
      results: [{ ...makeFit().results[0]!, confidence: 0.7575757575757576 }],
    });
    const input = buildAnalysisInput(
      fit,
      makeMeasurements({ handLengthMm: 180.456 }),
      "en",
    );
    expect(input.topPicks[0]!.confidencePercent).toBe(76);
    expect(input.targets.lengthMm).toBe(118.5);
    expect(input.hand.handLengthMm).toBe(180.5);
    expect(JSON.stringify(input)).not.toContain("0.7575757575757576");
  });
});

describe("buildAnalysisInput excluded totals", () => {
  it("keeps a wrong_hand exclusion's total out of the input and out of the allowed numerals", () => {
    const fit = makeFit({
      excluded: [
        {
          slug: "acme-lefty",
          brand: "Acme",
          model: "Lefty",
          reason: "wrong_hand",
          total: 58,
        },
      ],
    });
    const input = buildAnalysisInput(fit, makeMeasurements(), "en");
    expect(input.excluded).toEqual([
      {
        slug: "acme-lefty",
        brand: "Acme",
        model: "Lefty",
        reason: "wrong_hand",
      },
    ]);
    expect(input.excluded[0]).not.toHaveProperty("total");
    expect(JSON.stringify(input)).not.toContain("58");
    expect(collectNumbers(input).has(58)).toBe(false);
  });
});

describe("buildAnalysisInput — fit-v1 grip weights", () => {
  const raw = {
    palm: 0.24696504024757157,
    claw: 0.552849419090578,
    fingertip: 0.20018554066185035,
  };
  const fit = makeFit({
    engineVersion: "fit-v1-candidate.3",
    gripStyle: { stated: null, predicted: "claw", used: "claw", weights: raw },
  });

  it("rounds the weights to two decimals, and the raw floats are not in the input", () => {
    const input = buildAnalysisInput(fit, makeMeasurements(), "en");
    expect(input.gripStyle.weights).toEqual({
      palm: 0.25,
      claw: 0.55,
      fingertip: 0.2,
    });
    const numbers = collectNumbers(input);
    for (const v of Object.values(raw)) expect(numbers.has(v)).toBe(false);
    expect(numbers.has(0.55)).toBe(true);
  });

  it("leaves the fit response itself unchanged", () => {
    buildAnalysisInput(fit, makeMeasurements(), "en");
    expect(fit.gripStyle.weights).toEqual(raw);
  });
});

describe("buildAnalysisInput — the shared caveat rule (caveats.ts, 2026-12-14)", () => {
  const at = (score: number | null, code: ReasonCode, weight = 0.2) => ({
    score,
    weight,
    reason: { code, params: {} },
  });
  const fitOf = (entry: FitEntry) => makeFit({ results: [entry] });

  it("grades a caveat sub-score and gives it the matching sentence; a positive one has no caveat key", () => {
    const base = makeEntry();
    const entry = makeEntry({
      subscores: {
        ...base.subscores,
        length: at(40, "length_long", 0.3),
        gripWidth: at(80, "width_narrow", 0.25),
      },
    });
    const top = buildAnalysisInput(fitOf(entry), makeMeasurements(), "en")
      .topPicks[0]!;
    expect(top.subscores.length.caveat).toBe("strong");
    expect(top.subscores.length.impact).toBe(en.impact.length_long);
    expect(top.subscores.gripWidth.caveat).toBe("mild");
    expect(top.subscores.gripWidth.impact).toBe(en.impactMild.width_narrow);
    expect(top.subscores.weight).not.toHaveProperty("caveat");
    expect(top.subscores.weight.impact).toBe(en.impact.weight_in_range);
  });

  it("lists the shown caveats in the shared order, at most three", () => {
    const entry = makeEntry({
      subscores: {
        length: at(40, "length_long", 0.3),
        gripWidth: at(30, "width_narrow", 0.25),
        heightHump: at(60, "height_high", 0.2),
        frontFlare: at(60, "flare_crowds_fingers", 0.1),
        thumb: at(75, "thumb_rest_missing", 0.1),
        weight: at(null, "no_preference", 0.05),
      },
    });
    const top = buildAnalysisInput(fitOf(entry), makeMeasurements(), "en")
      .topPicks[0]!;
    expect(top.caveatOrder).toEqual(shownCaveats(entry).map((c) => c.subscore));
    // Deficits: length 18, grip width 17.5, height 8, flare 4; thumb is mild.
    expect(top.caveatOrder).toEqual(["length", "gripWidth", "heightHump"]);
    expect(top.caveatOrder.length).toBeLessThanOrEqual(CAVEAT_MAX);
  });

  const noCaveat = (total: number) => {
    const base = makeEntry();
    return makeEntry({
      total,
      subscores: {
        ...base.subscores,
        frontFlare: at(80, "flare_neutral", 0.1),
      },
    });
  };

  it("gives a good entry with no caveat the no-caveat meaning", () => {
    const top = buildAnalysisInput(
      fitOf(noCaveat(75)),
      makeMeasurements(),
      "en",
    ).topPicks[0]!;
    expect(top.caveatOrder).toEqual([]);
    expect(top.bandMeaning).toBe(en.goodMeaningNoCaveat);
  });

  it("sends no band meaning for a fair entry with no caveat", () => {
    const top = buildAnalysisInput(
      fitOf(noCaveat(60)),
      makeMeasurements(),
      "en",
    ).topPicks[0]!;
    expect(top.band).toBe("fair");
    expect(top).not.toHaveProperty("bandMeaning");
  });

  it("keeps the caveat word in the unscored mode, and still no score, band or params", () => {
    const base = makeEntry();
    const entry = makeEntry({
      subscores: { ...base.subscores, length: at(40, "length_long", 0.3) },
    });
    const input = buildAnalysisInput(
      makeFit({
        results: [entry],
        engineVersion: "fit-v3.0-candidate.0",
        coverage: {
          lengthOutOfRange: true,
          direction: "above",
          usedGripLengthTargetMm: 150.2,
          catalogueLengthRangeMm: [70.4, 138.4],
        },
      }),
      makeMeasurements(),
      "en",
    );
    expect(input.scoreMode).toBe("unscored");
    const sub = input.topPicks[0]!.subscores.length;
    expect(sub.caveat).toBe("strong");
    expect(sub).not.toHaveProperty("score");
    expect(sub).not.toHaveProperty("band");
    expect(sub).not.toHaveProperty("params");
    expect(input.topPicks[0]!.caveatOrder).toEqual(["length", "frontFlare"]);
  });
});
