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
import { zhTW as ANSWERS_COPY } from "../../src/lib/copy/scan-answers";
import {
  TOOLS,
  callTool,
  handleMessage,
  type HandRecord,
  type PassportDeps,
} from "../../src/server/passport-mcp/protocol";
import {
  GRIP_CHOICES,
  GRIP_UNSURE,
  LENGTH_ASK,
  SCAN_NOT_TYPED,
  SCAN_WIDTH_HINT,
  TYPED_FLOW,
  TYPED_NOT_SCAN,
  TYPED_OFFER,
  WIDTH_ASK,
  parseTypedHand,
  typedMissing,
  typedNoteOf,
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

  it("one value alone is an error that names the missing one", () => {
    expect(parseTypedHand({ handLengthMm: 185, grip: "claw" })).toEqual({
      status: "error",
      message: typedMissing(["width"]),
    });
    expect(parseTypedHand({ palmWidthMm: 82, grip: "claw" })).toEqual({
      status: "error",
      message: typedMissing(["length"]),
    });
  });

  it("a grip is required, as on the site (an estimated palm says nothing about grip)", () => {
    expect(parseTypedHand({ handLengthMm: 185, palmWidthMm: 82 })).toEqual({
      status: "error",
      message: typedMissing(["grip"]),
    });
  });

  it("everything missing goes into one message, so the assistant asks once", () => {
    expect(parseTypedHand({ handLengthMm: 185 })).toEqual({
      status: "error",
      message: typedMissing(["width", "grip"]),
    });
    const m = typedMissing(["width", "grip"]);
    expect(m).toContain("還缺掌寬、握法");
    expect(m).toContain(WIDTH_ASK);
    expect(m).toContain(GRIP_CHOICES);
    expect(m).toContain("公分換成整數 mm");
    expect(m).toContain(GRIP_UNSURE);
    // Grip alone: no centimetre hint, the unsure rule, never a guess.
    const g = typedMissing(["grip"]);
    expect(g).not.toContain("公分");
    expect(g).toContain("start_scan");
    expect(g).toContain("不要替他選");
    expect(typedMissing(["length"])).not.toContain(GRIP_UNSURE);
  });

  it("centimetres passed as mm get a message that says to multiply by ten", () => {
    const r = parseTypedHand({
      handLengthMm: 18.5,
      palmWidthMm: 8.2,
      grip: "claw",
    });
    expect(r.status === "error" && r.message).toContain("乘以 10");
    const w = parseTypedHand({
      handLengthMm: 185,
      palmWidthMm: 8.2,
      grip: "claw",
    });
    expect(w.status === "error" && w.message).toContain("掌寬要在");
    expect(w.status === "error" && w.message).toContain("乘以 10");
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
    expect(narrow.status === "error" && narrow.message).toContain("start_scan");
  });

  // Option A (Kirby 2026-12-15; candidate, 未拍板): a scan width sent back as
  // a typed width (Kirby's live test: 190 / 65) is told to use a ruler
  // width or the scan instead; the length error does not mention it.
  it("both width errors say a Palmate scan or passport number is not a ruler width", () => {
    const W = MANUAL_ENTRY.handWidthRangeMm;
    const band = parseTypedHand({
      handLengthMm: 190,
      palmWidthMm: 65,
      grip: "claw",
    });
    expect(band.status).toBe("error");
    expect(band.status === "error" && band.message).toContain(SCAN_WIDTH_HINT);
    const range = parseTypedHand({
      handLengthMm: 190,
      palmWidthMm: W.min - 1,
      grip: "claw",
    });
    expect(range.status === "error" && range.message).toContain(
      SCAN_WIDTH_HINT,
    );
    const length = parseTypedHand({
      handLengthMm: MANUAL_ENTRY.handLengthRangeMm.max + 1,
      palmWidthMm: 85,
      grip: "claw",
    });
    expect(length.status === "error" && length.message).not.toContain(
      SCAN_WIDTH_HINT,
    );
    expect(SCAN_WIDTH_HINT).toContain("手型護照");
    expect(SCAN_WIDTH_HINT).toContain("尺量");
    expect(SCAN_WIDTH_HINT).not.toMatch(/\d/);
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
      expect(note).toBe(
        MANUAL_COPY.resultsNotice("18.5", "8.2") + TYPED_NOT_SCAN,
      );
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
    ).toBe(MANUAL_COPY.resultsNotice("19.0", "8.5") + TYPED_NOT_SCAN);
  });

  it("the typed sentence is the site's own manual-entry sentence, which says 掌寬 (Kirby decision 5)", () => {
    expect(MANUAL_COPY.resultsNotice("18.5", "8.2")).toContain("掌寬");
    expect(MANUAL_COPY.resultsNotice("18.5", "8.2")).not.toContain("手寬");
  });
});

