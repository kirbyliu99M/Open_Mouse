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

/**
 * Cooler Master MM720, hand 160 / palm width 82 / palm length 96 (r 0.6),
 * right, v3, grip NOT stated: fair (69) with mild caveats only. Read off
 * `scoreWithEngine("v3", …)` on the seed catalogue (review 2026-12-14): the
 * total comes from the grip blend, the shown sub-scores from the used grip.
 */
export const MM720_160_82_V3_MILD_ONLY = caveatEntry(
  {
    length: sub(100, 0.3, "length_ideal"),
    gripWidth: sub(86, 0.25, "width_narrow"),
    heightHump: sub(70, 0.2, "height_high"),
    frontFlare: sub(80, 0.1, "flare_neutral"),
    thumb: sub(75, 0.1, "thumb_rest_missing"),
    weight: sub(null, 0.05, "no_preference"),
  },
  69,
  "cooler-master-master-mm720",
);

/** Pulsar X2F, hand 160 / palm width 70 / r 0.52, right, v1, grip NOT stated: good (81) with mild caveats only. */
export const X2F_160_70_V1_MILD_ONLY = caveatEntry(
  {
    length: sub(75, 0.3, "length_short"),
    gripWidth: sub(100, 0.25, "width_ideal"),
    heightHump: sub(81, 0.2, "height_high"),
    frontFlare: sub(80, 0.1, "flare_neutral"),
    thumb: sub(85, 0.1, "thumb_neutral"),
    weight: sub(null, 0.05, "no_preference"),
  },
  81,
  "pulsar-x2f",
);

/*
 * Near reason (2026-12-14, candidate, 未拍板): good picks with no positive
 * code. Read off `scoreWithEngine(…)` on the seed catalogue, right hand
 * (hand length / palm length / palm width).
 */

/** Fantech Aria E, hand 165 / 94 / 76, v1, palm stated: good (77), rank 5, no positive code. */
export const FANTECH_ARIA_E_165_76_V1 = caveatEntry(
  {
    length: sub(81, 0.3, "length_long"),
    gripWidth: sub(82, 0.25, "width_narrow"),
    heightHump: sub(66, 0.2, "height_high"),
    frontFlare: sub(80, 0.1, "flare_neutral"),
    thumb: sub(75, 0.1, "thumb_rest_missing"),
    weight: sub(null, 0.05, "no_preference"),
  },
  77,
  "fantech-aria-e",
);

/** Keychron G4, hand 174 / 99 / 70, v3, palm stated: good (77), no positive code. */
export const G4_174_70_V3_PALM = caveatEntry(
  {
    length: sub(87, 0.3, "length_long"),
    gripWidth: sub(60, 0.25, "width_narrow"),
    heightHump: sub(83, 0.2, "hump_mismatch_grip"),
    frontFlare: sub(80, 0.1, "flare_neutral"),
    thumb: sub(75, 0.1, "thumb_rest_missing"),
    weight: sub(null, 0.05, "no_preference"),
  },
  77,
  "keychron-g4",
);

/** Keychron G4, hand 172 / 98 / 70, v3, palm stated: good (74); the hump (81) is two steps off, so it is never the reason. */
export const G4_172_70_V3_PALM_HUMP2 = caveatEntry(
  {
    length: sub(77, 0.3, "length_long"),
    gripWidth: sub(60, 0.25, "width_narrow"),
    heightHump: sub(81, 0.2, "hump_mismatch_grip"),
    frontFlare: sub(80, 0.1, "flare_neutral"),
    thumb: sub(75, 0.1, "thumb_rest_missing"),
    weight: sub(null, 0.05, "no_preference"),
  },
  74,
  "keychron-g4",
);

/** Redragon M813 Pro, hand 189 / 108 / 80, v1, grip NOT stated: good (70), three strong caveats. */
export const REDRAGON_M813_189_80_V1 = caveatEntry(
  {
    length: sub(63, 0.3, "length_long"),
    gripWidth: sub(68, 0.25, "width_narrow"),
    heightHump: sub(60, 0.2, "height_high"),
    frontFlare: sub(80, 0.1, "flare_neutral"),
    thumb: sub(65, 0.1, "thumb_rest_unneeded"),
    weight: sub(null, 0.05, "no_preference"),
  },
  70,
  "redragon-m813-pro",
);

/**
 * Logitech MX Anywhere 3S, hand 182 / 104 / 70, v3, fingertip stated: good
 * (81), rank 2. Its hump is not rated (`humpPlacement` null), so heightHump
 * is height only and its near reason must not claim the hump (review
 * 2026-12-14).
 */
export const MX_ANYWHERE_3S_182_70_V3_NULL_HUMP = caveatEntry(
  {
    length: sub(77, 0.3, "length_short"),
    gripWidth: sub(74, 0.125, "width_narrow"),
    heightHump: sub(88, 0.2, "height_high"),
    frontFlare: sub(null, 0.1, "descriptor_unknown"),
    thumb: sub(85, 0.1, "thumb_neutral"),
    weight: sub(null, 0.05, "no_preference"),
  },
  81,
  "logitech-mx-anywhere-3s",
);

/**
 * HyperX Pulsefire Haste 2 Mini, hand 175 / 100 / 76, v1, claw stated: good
 * (71). The hump is one step off (86, hump_mismatch_grip): the 詳細 line says
 * it does not match, so it is never a near reason; grip width is (review
 * 2026-12-14).
 */
export const HASTE_2_MINI_175_76_V1_HUMP1 = caveatEntry(
  {
    length: sub(52, 0.3, "length_long"),
    gripWidth: sub(72, 0.25, "width_narrow"),
    heightHump: sub(86, 0.2, "hump_mismatch_grip"),
    frontFlare: sub(80, 0.1, "flare_neutral"),
    thumb: sub(85, 0.1, "thumb_neutral"),
    weight: sub(null, 0.05, "no_preference"),
  },
  71,
  "hyperx-pulsefire-haste-2-mini",
);

export const REPRODUCTIONS = {
  G4_V1,
  G703_185_84_V1,
  G703_175_80_V1,
  DEATHADDER_185_78_V1,
  MM720_160_82_V3_MILD_ONLY,
  X2F_160_70_V1_MILD_ONLY,
  FANTECH_ARIA_E_165_76_V1,
  G4_174_70_V3_PALM,
  G4_172_70_V3_PALM_HUMP2,
  REDRAGON_M813_189_80_V1,
  MX_ANYWHERE_3S_182_70_V3_NULL_HUMP,
  HASTE_2_MINI_175_76_V1_HUMP1,
} as const;
