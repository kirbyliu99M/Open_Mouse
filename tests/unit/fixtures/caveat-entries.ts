/**
 * Fit entries for the shared caveat rule (`src/lib/results/caveats.ts`,
 * 2026-12-14), built by hand: no engine runs here. The four "reproductions"
 * pin the DISPLAYED sub-scores the 2026-12-14 build spec (§7) read off
 * `scoreWithEngine("v1", …)` on the seed catalogue; totals are the ones
 * reported there. Not a test file itself.
 */
import {
  SUBSCORES,
  type FitEntry,
  type ReasonCode,
  type Subscore,
} from "../../../src/lib/contracts/fit";

export type Sub = FitEntry["subscores"][Subscore];

export function sub(
  score: number | null,
  weight: number,
  code: ReasonCode,
): Sub {
  return { score, weight, reason: { code, params: {} } };
}

/** An entry whose sub-scores are all neutral (`descriptor_unknown`, null) unless overridden. */
export function caveatEntry(
  subscores: Partial<FitEntry["subscores"]>,
  total = 80,
  slug = "test-mouse",
): FitEntry {
  const base = Object.fromEntries(
    SUBSCORES.map((k) => [k, sub(null, 0.1, "descriptor_unknown")]),
  ) as FitEntry["subscores"];
  return {
    rank: 1,
    mouse: {
      slug,
      brand: "Test",
      model: slug,
      lengthMm: 120,
      widthMm: 63,
      heightMm: 40,
      weightG: null,
      size: "medium",
    },
    total,
    confidence: 0.9,
    subscores: { ...base, ...subscores },
  };
}

/** Keychron G4, hand 185 / 105 / 72, right, v1, claw stated: very_good (92). */
export const G4_V1 = caveatEntry(
  {
    length: sub(85, 0.3, "length_long"),
    gripWidth: sub(100, 0.25, "width_ideal"),
    heightHump: sub(94, 0.2, "hump_mismatch_grip"),
    frontFlare: sub(100, 0.1, "flare_supports_fingers"),
    thumb: sub(85, 0.1, "thumb_neutral"),
    weight: sub(null, 0.05, "no_preference"),
  },
  92,
  "keychron-g4",
);

/** Logitech G703, hand 185 / palm width 84, v1, claw stated: fair (59). */
export const G703_185_84_V1 = caveatEntry(
  {
    length: sub(42, 0.3, "length_long"),
    gripWidth: sub(63, 0.25, "width_narrow"),
    heightHump: sub(51, 0.2, "height_high"),
    frontFlare: sub(95, 0.1, "flare_supports_fingers"),
    thumb: sub(85, 0.1, "thumb_neutral"),
    weight: sub(null, 0.05, "no_preference"),
  },
  59,
  "logitech-g703",
);

/** Logitech G703, hand 175 / palm width 80, v1, claw stated: fair (55), the reported card bug. */
export const G703_175_80_V1 = caveatEntry(
  {
    length: sub(9, 0.3, "length_long"),
    gripWidth: sub(93, 0.25, "width_ideal"),
    heightHump: sub(43, 0.2, "height_high"),
    frontFlare: sub(95, 0.1, "flare_supports_fingers"),
    thumb: sub(85, 0.1, "thumb_neutral"),
    weight: sub(null, 0.05, "no_preference"),
  },
  55,
  "logitech-g703",
);

/** Razer DeathAdder V3, hand 185 / palm width 78, v1, palm stated: good (72). */
export const DEATHADDER_185_78_V1 = caveatEntry(
  {
    length: sub(71, 0.3, "length_long"),
    gripWidth: sub(91, 0.25, "width_ideal"),
    heightHump: sub(41, 0.2, "height_high"),
    frontFlare: sub(80, 0.1, "flare_neutral"),
    thumb: sub(75, 0.1, "thumb_rest_missing"),
    weight: sub(null, 0.05, "no_preference"),
  },
  72,
  "razer-deathadder-v3",
);

export const REPRODUCTIONS = {
  G4_V1,
  G703_185_84_V1,
  G703_175_80_V1,
  DEATHADDER_185_78_V1,
} as const;
