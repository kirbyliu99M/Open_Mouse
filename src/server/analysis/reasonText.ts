/**
 * Which fit-contract reason codes the deterministic fallback
 * (`buildFallbackOutput`) files as something in the mouse's favour and which
 * as a tradeoff. The sets now live with the one shared strengths-and-caveats
 * rule, `src/lib/results/caveats.ts` (2026-12-14), and are re-exported here
 * unchanged. The sentence for each code (what it means for how the mouse
 * feels in use) lives in `src/lib/copy/fit-bands.ts` and reaches the fallback
 * through `AnalysisInput`; it carries no digit, so the fallback never needs the
 * LLM and trivially satisfies the no-new-numerals rule.
 */
export {
  NEGATIVE_REASON_CODES,
  POSITIVE_REASON_CODES,
} from "../../lib/results/caveats";
