/**
 * Words for the fit bands: what a band means for USING the mouse, and what each
 * reason code means for how it feels in the hand. zh-TW and English, same keys.
 *
 * Data only. The written analysis reads it (`src/server/analysis/input.ts`,
 * in the prose's language), and since 2026-12-14 the connector
 * (`src/server/passport-mcp/present.ts`) and the results page (`WhyList`,
 * `CaveatList`) show the impact sentences and the caveat labels, picked by the
 * one shared rule in `src/lib/results/caveats.ts`. Every string here is a
 * CANDIDATE (未拍板) until Kirby has read it. The near-reason sentences
 * (`impactNear`): see `nearReasonOf` in `src/lib/results/caveats.ts`.
 *
 * Rules the tests pin for every string:
 * - no digit and no number word (a model that echoes a sentence must not trip
 *   the no-new-numerals rule, AGENTS.md hard rule 2);
 * - no medical or health claim (`findMedicalClaimTerm`, plus a short
 *   zh-TW / English word list);
 * - it describes how a mouse tends to feel ("may", "tends to"), never a health
 *   outcome, and never how accurate the estimate is. The engine is still
 *   provisional (`fit-v0-provisional`): a band says how an estimate reads.
 *   The tests hold every string to a list of accuracy and certainty words
 *   (accurate, precise, reliable, certain, guarantee, exact, 準確, 保證 ...)
 *   and of comparisons with other people (most people, percentile, better
 *   than, average, 多數人, 別人, 百分位 ...), in both languages.
 */
import type { FitBand } from "../contracts/fit-bands";
import type { ReasonCode } from "../contracts/fit";
import type { CaveatCode, CaveatLevel, NearCode } from "../results/caveats";

export interface FitBandCopy {
  /** Per band: a short name and one sentence on what it means for use. */
  bands: Record<FitBand, { label: string; meaning: string }>;
  /** Per reason code: one sentence on what it means for how the mouse feels. */
  impact: Record<ReasonCode, string>;
  /**
   * Per caveat code: the softer sentence for a MILD caveat (`src/lib/results/caveats.ts`).
   * Never asserts a problem. 2026-12-14, candidate (未拍板).
   */
  impactMild: Record<CaveatCode, string>;
  /**
   * 「大致相符」理由（caveats.ts nearReasonOf）。只說合，不帶方向詞、不說理想、沒有數字。
   * candidate, 未拍板 (2026-12-14)
   */
  impactNear: Record<NearCode, string>;
  /**
   * The `good` meaning when the mouse has no caveat to show, so the sentence
   * never points at things the reader cannot see. 2026-12-14, candidate (未拍板).
   */
  goodMeaningNoCaveat: string;
  /** Labels of the two caveat levels: results-page headings, connector card tags. 2026-12-14, candidate (未拍板). */
  caveatLabel: Record<CaveatLevel, string>;
  /**
   * The length sub-score's sentence in the written analysis's input when the
   * hand's length is outside the catalogue for the grip used
   * (`lengthReasonsHidden` in `src/lib/results/caveats.ts`) and the engine's
   * code is `length_ideal`: no surface calls the length right then.
   * candidate, 未拍板 (2026-12-15).
   */
  lengthOutOfRange: string;
  /** One caveat that goes with any band: it is an estimate, still being tuned. */
  provisional: string;
}

