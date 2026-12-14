/**
 * Every good / very good pick has at least one reason under 「為什麼是這支」
 * (the shared rule, `reasonsOf` in src/lib/results/caveats.ts; candidate,
 * 未拍板 2026-12-14). Kirby's connector test found a 適合你 mouse, and
 * Keychron G4, with no reason at all.
 *
 * The guarantee is measured, not proven (a near reason is never padded), so
 * this runs the real engines on the seed catalogue over a standard hand grid:
 * v1, v2, v3 x hand length {165, 175, 185, 195, 212, 225, 240} x palm width
 * {76, 82, 88} x grip {claw, palm, fingertip, unstated}, palm length =
 * round(0.57 x hand length), right hand. Catalogue rows are mapped to
 * `CatalogueMouse` below (listed rows only, first row per slug).
 *
 * 2026-12-15 (candidate, 未拍板): the lengths from 212 mm put some grips out
 * of the catalogue's length range (v2 / v3 fill `coverage`), and every call
 * passes the response's `coverage`, as the surfaces do. There no length
 * reason may appear, so a pick whose only reason was its length can be left
 * with none: v2 has a few such (scratch sweep 2026-12-15: 5 of 742 good /
 * very good out-of-range entries over a wider grid); v3 has none on this grid.
 */
import { describe, expect, it } from "vitest";
import catalogueJson from "../../src/db/seed/catalogue.json";
import type {
  FitCoverage,
  FitEntry,
  FitFeel,
  GripStyle,
} from "../../src/lib/contracts/fit";
import { bandOf } from "../../src/lib/fit/bands";
import {
  NEAR_BANDS,
  NEAR_MIN,
  caveatsOf,
  humpMismatched,
  lengthReasonsHidden,
  nearReasonOf,
  reasonsOf,
  shownCaveats,
  strengthsOf,
} from "../../src/lib/results/caveats";
import { computeSize } from "../../src/server/catalogue/size";
import type { EngineId } from "../../src/server/fit/coefficients";
import { scoreWithEngine } from "../../src/server/fit/engine";
import type { CatalogueMouse } from "../../src/server/fit/types";

type Row = Record<string, unknown> & {
  slug: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  listed?: boolean;
};
const rows = catalogueJson as unknown as Row[];
const catalogue = rows
  .filter(
    (r, i) =>
      rows.findIndex((x) => x.slug === r.slug) === i && r.listed !== false,
  )
  .map(
    (r) =>
      ({
        slug: r.slug,
        brand: r.brand,
        model: r.model,
        lengthMm: r.lengthMm,
        widthMm: r.widthMm,
        heightMm: r.heightMm,
        weightG: r.weightG ?? null,
        size: computeSize({
          lengthMm: r.lengthMm,
          widthMm: r.widthMm,
          heightMm: r.heightMm,
        }),
        handCompatibility: r.handCompatibility ?? null,
        shape: r.shape ?? null,
        humpPlacement: r.humpPlacement ?? null,
        frontFlare: r.frontFlare ?? null,
        sideCurvature: r.sideCurvature ?? null,
        thumbRest: r.thumbRest ?? null,
        ringFingerRest: null,
        connectivity: r.connectivity ?? null,
      }) as CatalogueMouse,
  );

const ENGINES: EngineId[] = ["v1", "v2", "v3"];
const LENGTHS = [165, 175, 185, 195, 212, 225, 240];
const WIDTHS = [76, 82, 88];
const GRIPS: (GripStyle | undefined)[] = [
  "claw",
  "palm",
  "fingertip",
  undefined,
];

function score(
  engine: EngineId,
  L: number,
  W: number,
  grip: GripStyle | undefined,
) {
  return scoreWithEngine(
    engine,
    {
      handLengthMm: L,
      palmLengthMm: Math.round(L * 0.57),
      palmWidthMm: W,
    } as Parameters<typeof scoreWithEngine>[1],
    catalogue,
    grip
      ? { includeVertical: false, gripStyle: grip }
      : { includeVertical: false },
    "right",
  );
}

