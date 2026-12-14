/**
 * 「為什麼是這支」 shows only reasons in the mouse's favour, and 「要注意」 /
 * 「小提醒」 show the caveats of the shared rule (src/lib/results/caveats.ts,
 * 2026-12-14; candidate). The connector names the same things in the same
 * order: its two reasons are the first two of the page's list, its
 * watch-outs are the page's caveats.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { CaveatList, WhyList } from "../../src/components/results/WhyList";
import type { FitCoverage, FitEntry } from "../../src/lib/contracts/fit";
import type { Locale } from "../../src/lib/contracts/locale";
import { en, zhTW } from "../../src/lib/copy/fit-bands";
import { CAVEAT_CODES } from "../../src/lib/results/caveats";
import { presentEntry } from "../../src/server/passport-mcp/present";
import { REPRODUCTIONS, caveatEntry, sub } from "./fixtures/caveat-entries";

const whyHtml = (entry: FitEntry, language: Locale = "zh-TW") =>
  renderToStaticMarkup(createElement(WhyList, { entry, language }));
const caveatHtml = (entry: FitEntry, language: Locale = "zh-TW") =>
  renderToStaticMarkup(createElement(CaveatList, { entry, language }));

/** The sentences of a list, in order (the text span of each item). */
function sentences(html: string): string[] {
  return [
    ...html.matchAll(/<span class="results-why-text">([^<]*)<\/span>/g),
  ].map((m) => m[1]!);
}

describe("WhyList", () => {
  it("never shows a caveat sentence, even when the caveat has the top score", () => {
    for (const code of CAVEAT_CODES) {
      const e = caveatEntry({
        length: sub(100, 0.3, code),
        gripWidth: sub(60, 0.25, "width_ideal"),
      });
      const html = whyHtml(e);
      expect(html).not.toContain(zhTW.impact[code]);
      expect(html).not.toContain(zhTW.impactMild[code]);
      expect(sentences(html)).toEqual([zhTW.impact.width_ideal]);
    }
  });

  it("a good pick with no ideal dimension shows one near reason, never also as a caveat (candidate, 未拍板 2026-12-14)", () => {
    const fantech = REPRODUCTIONS.FANTECH_ARIA_E_165_76_V1;
    expect(sentences(whyHtml(fantech))).toEqual([zhTW.impactNear.width_narrow]);
    expect(sentences(whyHtml(fantech, "en"))).toEqual([
      en.impactNear.width_narrow,
    ]);
    expect(caveatHtml(fantech)).not.toContain(zhTW.impactMild.width_narrow);
    expect(caveatHtml(fantech, "en")).not.toContain(en.impactMild.width_narrow);
    expect(whyHtml(fantech)).toMatch(/<li data-subscore="gripWidth">/);

    const g4 = REPRODUCTIONS.G4_174_70_V3_PALM;
    expect(sentences(whyHtml(g4))).toEqual([zhTW.impactNear.length_long]);
    expect(caveatHtml(g4)).not.toContain('data-subscore="length"');
    expect(caveatHtml(g4)).not.toContain(zhTW.impactMild.length_long);
  });

  // 2026-12-15, candidate (未拍板): the same out-of-range length rule as the
  // connector and the analysis (caveats.ts `lengthReasonsHidden`).
  it("out of the catalogue's length range: no length reason; the length caveat moves to CaveatList", () => {
    const above: FitCoverage = {
      lengthOutOfRange: true,
      direction: "above",
      usedGripLengthTargetMm: 150.2,
      catalogueLengthRangeMm: [70.4, 138.4],
    };
    const g4 = REPRODUCTIONS.G4_174_70_V3_PALM;
    const why = renderToStaticMarkup(
      createElement(WhyList, { entry: g4, language: "zh-TW", coverage: above }),
    );
    expect(why).not.toContain('data-subscore="length"');
    const caveats = renderToStaticMarkup(
      createElement(CaveatList, {
        entry: g4,
        language: "zh-TW",
        coverage: above,
      }),
    );
    // The connector names the same things (present.ts reads the same rule).
    const card = presentEntry(g4, above, {
      site: "https://example.test",
      asset: "https://example.test",
    });
    expect(sentences(why)).toEqual(card.why);
    expect(sentences(caveats)).toEqual(card.watchOut);
    const ideal = caveatEntry({
      length: sub(95, 0.3, "length_ideal"),
      gripWidth: sub(90, 0.25, "width_ideal"),
    });
    expect(
      sentences(
        renderToStaticMarkup(
          createElement(WhyList, {
            entry: ideal,
            language: "zh-TW",
            coverage: above,
          }),
        ),
      ),
    ).toEqual([zhTW.impact.width_ideal]);
  });

  it("shows nothing when no reason works in the mouse's favour", () => {
    expect(whyHtml(caveatEntry({ length: sub(40, 0.3, "length_long") }))).toBe(
      "",
    );
  });
});

describe("CaveatList", () => {
  it("draws 「要注意」 then 「小提醒」 with the shared sentences", () => {
    const html = caveatHtml(REPRODUCTIONS.DEATHADDER_185_78_V1);
    expect(html.indexOf(">要注意</h2>")).toBeGreaterThan(0);
    expect(html.indexOf(">小提醒</h2>")).toBeGreaterThan(
      html.indexOf(">要注意</h2>"),
    );
    expect(sentences(html)).toEqual([
      zhTW.impact.height_high,
      zhTW.impactMild.length_long,
      zhTW.impactMild.thumb_rest_missing,
    ]);
    expect(html).toMatch(/<li data-subscore="heightHump" data-level="strong">/);
  });

  it("draws only the level it has", () => {
    const html = caveatHtml(REPRODUCTIONS.G4_V1);
    expect(html).not.toContain("要注意");
    expect(html).toContain(">小提醒</h2>");
    const strongOnly = caveatHtml(REPRODUCTIONS.G703_175_80_V1);
    expect(strongOnly).toContain(">要注意</h2>");
    expect(strongOnly).not.toContain("小提醒");
  });

  it("renders nothing when there is no caveat", () => {
    expect(
      caveatHtml(caveatEntry({ length: sub(95, 0.3, "length_ideal") })),
    ).toBe("");
  });

  it("takes its headings from caveatLabel in both languages", () => {
    const e = caveatEntry({
      length: sub(40, 0.3, "length_long"),
      thumb: sub(75, 0.1, "thumb_rest_missing"),
    });
    for (const [language, copy] of [
      ["zh-TW", zhTW],
      ["en", en],
    ] as const) {
      const html = caveatHtml(e, language);
      expect(html).toContain(`>${copy.caveatLabel.strong}</h2>`);
      expect(html).toContain(`>${copy.caveatLabel.mild}</h2>`);
      expect(sentences(html)).toEqual([
        copy.impact.length_long,
        copy.impactMild.thumb_rest_missing,
      ]);
    }
  });
});

describe("connector and results page say the same thing", () => {
  const origins = { site: "https://site.example", asset: "https://a.example" };
  it.each(Object.entries(REPRODUCTIONS))(
    "%s: the same watch-outs and the first two reasons",
    (_name, entry) => {
      const p = presentEntry(entry, undefined, origins);
      expect(p.watchOut).toEqual(sentences(caveatHtml(entry)));
      expect(p.why).toEqual(sentences(whyHtml(entry)).slice(0, 2));
    },
  );
});
