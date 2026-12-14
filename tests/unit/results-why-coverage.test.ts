/**
 * Every good / very good pick has at least one reason under 「為什麼是這支」
 * (the shared rule, `reasonsOf` in src/lib/results/caveats.ts; candidate,
 * 未拍板 2026-12-14). Kirby's connector test found a 適合你 mouse, and
 * Keychron G4, with no reason at all.
 *
 * The guarantee is measured, not proven (a near reason is never padded), so
 * this runs the real engines on the seed catalogue over a standard hand grid:
 * v1, v2, v3 x hand length {165, 175, 185, 195} x palm width {76, 82, 88} x
 * grip {claw, palm, fingertip, unstated}, palm length = round(0.57 x hand
 * length), right hand. The catalogue rows are mapped the same way as the
 * 2026-12-14 review scripts (`why-fix/judge/beforeafter.mts`).
 */
import { describe, expect, it } from "vitest";
import catalogueJson from "../../src/db/seed/catalogue.json";
import type { FitEntry, GripStyle } from "../../src/lib/contracts/fit";
import { bandOf } from "../../src/lib/fit/bands";
import {
  HUMP_NEAR_MIN,
  NEAR_BANDS,
  nearMinOf,
  reasonsOf,
  shownCaveats,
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
const LENGTHS = [165, 175, 185, 195];
const WIDTHS = [76, 82, 88];
const GRIPS: (GripStyle | undefined)[] = [
  "claw",
  "palm",
  "fingertip",
  undefined,
];

function* gridEntries(engine: EngineId): Generator<FitEntry> {
  for (const L of LENGTHS) {
    for (const W of WIDTHS) {
      for (const grip of GRIPS) {
        const out = scoreWithEngine(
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
        yield* out.results;
      }
    }
  }
}

describe("why coverage on the seed catalogue (candidate, 未拍板 2026-12-14)", () => {
  it.each(ENGINES)(
    "%s: every good / very good pick has a reason, and no dimension is both a reason and a caveat",
    (engine) => {
      let checked = 0;
      const empty: string[] = [];
      for (const e of gridEntries(engine)) {
        const band = bandOf(e.total);
        const reasons = reasonsOf(e);
        const caveats = new Set(shownCaveats(e).map((c) => c.subscore));
        for (const r of reasons) {
          expect(caveats.has(r.subscore), e.mouse.slug).toBe(false);
          if (r.near) {
            const score = e.subscores[r.subscore].score!;
            expect(score).toBeGreaterThanOrEqual(nearMinOf(r.code));
            if (r.code === "hump_mismatch_grip") {
              expect(score).toBeGreaterThanOrEqual(HUMP_NEAR_MIN);
            }
          }
        }
        if (band !== null && NEAR_BANDS.includes(band)) {
          checked++;
          if (reasons.length === 0) empty.push(`${e.mouse.slug} ${e.total}`);
        }
      }
      expect(checked).toBeGreaterThan(0);
      expect(empty).toEqual([]);
    },
  );
});
