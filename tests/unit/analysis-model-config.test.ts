import { describe, expect, it } from "vitest";
import {
  DEFAULT_GEMINI_ANALYSIS_MODEL,
  resolveAnalysisModelConfig,
  resolveAnalysisModelName,
} from "../../src/server/analysis/model-config";

describe("DEFAULT_GEMINI_ANALYSIS_MODEL", () => {
  it("is gemini-4-hydrogen (Kirby, 2026-12-14)", () => {
    expect(DEFAULT_GEMINI_ANALYSIS_MODEL).toBe("gemini-4-hydrogen");
  });
});

describe("resolveAnalysisModelName", () => {
  it("returns the default when GEMINI_ANALYSIS_MODEL is unset or blank, key or no key", () => {
    expect(resolveAnalysisModelName({})).toBe(DEFAULT_GEMINI_ANALYSIS_MODEL);
    expect(resolveAnalysisModelName({ GEMINI_ANALYSIS_MODEL: "  " })).toBe(
      DEFAULT_GEMINI_ANALYSIS_MODEL,
    );
    expect(resolveAnalysisModelName({ GEMINI_API_KEY: "secret-key" })).toBe(
      DEFAULT_GEMINI_ANALYSIS_MODEL,
    );
  });

  it("returns GEMINI_ANALYSIS_MODEL, trimmed, even with no key set", () => {
    expect(
      resolveAnalysisModelName({ GEMINI_ANALYSIS_MODEL: " gemini-3.8-flash " }),
    ).toBe("gemini-3.8-flash");
  });
});

describe("resolveAnalysisModelConfig", () => {
  it("returns null when GEMINI_API_KEY is unset", () => {
    expect(resolveAnalysisModelConfig({})).toBeNull();
  });

  it("returns null when GEMINI_API_KEY is blank or whitespace-only", () => {
    expect(resolveAnalysisModelConfig({ GEMINI_API_KEY: "" })).toBeNull();
    expect(resolveAnalysisModelConfig({ GEMINI_API_KEY: "   " })).toBeNull();
  });

  it("returns the trimmed key and the default model when GEMINI_ANALYSIS_MODEL is unset", () => {
    expect(
      resolveAnalysisModelConfig({ GEMINI_API_KEY: "  secret-key  " }),
    ).toEqual({
      apiKey: "secret-key",
      modelName: DEFAULT_GEMINI_ANALYSIS_MODEL,
    });
  });

  it("uses GEMINI_ANALYSIS_MODEL, trimmed, when set", () => {
    expect(
      resolveAnalysisModelConfig({
        GEMINI_API_KEY: "secret-key",
        GEMINI_ANALYSIS_MODEL: "  gemini-3.5-flash-lite  ",
      }),
    ).toEqual({ apiKey: "secret-key", modelName: "gemini-3.5-flash-lite" });
  });

  it("falls back to the default model when GEMINI_ANALYSIS_MODEL is blank", () => {
    expect(
      resolveAnalysisModelConfig({
        GEMINI_API_KEY: "secret-key",
        GEMINI_ANALYSIS_MODEL: "   ",
      }),
    ).toEqual({
      apiKey: "secret-key",
      modelName: DEFAULT_GEMINI_ANALYSIS_MODEL,
    });
  });
});