function* gridEntries(
  engine: EngineId,
): Generator<{ e: FitEntry; coverage: FitCoverage | undefined }> {
  for (const L of LENGTHS) {
    for (const W of WIDTHS) {
      for (const grip of GRIPS) {
        const out = score(engine, L, W, grip);
        for (const e of out.results) yield { e, coverage: out.coverage };
      }
    }
  }
}

describe("why coverage on the seed catalogue (candidate, 未拍板 2026-12-14)", () => {
  it.each(ENGINES)(
    "%s: every good / very good pick has a reason, and no dimension is both a reason and a caveat",
    (engine) => {
      let checked = 0;
      let checkedOutOfRange = 0;
      const empty: string[] = [];
      for (const { e, coverage } of gridEntries(engine)) {
        const band = bandOf(e.total);
        const reasons = reasonsOf(e, coverage);
        const hidden = lengthReasonsHidden(coverage);
        const caveats = new Set(
          shownCaveats(e, coverage).map((c) => c.subscore),
        );
        for (const r of reasons) {
          expect(caveats.has(r.subscore), e.mouse.slug).toBe(false);
          if (hidden) expect(r.subscore, e.mouse.slug).not.toBe("length");
          if (r.near) {
            const score = e.subscores[r.subscore].score!;
            expect(score).toBeGreaterThanOrEqual(NEAR_MIN);
            expect(r.code).not.toBe("hump_mismatch_grip");
            if (humpMismatched(e)) {
              expect(["height_low", "height_high"]).not.toContain(r.code);
            }
          }
        }
        if (band !== null && NEAR_BANDS.includes(band)) {
          checked++;
          if (hidden) checkedOutOfRange++;
          if (reasons.length > 0) continue;
          // Out of range a pick may lose its only reason, its length
          // (never padded): only that case may be empty, and only on v2.
          const lengthOnly =
            hidden &&
            reasonsOf(e).length > 0 &&
            reasonsOf(e).every((r) => r.subscore === "length");
          if (!(engine === "v2" && lengthOnly)) {
            empty.push(`${e.mouse.slug} ${e.total}`);
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
      if (engine !== "v1") expect(checkedOutOfRange).toBeGreaterThan(0);
      expect(empty).toEqual([]);
    },
  );
});

/**
 * Kirby's live test (2026-12-14) named Logitech G903 as the 適合你 pick with
 * no reason. Survey calibration (v3, a signed-in person's own ratings) can
 * lift it to good while no sub-score is *_ideal; a scratch sweep found 352 of
 * 1,872 good / very good G903 results with no positive code. Here: v3, G903
 * rated plus one other mouse, a range of hands and feel answers.
 */
describe("G903 under survey calibration (candidate, 未拍板 2026-12-14)", () => {
  const G903 = "logitech-g903-lightspeed";
  const FEELS: FitFeel[] = [-1, 0, 1];

  it("the known case: good, no positive code, still one reason", () => {
    const out = scoreWithEngine(
      "v3",
      { handLengthMm: 170, palmLengthMm: 97, palmWidthMm: 76 } as Parameters<
        typeof scoreWithEngine
      >[1],
      catalogue,
      {
        includeVertical: false,
        gripStyle: "claw",
        references: [G903, "logitech-g502-x"].map((slug) => ({
          slug,
          grips: [],
          feel: { length: -1, width: 1, height: 0 },
          specialUse: false,
        })),
      },
      "right",
    );
    const e = out.results.find((x) => x.mouse.slug === G903)!;
    expect(bandOf(e.total)).toBe("good");
    expect(strengthsOf(e)).toEqual([]);
    expect(reasonsOf(e).length).toBeGreaterThan(0);
  });

  it("every good / very good G903 result has a reason", () => {
    let checked = 0;
    const empty: string[] = [];
    for (const L of [170, 185, 200]) {
      for (const W of [76, 82, 88]) {
        for (const grip of GRIPS) {
          for (const fl of FEELS) {
            for (const fw of FEELS) {
              const out = scoreWithEngine(
                "v3",
                {
                  handLengthMm: L,
                  palmLengthMm: Math.round(L * 0.57),
                  palmWidthMm: W,
                } as Parameters<typeof scoreWithEngine>[1],
                catalogue,
                {
                  includeVertical: false,
                  ...(grip ? { gripStyle: grip } : {}),
                  references: [G903, "logitech-g502-x"].map((slug) => ({
                    slug,
                    grips: [],
                    feel: { length: fl, width: fw, height: 0 },
                    specialUse: false,
                  })),
                },
                "right",
              );
              const e = out.results.find((x) => x.mouse.slug === G903);
              if (!e) continue;
              const band = bandOf(e.total);
              if (band === null || !NEAR_BANDS.includes(band)) continue;
              checked++;
              if (reasonsOf(e).length === 0) {
                empty.push(`${L}/${W} ${grip ?? "unstated"} ${fl},${fw}`);
              }
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(empty).toEqual([]);
  });
});

/**
 * D5 (2026-12-15, candidate, 未拍板): out of the catalogue's length range the
 * near gate still reads `bandOf(total)`, the edge-clamped total the engine
 * sorted by. Pins that, and the length rule, on v3 for large hands.
 */
describe("out of the catalogue's length range, v3 (candidate, 未拍板 2026-12-15)", () => {
  const FITTED: GripStyle[] = ["palm", "claw", "fingertip"];

  it("240 mm is above the catalogue for every grip; 212 mm only for palm", () => {
    for (const grip of FITTED) {
      expect(score("v3", 240, 88, grip).coverage).toMatchObject({
        lengthOutOfRange: true,
        direction: "above",
      });
    }
    expect(score("v3", 212, 88, "palm").coverage?.direction).toBe("above");
    expect(score("v3", 212, 88, "fingertip").coverage).toMatchObject({
      lengthOutOfRange: false,
      direction: null,
    });
  });

  it("no length reason, length caveats kept, the near gate on the clamped total, and every good / very good pick has a reason", () => {
    let hiddenRuns = 0;
    let checked = 0;
    for (const L of [212, 225, 240]) {
      for (const W of [82, 88, 95]) {
        for (const grip of FITTED) {
          const out = score("v3", L, W, grip);
          const cov = out.coverage;
          if (!lengthReasonsHidden(cov)) continue;
          hiddenRuns++;
          for (const e of out.results) {
            const at = `${L}/${W} ${grip} ${e.mouse.slug}`;
            const reasons = reasonsOf(e, cov);
            expect(
              reasons.map((r) => r.subscore),
              at,
            ).not.toContain("length");
            // Length caveats stay: every one the rule-free list has is kept.
            const lengthCaveats = (c: ReturnType<typeof caveatsOf>) =>
              c.filter((x) => x.subscore === "length");
            for (const c of lengthCaveats(caveatsOf(e))) {
              expect(caveatsOf(e, cov), at).toContainEqual(c);
            }
            const band = bandOf(e.total);
            const nearBand = band !== null && NEAR_BANDS.includes(band);
            if (nearReasonOf(e, cov) !== null) expect(nearBand, at).toBe(true);
            if (nearBand) {
              checked++;
              expect(reasons.length, at).toBeGreaterThan(0);
            }
          }
        }
      }
    }
    expect(hiddenRuns).toBeGreaterThanOrEqual(5);
    expect(checked).toBeGreaterThan(0);
  });

  it("partial (another grip in the blend is clamped, the grip used is not): reasons as before", () => {
    const out = score("v3", 212, 88, undefined);
    expect(out.coverage).toMatchObject({
      lengthOutOfRange: true,
      direction: null,
    });
    for (const e of out.results) {
      expect(reasonsOf(e, out.coverage)).toEqual(reasonsOf(e));
      expect(shownCaveats(e, out.coverage)).toEqual(shownCaveats(e));
    }
  });
});