export const zhTW: FitBandCopy = {
  bands: {
    very_good: {
      label: "非常適合你",
      meaning: "尺寸與握法大致吻合，日常使用應該相當自在。",
    },
    good: {
      label: "適合你",
      meaning: "大致吻合，少數地方可能需要適應。",
    },
    fair: {
      label: "勉強可用",
      // 2026-12-14 (Kirby item 2c), candidate (未拍板): no count word, so it
      // holds for one caveat or several.
      meaning: "有些地方不太吻合，長時間使用可能比較吃力。",
    },
    poor: {
      label: "不太適合",
      // 2026-12-14 (Kirby item 2c), candidate (未拍板).
      meaning: "不少地方不吻合，建議先看看其他款式。",
    },
  },
  impact: {
    length_ideal: "長度剛好，手掌與手指都能自然落在該放的位置。",
    length_short: "長度偏短：掌心後段可能沒有靠到，手指要多彎一點才握得住。",
    length_long: "長度偏長：前端按鍵可能不好搆，點擊時手指要伸直或手要往前挪。",
    width_ideal: "握寬與手掌相符，手比較能放鬆。",
    width_narrow: "握寬偏窄：容易握得比較緊才控制得住。",
    width_wide: "握寬偏寬：手指要撐得比較開，長時間使用可能比較吃力。",
    height_low: "高度偏低：掌心離桌面較近，下方的駝峰支撐較少。",
    height_ideal: "高度剛好，掌心有支撐，手腕也不必上抬。",
    height_high: "高度偏高：手腕可能被墊高，手指要越過頂部去按。",
    hump_matches_grip: "駝峰的位置符合你的握法，掌心有地方靠。",
    hump_mismatch_grip: "駝峰的位置和你的握法不太對，部分掌心可能沒有支撐。",
    flare_supports_fingers: "前端形狀讓手指有空間，也有支撐。",
    flare_neutral: "前端形狀對你的握法沒有特別加分或扣分。",
    flare_crowds_fingers: "前端形狀可能讓手指有點擠。",
    thumb_rest_supports: "拇指托板讓拇指有地方放。",
    thumb_neutral: "拇指位置對你的握法不是問題。",
    thumb_rest_missing: "你的握法會把拇指放在拇指托板上，這支沒有。",
    thumb_rest_unneeded: "這支有拇指托板，但你的握法用不到。",
    weight_in_range: "重量在你選的範圍內。",
    weight_heavier: "這支比你選的重量範圍重，快速移動時可能比較費力。",
    weight_lighter: "這支比你選的重量範圍輕。",
    descriptor_unknown: "這支滑鼠這部分的形狀還沒評過，先當作中性計算。",
    no_preference: "你沒有設定重量偏好。",
  },
  // 2026-12-14, candidate (未拍板): the mild caveats (`caveats.ts`). The
  // flare and weight ones are not reached at the current cut or not used in
  // production; they exist so the cut can move without missing copy.
  impactMild: {
    length_short: "長度比理想略短一點，大多不影響。",
    length_long: "長度比理想略長一點，大多不影響。",
    width_narrow: "握寬比理想略窄一點，大多不影響。",
    width_wide: "握寬比理想略寬一點，大多不影響。",
    height_low: "高度比理想略低一點，大多不影響。",
    height_high: "高度比理想略高一點，大多不影響。",
    hump_mismatch_grip: "駝峰位置和你的握法略有出入，大多不影響。",
    flare_crowds_fingers: "前端略為內收，手指可能稍擠，大多不影響。",
    thumb_rest_missing: "這支沒有拇指托板，拇指少了靠的地方，大多不影響。",
    weight_heavier: "比你選的重量範圍略重一點，大多不影響。",
    weight_lighter: "比你選的重量範圍略輕一點，大多不影響。",
  },
  // candidate, 未拍板 (2026-12-14): near reasons (caveats.ts nearReasonOf).
  // The height ones name height only, never the hump (see below); a height
  // near reason is skipped when the hump mismatches (2026-12-15).
  // thumb_neutral is the same as `impact.thumb_neutral` on purpose.
  impactNear: {
    length_short: "長度和你的手大致相符。",
    length_long: "長度和你的手大致相符。",
    width_narrow: "握寬和你的手大致相符。",
    width_wide: "握寬和你的手大致相符。",
    // candidate, 未拍板 (2026-12-14): height only. A height code can come
    // from a mouse whose hump is not rated, so the hump is never claimed.
    height_low: "高度和你的手大致相符。",
    height_high: "高度和你的手大致相符。",
    weight_heavier: "重量接近你選的範圍。",
    weight_lighter: "重量接近你選的範圍。",
    // A palm grip also gets flare_neutral on a mildly inward front, so the
    // sentence claims no roominess (2026-12-14, candidate, 未拍板).
    flare_neutral: "前端形狀不會妨礙你的握法。",
    thumb_neutral: "拇指位置對你的握法不是問題。",
  },
  // 2026-12-14, candidate (未拍板).
  goodMeaningNoCaveat: "大致吻合。",
  // 2026-12-14, candidate (未拍板).
  caveatLabel: { strong: "要注意", mild: "小提醒" },
  // candidate, 未拍板 (2026-12-15).
  lengthOutOfRange: "你需要的長度超出目錄範圍。",
  provisional: "依你的手部尺寸估算，計算方式仍在調整，僅供參考。",
};

