import { describe, expect, it } from "vitest";
import {
  analyse,
  buildFallbackOutput,
} from "../../src/server/analysis/analyse";
import { FakeTextModel } from "../../src/server/analysis/client";
import { buildAnalysisInput } from "../../src/server/analysis/input";
import { analysisOutputSchema } from "../../src/server/analysis/schema";
import {
  collectNumbers,
  findUnknownNumeral,
  stringTokens,
} from "../../src/server/analysis/numerals";
import { findMedicalClaimTerm } from "../../src/server/analysis/medicalClaims";
import { en, zhTW } from "../../src/lib/copy/fit-bands";
import { makeEntry, makeFit, makeMeasurements } from "./analysis-fixtures";
import { FANTECH_ARIA_E_165_76_V1 } from "./fixtures/caveat-entries";

const inputWith = (fit = makeFit()) =>
  buildAnalysisInput(fit, makeMeasurements(), "en");

function entryWithoutPositiveReasons() {
  const entry = makeEntry();
  return makeEntry({
    mouse: {
      ...entry.mouse,
      slug: "example-mouse",
      brand: "Example",
      model: "Mouse",
    },
    subscores: Object.fromEntries(
      Object.entries(entry.subscores).map(([key, sub]) => [
        key,
        { ...sub, reason: { code: "no_preference", params: {} } },
      ]),
    ) as typeof entry.subscores,
  });
}

async function expectAcceptedByModelChecks(
  input: ReturnType<typeof inputWith>,
) {
  const output = buildFallbackOutput(input);
  expect(analysisOutputSchema.safeParse(output).success).toBe(true);
  const exemptTokens = new Set(
    [...input.topPicks, ...input.excluded].flatMap(({ brand, model }) => [
      ...stringTokens(brand),
      ...stringTokens(model),
    ]),
  );
  for (const text of [
    output.headline,
    output.whyTopPick,
    ...output.tradeoffs,
    ...output.whatToAvoid,
    ...output.caveats,
  ]) {
    expect(findMedicalClaimTerm(text)).toBeNull();
    expect(
      findUnknownNumeral(text, collectNumbers(input), exemptTokens),
    ).toBeNull();
  }
  const client = new FakeTextModel({ answer: () => JSON.stringify(output) });
  const result = await analyse(input, client);
  expect(result.source).toBe("model");
  expect(client.calls).toHaveLength(1);
}