describe("the typed-size conversation flow (Kirby 2026-12-15, 「可以設計一下流程」)", () => {
  it("asks with the site's own measuring and grip words", () => {
    expect(LENGTH_ASK).toBe(`手長（${MANUAL_COPY.lengthHelp}）`);
    expect(WIDTH_ASK).toContain(MANUAL_COPY.widthHelp);
    expect(GRIP_CHOICES).toBe(
      (["palm", "claw", "fingertip"] as const)
        .map(
          (g) =>
            `${g} ${ANSWERS_COPY.grip[g].name}（${ANSWERS_COPY.grip[g].hint}）`,
        )
        .join("、"),
    );
  });

  it("the server instructions carry the flow, and offer typed sizes beside the scan", async () => {
    const reply = (await handleMessage(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { loadHand: async () => null, siteOrigin: ORIGIN },
    )) as { result: { instructions: string } };
    const text = reply.result.instructions;
    expect(text).toContain(TYPED_FLOW);
    expect(text).toContain("給使用者兩個選擇");
    for (const part of [LENGTH_ASK, WIDTH_ASK, GRIP_CHOICES, GRIP_UNSURE])
      expect(TYPED_FLOW).toContain(part);
    expect(TYPED_FLOW).toContain("用左手握滑鼠的人，請他說一聲");
    expect(TYPED_FLOW).toContain("hand 不填當右手");
    expect(TYPED_FLOW).toContain("typedNote");
    // Option A (2026-12-15): with a scan, no sizes; scan numbers never go
    // back as typed sizes.
    expect(TYPED_FLOW.startsWith(SCAN_NOT_TYPED)).toBe(true);
    for (const part of [
      "不填尺寸",
      "get_hand_profile",
      "手型護照",
      "handLengthMm",
      "palmWidthMm",
      "尺量",
      // Fix round 2026-12-15: the scan claim is conditional (a typed
      // profile's numbers are ruler numbers).
      "typedByHand",
      "掃描日期",
    ])
      expect(SCAN_NOT_TYPED).toContain(part);
    // The block stays short (it rides along on every connection).
    expect(text.length).toBeLessThan(1000);
  });

  it("no scan: the hand tools offer typed sizes beside the scan link", async () => {
    for (const [name, args] of [
      ["get_hand_profile", {}],
      ["recommend", {}],
      ["check_fit", { mouse: "G703" }],
    ] as const) {
      const r = await callTool(name, args, {
        loadHand: async () => null,
        siteOrigin: ORIGIN,
      });
      expect(r.structuredContent).toMatchObject({
        hasProfile: false,
        orTyped: TYPED_OFFER,
      });
    }
    // Constant copy, no digits (hard rule 2 style).
    expect(TYPED_OFFER).not.toMatch(/\d/);
  });

  it("the grip field describes each grip and says it is required with typed sizes", () => {
    for (const name of ["recommend", "check_fit"] as const) {
      const grip = (
        TOOLS.find((t) => t.name === name)!.inputSchema.properties as Record<
          string,
          { description: string }
        >
      ).grip;
      expect(grip.description).toContain(GRIP_CHOICES);
      expect(grip.description).toContain("一定要給");
    }
  });

  it("the palm width field says a scan or passport width is not a typed size", () => {
    for (const name of ["recommend", "check_fit"] as const) {
      const width = (
        TOOLS.find((t) => t.name === name)!.inputSchema.properties as Record<
          string,
          { description: string }
        >
      ).palmWidthMm;
      expect(width.description).toContain("用尺量");
      expect(width.description).toContain(SCAN_WIDTH_HINT);
    }
  });
});
