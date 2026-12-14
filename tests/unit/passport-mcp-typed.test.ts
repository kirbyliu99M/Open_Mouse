/**
 * Typed hand sizes in the connector (demo prep 2026-12-15, candidate, 未拍板):
 * `recommend` / `check_fit` may score a hand length and palm width the person
 * typed in their assistant instead of the stored scan, the way the site's
 * manual entry does, and store nothing.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import catalogueJson from "../../src/db/seed/catalogue.json";
import descriptorsJson from "../../src/db/seed/logitech-descriptors.json";
import factsJson from "../../src/db/seed/logitech-facts.json";
import seedJson from "../../src/db/seed/logitech.json";
import { fitPreferencesSchema } from "../../src/lib/contracts/fit";
import {
  MANUAL_ENTRY,
  estimatePalmLengthMm,
} from "../../src/lib/contracts/measurement";
import { zhTW as MANUAL_COPY } from "../../src/lib/copy/manualEntry";
import type { CatalogueEntry } from "../../src/server/catalogue/candidate-map";
import {
  buildSeedRows,
  type FactsFile,
  toCatalogueMouse,
} from "../../src/server/catalogue/catalogue-rows";
import type {
  DescriptorRecord,
  SpecRecord,
} from "../../src/server/catalogue/seed-rows";
import { loadOwnedFit, scoreOwnedHand } from "../../src/server/fit/core";
import { listedOnly } from "../../src/server/fit/listed";
import {
  TOOLS,
  callTool,
  type HandRecord,
  type PassportDeps,
} from "../../src/server/passport-mcp/protocol";
import {
  TYPED_BOTH_NEEDED,
  TYPED_GRIP_NEEDED,
  TYPED_NOT_SCAN,
  parseTypedHand,
  typedNoteOf,
  typedSizeSentence,
  typedOwnedScan,
} from "../../src/server/passport-mcp/typed";
import { makeEntry, makeFit, makeMeasurements } from "./analysis-fixtures";
import {
  createFakeFitRepo,
  createFakeScanRepo,
} from "./fixtures/fake-fit-deps";

const ORIGIN = "https://preview.example";

describe("parseTypedHand", () => {
  it("neither value: use the scan", () => {
    expect(parseTypedHand({})).toEqual({ status: "none" });
    expect(parseTypedHand({ grip: "claw" })).toEqual({ status: "none" });
  });

  it("both values and a grip: whole mm, right hand by default", () => {
    expect(
      parseTypedHand({ handLengthMm: 185.4, palmWidthMm: 82.6, grip: "claw" }),
    ).toEqual({
      status: "ok",
      typed: {
        hand: "right",
        handLengthMm: 185,
        palmWidthMm: 83,
        gripStyle: "claw",
      },
    });
    expect(
      parseTypedHand({
        handLengthMm: 185,
        palmWidthMm: 82,
        grip: "palm",
        hand: "left",
      }),
    ).toMatchObject({ status: "ok", typed: { hand: "left" } });
  });

  it("one value alone is an error", () => {
    expect(parseTypedHand({ handLengthMm: 185, grip: "claw" })).toEqual({
      status: "error",
      message: TYPED_BOTH_NEEDED,
    });
    expect(parseTypedHand({ palmWidthMm: 82, grip: "claw" })).toEqual({
      status: "error",
      message: TYPED_BOTH_NEEDED,
    });
  });

  it("a grip is required, as on the site (an estimated palm says nothing about grip)", () => {
    expect(parseTypedHand({ handLengthMm: 185, palmWidthMm: 82 })).toEqual({
      status: "error",
      message: TYPED_GRIP_NEEDED,
    });
  });

  it("the site's manual-entry limits, range then width / length band", () => {
    const L = MANUAL_ENTRY.handLengthRangeMm;
    const W = MANUAL_ENTRY.handWidthRangeMm;
    const at = (len: number, w: number) =>
      parseTypedHand({ handLengthMm: len, palmWidthMm: w, grip: "claw" })
        .status;
    expect(at(L.min, Math.ceil(L.min * 0.45))).toBe("ok");
    expect(at(L.max, Math.round(L.max * 0.45))).toBe("ok");
    expect(at(L.min - 1, 70)).toBe("error");
    expect(at(L.max + 1, 100)).toBe("error");
    expect(at(185, W.min - 1)).toBe("error");
    expect(at(185, W.max + 1)).toBe("error");
    // In range, but too narrow / too wide for 185 mm (band 0.38–0.56).
    expect(at(185, 60)).toBe("error");
    expect(at(185, 110)).toBe("error");
    const narrow = parseTypedHand({
      handLengthMm: 185,
      palmWidthMm: 60,
      grip: "claw",
    });
    expect(narrow.status === "error" && narrow.message).toContain("185 mm");
  });
});

describe("typedOwnedScan: the site's manual-entry record, in memory", () => {
  it("three numbers, palm length estimated, manual-entry, never corrected", () => {
    expect(
      typedOwnedScan({
        hand: "right",
        handLengthMm: 190,
        palmWidthMm: 85,
        gripStyle: "claw",
      }),
    ).toEqual({
      hand: "right",
      gripStyleStated: "claw",
      palmThicknessStated: null,
      measurements: {
        handLengthMm: 190,
        palmLengthMm: estimatePalmLengthMm(190),
        palmWidthMm: 85,
      },
      calibrationMethod: "manual-entry",
      parallaxCorrected: false,
    });
  });

  it("scores exactly like a stored manual-entry scan of the same numbers", async () => {
    const built = buildSeedRows(
      seedJson as unknown as SpecRecord[],
      descriptorsJson as unknown as DescriptorRecord[],
      {
        facts: factsJson as unknown as FactsFile,
        entries: catalogueJson as unknown as CatalogueEntry[],
      },
    );
    const catalogue = listedOnly(
      [...built.withDescriptors, ...built.withoutDescriptors].map((r) => ({
        ...toCatalogueMouse(r),
        id: r.slug,
      })),
    );
    const owned = typedOwnedScan({
      hand: "right",
      handLengthMm: 190,
      palmWidthMm: 85,
      gripStyle: "claw",
    });
    const prefs = fitPreferencesSchema.parse({ gripStyle: "claw" });
    const typed = await scoreOwnedHand(
      "5f0c6f7e-1c2d-4b8a-9d3e-2a1b0c9d8e7f",
      owned,
      { userId: null },
      prefs,
      { fitRepo: createFakeFitRepo(catalogue).repo },
    );
    const stored = await loadOwnedFit(
      "5f0c6f7e-1c2d-4b8a-9d3e-2a1b0c9d8e7f",
      { userId: null, cookieSessionId: "c" },
      prefs,
      {
        scanRepo: createFakeScanRepo(vi.fn(async () => owned)),
        fitRepo: createFakeFitRepo(catalogue).repo,
        now: () => new Date("2026-12-15T00:00:00Z"),
      },
    );
    if (stored.status !== "ok") throw new Error("unreachable");
    expect(typed.fit).toEqual(stored.fit);
    expect(typed.calibrationMethod).toBe("manual-entry");
    // The typed width is handed back as typed (the engine reads it x 0.77).
    expect(typed.measurements.palmWidthMm).toBe(85);
    expect(typed.fit.gripStyle.used).toBe("claw");
  });
});

describe("recommend / check_fit with typed sizes", () => {
  const record: HandRecord = {
    fit: makeFit({
      results: [
        {
          ...makeEntry(),
          total: 90,
          mouse: {
            ...makeEntry().mouse,
            slug: "a",
            brand: "Acme",
            model: "One",
          },
        },
      ],
    }),
    measurements: makeMeasurements(),
    scan: null,
  };
  const deps = (loadHand: PassportDeps["loadHand"]): PassportDeps => ({
    loadHand,
    siteOrigin: ORIGIN,
  });
  const typedArgs = { handLengthMm: 185, palmWidthMm: 82, grip: "claw" };

  it.each(["recommend", "check_fit"] as const)(
    "%s passes the typed hand to the loader and says it was typed",
    async (tool) => {
      const loadHand = vi.fn(async () => record);
      const args =
        tool === "check_fit" ? { mouse: "Acme One", ...typedArgs } : typedArgs;
      const r = await callTool(tool, args, deps(loadHand));
      expect(r.isError).toBe(false);
      expect(loadHand).toHaveBeenCalledWith({
        gripStyle: "claw",
        typed: {
          hand: "right",
          handLengthMm: 185,
          palmWidthMm: 82,
          gripStyle: "claw",
        },
      });
      const note = (r.structuredContent as { typedNote: string }).typedNote;
      expect(note).toBe(typedSizeSentence("18.5", "8.2") + TYPED_NOT_SCAN);
      // One word for the measure in a connector answer (fixer 2026-12-15).
      expect(note).toContain("掌寬");
      expect(note).not.toContain("手寬");
      expect(note).toContain("不是用掃描結果");
      expect(note).toContain("不會存檔");
    },
  );

  it("without typed sizes the note is null and the loader gets the grip only", async () => {
    const loadHand = vi.fn(async () => ({
      ...record,
      scan: { scannedAt: new Date(), calibrationMethod: "card-edge" },
    }));
    const r = await callTool("recommend", { grip: "palm" }, deps(loadHand));
    expect(loadHand).toHaveBeenCalledWith({ gripStyle: "palm" });
    expect(
      (r.structuredContent as { typedNote: unknown }).typedNote,
    ).toBeNull();
  });

  it("bad typed sizes are a tool error and never reach the loader", async () => {
    const loadHand = vi.fn(async () => record);
    for (const [tool, args] of [
      ["recommend", { handLengthMm: 185, palmWidthMm: 82 }],
      ["recommend", { handLengthMm: 185, grip: "claw" }],
      [
        "check_fit",
        { mouse: "Acme One", handLengthMm: 400, palmWidthMm: 82, grip: "claw" },
      ],
      ["recommend", { handLengthMm: "185", palmWidthMm: 82, grip: "claw" }],
      [
        "recommend",
        { handLengthMm: 185, palmWidthMm: 82, grip: "claw", hand: "both" },
      ],
    ] as const) {
      const r = await callTool(tool, args, deps(loadHand));
      expect(r.isError).toBe(true);
    }
    expect(loadHand).not.toHaveBeenCalled();
  });

  it("the tool schemas offer the typed fields with the site's limits", () => {
    for (const name of ["recommend", "check_fit"] as const) {
      const props = TOOLS.find((t) => t.name === name)!.inputSchema
        .properties as Record<string, { minimum?: number; maximum?: number }>;
      expect(props.handLengthMm).toMatchObject({
        minimum: MANUAL_ENTRY.handLengthRangeMm.min,
        maximum: MANUAL_ENTRY.handLengthRangeMm.max,
      });
      expect(props.palmWidthMm).toMatchObject({
        minimum: MANUAL_ENTRY.handWidthRangeMm.min,
        maximum: MANUAL_ENTRY.handWidthRangeMm.max,
      });
      expect(props.hand).toBeDefined();
    }
    // get_hand_profile stays the stored scan only.
    expect(
      Object.keys(
        TOOLS.find((t) => t.name === "get_hand_profile")!.inputSchema
          .properties,
      ),
    ).toEqual([]);
  });

  it("typedNoteOf formats centimetres like the results page", () => {
    expect(
      typedNoteOf({
        hand: "left",
        handLengthMm: 190,
        palmWidthMm: 85,
        gripStyle: "palm",
      }),
    ).toBe(typedSizeSentence("19.0", "8.5") + TYPED_NOT_SCAN);
  });

  it("the typed sentence is the site's manual-entry sentence with 掌寬 for 手寬", () => {
    expect(typedSizeSentence("18.5", "8.2")).toBe(
      MANUAL_COPY.resultsNotice("18.5", "8.2").replace("手寬", "掌寬"),
    );
  });
});