describe("buildFallbackOutput", () => {
  it("uses an excluded mouse and its reason in whatToAvoid, not the top pick's tradeoff", async () => {
    const input = inputWith();
    const output = buildFallbackOutput(input);
    // The fixture's front flare scores 70: a mild caveat, its softer
    // sentence (src/lib/results/caveats.ts, 2026-12-14).
    expect(output.tradeoffs).toContain(
      "The front narrows slightly, so your fingers may sit a little closer; usually makes little difference.",
    );
    expect(output.whatToAvoid).toEqual([
      "Logitech Lift Vertical: vertical shape, excluded from this comparison.",
    ]);
    await expectAcceptedByModelChecks(input);
  });

  it("never puts a runner-up top pick in whatToAvoid", async () => {
    const lower = makeEntry({
      rank: 2,
      mouse: {
        ...makeEntry().mouse,
        slug: "example-other-mouse",
        brand: "Example",
        model: "Other Mouse",
      },
      subscores: {
        ...makeEntry().subscores,
        gripWidth: {
          ...makeEntry().subscores.gripWidth,
          reason: { code: "width_narrow", params: {} },
        },
        frontFlare: {
          ...makeEntry().subscores.frontFlare,
          reason: { code: "flare_neutral", params: {} },
        },
      },
    });
    const input = inputWith(
      makeFit({ excluded: [], results: [makeEntry(), lower] }),
    );
    expect(buildFallbackOutput(input).whatToAvoid).toEqual([]);
    await expectAcceptedByModelChecks(input);
  });

  it("does not fill a single exclusion with a runner-up's negative reason", async () => {
    const lower = makeEntry({
      rank: 2,
      mouse: {
        ...makeEntry().mouse,
        slug: "example-other-mouse",
        brand: "Example",
        model: "Other Mouse",
      },
    });
    const input = inputWith(makeFit({ results: [makeEntry(), lower] }));
    expect(buildFallbackOutput(input).whatToAvoid).toEqual([
      "Logitech Lift Vertical: vertical shape, excluded from this comparison.",
    ]);
    await expectAcceptedByModelChecks(input);
  });

  it("returns no avoid items when only the top pick has a negative reason", async () => {
    const input = inputWith(makeFit({ excluded: [] }));
    expect(buildFallbackOutput(input).whatToAvoid).toEqual([]);
    await expectAcceptedByModelChecks(input);
  });

  it("lists a missing thumb rest under a palm grip as a tradeoff, and a neutral thumb area as nothing", async () => {
    const base = makeEntry();
    const withThumb = (code: "thumb_rest_missing" | "thumb_neutral") =>
      inputWith(
        makeFit({
          excluded: [],
          gripStyle: { stated: "palm", predicted: "palm", used: "palm" },
          results: [
            makeEntry({
              // No digit in the name: the default model's "2" is only allowed
              // by an unrelated reason param in the shared fixture.
              mouse: {
                ...base.mouse,
                slug: "example-mouse",
                brand: "Example",
                model: "Mouse",
              },
              subscores: {
                ...base.subscores,
                // Keep every other reason out of the tradeoffs so the thumb
                // reason is the only candidate.
                length: {
                  ...base.subscores.length,
                  reason: { code: "no_preference", params: {} },
                },
                frontFlare: {
                  ...base.subscores.frontFlare,
                  reason: { code: "no_preference", params: {} },
                },
                thumb: { score: 75, weight: 0.1, reason: { code, params: {} } },
              },
            }),
          ],
        }),
      );

    const missing = withThumb("thumb_rest_missing");
    // 75 is the only score a missing thumb rest can have: a mild caveat.
    expect(buildFallbackOutput(missing).tradeoffs).toEqual([
      "No thumb rest, so your thumb has less to lean on; usually makes little difference.",
    ]);
    await expectAcceptedByModelChecks(missing);

    expect(buildFallbackOutput(withThumb("thumb_neutral")).tradeoffs).toEqual(
      [],
    );
  });

  it("says only what the band means when no reason works in the mouse's favour, whatever the grip", async () => {
    const input = inputWith(
      makeFit({ excluded: [], results: [entryWithoutPositiveReasons()] }),
    );
    // Total 88 is `very_good`.
    expect(buildFallbackOutput(input).whyTopPick).toBe(
      "Size and grip line up closely, so everyday use should feel comfortable.",
    );
    await expectAcceptedByModelChecks(input);
  });

  it("a good top pick with no ideal dimension leads with its near reason, and that dimension is no tradeoff (candidate, 未拍板 2026-12-14)", async () => {
    const fit = makeFit({ excluded: [], results: [FANTECH_ARIA_E_165_76_V1] });
    const enInput = buildAnalysisInput(fit, makeMeasurements(), "en");
    const enOut = buildFallbackOutput(enInput);
    expect(enOut.whyTopPick).toBe(
      [en.bands.good.meaning, en.impactNear.width_narrow].join(" "),
    );
    expect(enOut.tradeoffs).toEqual([
      en.impact.height_high,
      en.impactMild.length_long,
      en.impactMild.thumb_rest_missing,
    ]);
    await expectAcceptedByModelChecks(enInput);

    const zhInput = buildAnalysisInput(fit, makeMeasurements(), "zh-TW");
    const zhOut = buildFallbackOutput(zhInput);
    expect(zhOut.whyTopPick).toBe(
      zhTW.bands.good.meaning + zhTW.impactNear.width_narrow,
    );
    expect(zhOut.tradeoffs).toEqual([
      zhTW.impact.height_high,
      zhTW.impactMild.length_long,
      zhTW.impactMild.thumb_rest_missing,
    ]);
  });

  it("gives the same band meaning when the grip style was stated", async () => {
    const input = inputWith(
      makeFit({
        gripStyle: { stated: "claw", predicted: "palm", used: "claw" },
        results: [entryWithoutPositiveReasons()],
      }),
    );
    expect(buildFallbackOutput(input).whyTopPick).toBe(
      "Size and grip line up closely, so everyday use should feel comfortable.",
    );
    await expectAcceptedByModelChecks(input);
  });
});
