import { describe, expect, it } from "vitest";
import {
  ANALYSIS_DAILY_MODEL_CAP_DEFAULT,
  ANALYSIS_RATE_LIMIT_MAX,
  ANALYSIS_RATE_LIMIT_MAX_UPPER,
  globalModelCallRateLimitKey,
  parseAnalysisDailyModelCap,
  parseAnalysisRateLimitMax,
} from "../../src/server/analysis/rate-limit-config";

describe("parseAnalysisRateLimitMax (per-IP, demo quota)", () => {
  it("defaults to 5 per window when the env var is unset", () => {
    expect(ANALYSIS_RATE_LIMIT_MAX).toBe(5);
    expect(parseAnalysisRateLimitMax(undefined)).toBe(5);
  });

  it("returns the parsed value for a valid positive integer string", () => {
    expect(parseAnalysisRateLimitMax("60")).toBe(60);
    expect(parseAnalysisRateLimitMax("1")).toBe(1);
  });

  it("accepts the allowed maximum itself", () => {
    expect(ANALYSIS_RATE_LIMIT_MAX_UPPER).toBe(1000);
    expect(parseAnalysisRateLimitMax("1000")).toBe(1000);
  });

  it.each([
    ["zero", "0"],
    ["a negative number", "-5"],
    ["a fraction", "12.5"],
    ["not a number at all", "banana"],
    ["an empty string", ""],
    ["whitespace only", "   "],
    ["a huge float with no fractional part", "1e308"],
    ["a value just above the allowed maximum", "1001"],
  ])("falls back to the default for %s", (_label, value) => {
    expect(parseAnalysisRateLimitMax(value)).toBe(ANALYSIS_RATE_LIMIT_MAX);
  });
});

describe("parseAnalysisDailyModelCap", () => {
  it("returns the default when the env var is unset", () => {
    expect(parseAnalysisDailyModelCap(undefined)).toBe(
      ANALYSIS_DAILY_MODEL_CAP_DEFAULT,
    );
  });

  it("returns the parsed value for a valid positive integer string", () => {
    expect(parseAnalysisDailyModelCap("250")).toBe(250);
    expect(parseAnalysisDailyModelCap("1")).toBe(1);
  });

  it.each([
    ["zero", "0"],
    ["a negative number", "-5"],
    ["a fraction", "12.5"],
    ["not a number at all", "banana"],
    ["an empty string", ""],
    ["whitespace only", "   "],
    // PR #56 review nit: `Number.isInteger(1e308)` is true (a huge float
    // with no fractional part still passes it), so without an explicit
    // upper bound this parsed as a real, effectively-infinite cap instead
    // of falling back — verified against the pre-fix implementation.
    ["a value far beyond any sane cap (isInteger-true but not safe)", "1e308"],
    ["a value just above the allowed maximum", "100001"],
  ])("falls back to the default for %s", (_label, value) => {
    expect(parseAnalysisDailyModelCap(value)).toBe(
      ANALYSIS_DAILY_MODEL_CAP_DEFAULT,
    );
  });

  it("accepts the allowed maximum itself", () => {
    expect(parseAnalysisDailyModelCap("100000")).toBe(100000);
  });
});

describe("globalModelCallRateLimitKey", () => {
  it("formats as global:analysis:<UTC yyyy-mm-dd>", () => {
    expect(globalModelCallRateLimitKey(new Date("2026-09-24T12:00:00Z"))).toBe(
      "global:analysis:2026-09-24",
    );
  });

  it("uses the UTC calendar day, not the local one, at a UTC-day boundary", () => {
    expect(
      globalModelCallRateLimitKey(new Date("2026-09-24T00:00:00.000Z")),
    ).toBe("global:analysis:2026-09-24");
    expect(
      globalModelCallRateLimitKey(new Date("2026-09-24T23:59:59.999Z")),
    ).toBe("global:analysis:2026-09-24");
  });

  it("pads single-digit months and days to two digits", () => {
    expect(globalModelCallRateLimitKey(new Date("2026-01-05T00:00:00Z"))).toBe(
      "global:analysis:2026-01-05",
    );
  });

  it("changes once the UTC day rolls over", () => {
    const beforeMidnight = globalModelCallRateLimitKey(
      new Date("2026-09-24T23:59:59.999Z"),
    );
    const afterMidnight = globalModelCallRateLimitKey(
      new Date("2026-09-25T00:00:00.000Z"),
    );
    expect(beforeMidnight).not.toBe(afterMidnight);
  });
});