export const en: FitBandCopy = {
  bands: {
    very_good: {
      label: "A very good fit",
      meaning:
        "Size and grip line up closely, so everyday use should feel comfortable.",
    },
    good: {
      label: "A good fit",
      meaning: "Mostly lines up; a few things may take getting used to.",
    },
    fair: {
      label: "A fair fit",
      // 2026-12-14, candidate (未拍板): no count word.
      meaning:
        "Some things do not line up, so long sessions may feel more tiring.",
    },
    poor: {
      label: "A poor fit",
      // 2026-12-14, candidate (未拍板).
      meaning: "Quite a few things do not line up; look at other mice first.",
    },
  },
  impact: {
    length_ideal:
      "The length lets your palm and fingers rest where they naturally fall.",
    length_short:
      "A shorter mouse leaves the back of your palm unsupported, so your fingers may curl more to hold it.",
    length_long:
      "A longer mouse can put the front buttons just out of easy reach, so you may stretch your fingers or shift your hand to click.",
    width_ideal:
      "The grip width matches your palm, so your hand can stay relaxed.",
    width_narrow:
      "A narrower mouse tends to make you grip harder to keep control.",
    width_wide:
      "A wider mouse spreads your fingers further apart, which can feel tiring over a long session.",
    height_low:
      "A lower mouse puts your palm closer to the desk, with less arch under it.",
    height_ideal: "The height supports your palm without lifting your wrist.",
    height_high:
      "A taller mouse can push your wrist upward and make your fingers reach over the top.",
    hump_matches_grip:
      "The highest point sits where your grip rests your palm.",
    hump_mismatch_grip:
      "The highest point is not where your grip rests your palm, so part of the palm may go unsupported.",
    flare_supports_fingers:
      "The front shape gives your fingers room and support.",
    flare_neutral: "The front shape is neutral for your grip.",
    flare_crowds_fingers: "The front shape may crowd your fingers.",
    thumb_rest_supports: "The thumb rest gives your thumb somewhere to settle.",
    thumb_neutral: "Thumb placement is not a concern for your grip.",
    thumb_rest_missing:
      "Your grip would rest the thumb on a thumb rest, and this mouse has none.",
    thumb_rest_unneeded:
      "This mouse has a thumb rest that your grip does not use.",
    weight_in_range: "The weight is within the range you chose.",
    weight_heavier:
      "It is heavier than the range you chose, so it may take more effort to move quickly.",
    weight_lighter: "It is lighter than the range you chose.",
    descriptor_unknown:
      "This part of this mouse has not been rated yet, so it counts as neutral.",
    no_preference: "You did not set a weight preference.",
  },
  // 2026-12-14, candidate (未拍板): the mild caveats (`caveats.ts`).
  impactMild: {
    length_short:
      "Slightly shorter than ideal; usually makes little difference.",
    length_long: "Slightly longer than ideal; usually makes little difference.",
    width_narrow:
      "Slightly narrower than ideal; usually makes little difference.",
    width_wide: "Slightly wider than ideal; usually makes little difference.",
    height_low: "Slightly lower than ideal; usually makes little difference.",
    height_high: "Slightly taller than ideal; usually makes little difference.",
    hump_mismatch_grip:
      "The highest point sits a little off from where your grip rests your palm; usually makes little difference.",
    flare_crowds_fingers:
      "The front narrows slightly, so your fingers may sit a little closer; usually makes little difference.",
    thumb_rest_missing:
      "No thumb rest, so your thumb has less to lean on; usually makes little difference.",
    weight_heavier:
      "Slightly heavier than the range you chose; usually makes little difference.",
    weight_lighter:
      "Slightly lighter than the range you chose; usually makes little difference.",
  },
  // candidate, 未拍板 (2026-12-14): near reasons (caveats.ts nearReasonOf).
  impactNear: {
    length_short: "The length roughly matches your hand.",
    length_long: "The length roughly matches your hand.",
    width_narrow: "The grip width roughly matches your hand.",
    width_wide: "The grip width roughly matches your hand.",
    // candidate, 未拍板 (2026-12-14): height only (see zh-TW).
    height_low: "The height roughly matches your hand.",
    height_high: "The height roughly matches your hand.",
    weight_heavier: "The weight is close to the range you chose.",
    weight_lighter: "The weight is close to the range you chose.",
    flare_neutral: "The front shape does not get in the way of your grip.",
    thumb_neutral: "Thumb placement is not a concern for your grip.",
  },
  // 2026-12-14, candidate (未拍板).
  goodMeaningNoCaveat: "Mostly lines up.",
  // 2026-12-14, candidate (未拍板).
  caveatLabel: { strong: "Watch out for", mild: "Small notes" },
  // candidate, 未拍板 (2026-12-15).
  lengthOutOfRange: "The length you need is outside the catalogue's range.",
  provisional:
    "An estimate from your hand size; the method is still being tuned, so treat it as a guide.",
};
