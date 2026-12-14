/**
 * 「你的理想尺寸與這支滑鼠的比較」: the grip-width row shows the width the
 * engine judged (the EFFECTIVE width, after side curvature and the ergonomic
 * thumb-rest correction), so its sign agrees with the engine's code and the
 * 「握寬」 sentence (demo prep 2026-12-15, candidate, 未拍板).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  TargetDeltas,
  targetDeltaRows,
} from "../../src/components/results/TargetDeltas";
import type { FitEntry, FitResponse } from "../../src/lib/contracts/fit";
import { en, zhTW } from "../../src/lib/copy/results-screens";
import { scoreGripWidthV1 } from "../../src/server/fit/subscores-v1";
import type { CatalogueMouse } from "../../src/server/fit/types";
import { caveatEntry } from "./fixtures/caveat-entries";

const TARGETS: FitResponse["targets"] = {
  lengthMm: 120,
  gripWidthMm: 70,
  heightMm: 40,
};

/** An ergonomic mouse with a thumb rest: listed 78 mm wide, judged ~66 mm. */
const ERGO: CatalogueMouse = {
  slug: "ergo-test",
  brand: "Test",
  model: "Ergo",
  lengthMm: 125,
  widthMm: 78,
  heightMm: 43,
  weightG: null,
  size: "medium",
  handCompatibility: "right",
  shape: "ergonomic",
  humpPlacement: null,
  frontFlare: null,
  sideCurvature: "flat",
  thumbRest: true,
  ringFingerRest: false,
};

/** A fit entry whose grip-width sub-score is the real engine's for `mouse`. */
function engineEntry(mouse: CatalogueMouse, targetMm: number): FitEntry {
  const scored = scoreGripWidthV1(mouse, targetMm);
  const entry = caveatEntry({
    gripWidth: {
      score: Math.round(scored.score ?? 0),
      weight: scored.weight,
      reason: scored.reason,
    },
  });
  return {
    ...entry,
    mouse: {
      ...entry.mouse,
      lengthMm: mouse.lengthMm,
      widthMm: mouse.widthMm,
      heightMm: mouse.heightMm,
    },
  };
}

describe("targetDeltaRows", () => {
  it("uses the engine's effective width and delta for the grip-width row", () => {
    const entry = engineEntry(ERGO, TARGETS.gripWidthMm);
    const params = entry.subscores.gripWidth.reason.params;
    const width = targetDeltaRows(TARGETS, entry).find(
      (r) => r.key === "gripWidthMm",
    )!;
    expect(width.actualMm).toBe(params.effectiveWidthMm);
    expect(width.deltaMm).toBe(params.deltaMm);
    expect(width.adjusted).toBe(true);
    expect(width.label).toBe("rowGripWidth");
  });

  it("gives the sign the engine's code has, where the listed width would flip it", () => {
    const entry = engineEntry(ERGO, TARGETS.gripWidthMm);
    const width = targetDeltaRows(TARGETS, entry).find(
      (r) => r.key === "gripWidthMm",
    )!;
    // Listed 78 is wider than the 70 target, but the judged width is narrower.
    expect(ERGO.widthMm - TARGETS.gripWidthMm).toBeGreaterThan(0);
    expect(entry.subscores.gripWidth.reason.code).toBe("width_narrow");
    expect(width.deltaMm).toBeLessThan(0);
  });

  it("keeps the listed width and no note when no correction applies", () => {
    const flat: CatalogueMouse = {
      ...ERGO,
      shape: "symmetrical",
      thumbRest: false,
    };
    const entry = engineEntry(flat, TARGETS.gripWidthMm);
    const width = targetDeltaRows(TARGETS, entry).find(
      (r) => r.key === "gripWidthMm",
    )!;
    expect(width.actualMm).toBe(78);
    expect(width.deltaMm).toBe(8);
    expect(width.adjusted).toBe(false);
  });

  it("falls back to the listed width when the sub-score carries no params", () => {
    const entry = caveatEntry({});
    const rows = targetDeltaRows(TARGETS, entry);
    expect(rows.map((r) => [r.key, r.actualMm, r.deltaMm, r.adjusted])).toEqual(
      [
        ["lengthMm", 120, 0, false],
        ["gripWidthMm", 63, -7, false],
        ["heightMm", 40, 0, false],
      ],
    );
  });

  it("leaves length and height as listed minus target", () => {
    const entry = engineEntry(ERGO, TARGETS.gripWidthMm);
    const rows = targetDeltaRows(TARGETS, entry);
    expect(rows[0]).toMatchObject({
      key: "lengthMm",
      actualMm: 125,
      deltaMm: 5,
    });
    expect(rows[2]).toMatchObject({
      key: "heightMm",
      actualMm: 43,
      deltaMm: 3,
    });
  });
});

describe("TargetDeltas", () => {
  const html = (entry: FitEntry, language: "zh-TW" | "en" = "zh-TW") =>
    renderToStaticMarkup(
      createElement(TargetDeltas, { targets: TARGETS, entry, language }),
    );

  it("labels the row 握寬 and shows the note when the width was adjusted", () => {
    const out = html(engineEntry(ERGO, TARGETS.gripWidthMm));
    expect(out).toContain(
      `<th scope="row">${zhTW.targetDeltas.rowGripWidth}</th>`,
    );
    expect(zhTW.targetDeltas.rowGripWidth).toBe("握寬");
    expect(out).toContain(zhTW.targetDeltas.gripWidthNote);
    // The listed 78.0 is not in the table; the effective width is.
    expect(out).not.toContain(">78.0<");
  });

  it("shows no note when nothing was adjusted (English too)", () => {
    const out = html(caveatEntry({}), "en");
    expect(out).toContain(en.targetDeltas.rowGripWidth);
    expect(out).not.toContain(en.targetDeltas.gripWidthNote);
    expect(out).toContain(">63.0<");
  });
});
