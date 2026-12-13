import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ResultsView } from "../../src/components/results/ResultsView";
import { AnalysisSlot } from "../../src/components/results/AnalysisSlot";
import {
  primeMouseLinks,
  resetMouseLinks,
} from "../../src/components/results/mouseLinksStore";
import { FIXTURES } from "../../src/components/results/fixtures";
import type { AnalysisState } from "../../src/components/results/analysisState";
import type { FitResponse } from "../../src/lib/contracts/fit";
import type { Locale } from "../../src/lib/contracts/locale";
import { zhTW as zhBands } from "../../src/lib/copy/fit-bands";
import { CAVEAT_CODES } from "../../src/lib/results/caveats";

const many = FIXTURES["many-results"];

function render(
  response: FitResponse,
  props: { rank?: number; language?: Locale; scanId?: string } = {},
) {
  return renderToStaticMarkup(
    createElement(ResultsView, {
      response,
      language: "zh-TW",
      ...props,
    }),
  );
}

/** Index of `needle` in `html`, failing loudly when it is missing. */
function at(html: string, needle: string): number {
  const i = html.indexOf(needle);
  expect(i, `${needle} is on the page`).toBeGreaterThanOrEqual(0);
  return i;
}

describe("the results page layout", () => {
  it("shows the sections in the approved order", () => {
    const html = render(many);
    const order = [
      "results-topBar",
      "results-hand-title",
      "results-hero-photo",
      "results-score-model",
      "results-why-list",
      "results-caveat-list",
      "results-details",
      "results-others-grid",
      "results-otherMice",
    ].map((needle) => at(html, needle));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("writes the hand type from the response, as a mouse type", () => {
    const html = render(many);
    expect(html).toContain("適合你的滑鼠型");
    expect(html).toContain("中型滑鼠・抓握・寬身");
    expect(html).toContain("第 1 名 · Logitech");
    expect(html).toContain("合手度分數 / 100");
  });

  it("has no hand-type block at all when the response sends none (fit-v0)", () => {
    const html = render(FIXTURES["high-confidence"]);
    expect(html).not.toContain("results-hand");
    expect(html).not.toContain("適合你的滑鼠型");
    // The model name is the page's one h1 then.
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    expect(html).toMatch(
      /<h1 class="results-score-model">G Pro X Superlight 2/,
    );
  });

  it("gives one reason line per rated sub-score, up to three: two for low-confidence.json, which rates only length and thumb", () => {
    const low = FIXTURES["low-confidence"];
    const rated = Object.values(low.results[0].subscores).filter(
      (sub) => sub.score !== null,
    );
    expect(rated).toHaveLength(2);
    const html = render(low);
    expect(html.match(/data-subscore="/g)).toHaveLength(2);
    // The thumb rest is a reason in the mouse's favour; the length (70,
    // length_long) is a small note under 小提醒 (caveats.ts, 2026-12-14).
    const why = html.slice(at(html, "results-why-list"));
    expect(why.indexOf('data-subscore="thumb"')).toBeGreaterThan(0);
    expect(html).toMatch(/<li data-subscore="length" data-level="mild">/);
  });

  it("draws the glow as an empty decorative element, not a pseudo element", () => {
    const html = render(many);
    expect(html).toContain('<div class="results-glow" aria-hidden="true">');
  });

  it("has exactly one h1 with a hand type too", () => {
    expect(render(many).match(/<h1[ >]/g)).toHaveLength(1);
  });

  it("shows a silhouette, with no text of its own, when there is no photo", () => {
    const html = render(many);
    expect(html).toContain('data-has-photo="false"');
    expect(html).toContain("results-photo-silhouette");
    // The only image is the brand mark in the top bar.
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html).toMatch(/<img[^>]*brandLockup-mark/);
    expect(html).not.toMatch(/official|官方產品照|產品照/);
  });

  it("shows the photo from imageUrl when there is one", () => {
    const withPhoto: FitResponse = {
      ...many,
      results: many.results.map((r) =>
        r.rank === 1
          ? { ...r, mouse: { ...r.mouse, imageUrl: "/images/mice/x.webp" } }
          : r,
      ),
    };
    const html = render(withPhoto);
    expect(html).toContain('src="/images/mice/x.webp"');
    expect(html).toContain('alt="Logitech G Pro X Superlight 2"');
  });

  it("puts the band row under the score as a row of its own, not inside the name column", () => {
    const html = render(many);
    expect(at(html, "results-score-total")).toBeLessThan(
      at(html, "results-bandRow"),
    );
    expect(at(html, "results-bandRow")).toBeLessThan(
      at(html, "results-why-list"),
    );
    // The name column closes before the row opens: the chip is no longer in it.
    const name = html.match(
      /<div class="results-score-name">(.*?)<\/div><p class="results-score-total/s,
    );
    expect(name?.[1]).not.toContain("results-band");
    expect(name?.[1]).not.toContain("results-official");
    // Variants and the one-left line stay in the name column.
    const withVariants: FitResponse = {
      ...many,
      results: many.results.map((r) =>
        r.rank === 1
          ? {
              ...r,
              variants: [{ slug: "v", model: "Variant Two", weightG: null }],
            }
          : r,
      ),
    };
    const v = render(withVariants);
    expect(at(v, "Variant Two")).toBeLessThan(at(v, "results-score-total"));
  });

  it("shows no photo in the other-mice rows, only the name and the score", () => {
    const photos: FitResponse = {
      ...many,
      results: many.results.map((r) => ({
        ...r,
        mouse: { ...r.mouse, imageUrl: `/images/mice/${r.mouse.slug}.webp` },
      })),
    };
    const html = render(photos, { scanId: many.scanId });
    const list = html.match(/<ol class="results-otherMice-list">.*?<\/ol>/s);
    expect(list?.[0]).toContain("results-otherMice-row");
    expect(list?.[0]).not.toContain("<img");
    expect(list?.[0]).not.toContain("results-photo");
  });

  it("loads the top photo at once and the small cards lazily", () => {
    const photos: FitResponse = {
      ...many,
      results: many.results.map((r) => ({
        ...r,
        mouse: { ...r.mouse, imageUrl: `/images/mice/${r.mouse.slug}.webp` },
      })),
    };
    const html = render(photos, { scanId: many.scanId });
    const imgs = [...html.matchAll(/<img [^>]*>/g)].map((m) => m[0]);
    const top = imgs.filter((tag) => tag.includes("results-photo-img"));
    expect(top.length).toBeGreaterThan(1);
    const [hero, ...rest] = top;
    expect(hero).toContain('loading="eager"');
    expect(hero).not.toContain('loading="lazy"');
    expect(hero).toContain('width="555"');
    expect(hero).toContain('height="480"');
    for (const tag of rest) {
      expect(tag).toContain('loading="lazy"');
      expect(tag).toContain('decoding="async"');
    }
  });

  it("closes both disclosures by default", () => {
    const html = render(many);
    const details = html.match(/<details[^>]*>/g) ?? [];
    expect(details).toHaveLength(2);
    for (const tag of details) expect(tag).not.toContain(" open");
  });

  it("shows the band badge from the shared band words, in the page language", () => {
    expect(render(many, { language: "zh-TW" })).toContain("非常適合你");
    expect(render(many, { language: "en" })).toContain("A very good fit");
  });

  it("gives the three reason lines from the sub-scores, never more, and the caveats apart", () => {
    const html = render(many);
    const whyList = html.slice(
      at(html, '<ul class="results-why-list"'),
      at(html, "results-caveat-heading"),
    );
    expect(whyList.match(/data-subscore="/g)).toHaveLength(3);
    // #1's length is 88 with length_long: a small note, not a "why".
    expect(html).toContain(
      '<h2 id="results-caveat-heading-mild" class="results-caveat-heading">小提醒</h2>',
    );
    expect(html).not.toContain("results-caveat-heading-strong");
    expect(html.match(/<li[^>]*data-level="mild"/g)).toHaveLength(1);
    expect(html).toContain(zhBands.impactMild.length_long);
  });

  it("never shows a caveat sentence under 為什麼是這支 (caveats.ts, 2026-12-14)", () => {
    for (const fixture of Object.values(FIXTURES)) {
      const html = render(fixture);
      const start = html.indexOf('<ul class="results-why-list"');
      if (start < 0) continue;
      const whyList = html.slice(start, html.indexOf("</ul>", start));
      for (const code of CAVEAT_CODES) {
        expect(whyList).not.toContain(zhBands.impact[code]);
        expect(whyList).not.toContain(zhBands.impactMild[code]);
      }
    }
  });

  it("lists the other four of the top five, linking to their pages", () => {
    const html = render(many, { scanId: many.scanId });
    const cards = [...html.matchAll(/<a [^>]*class="results-card"[^>]*>/g)];
    expect(cards).toHaveLength(4);
    expect(html).not.toContain(`href="/results/${many.scanId}"`);
    expect(html).toContain(`href="/results/${many.scanId}/m/logitech-g305"`);
    expect(html).toContain("點選任一款，會看到同樣版面的結果頁。");
  });

  it("makes the cards buttons when there is no scan (the demo)", () => {
    const html = render(many);
    expect(html.match(/<button[^>]*class="results-card"/g)).toHaveLength(4);
    expect(html).not.toContain('class="results-card" href');
  });

  it("counts the other mice: ranks six onward plus the excluded", () => {
    const html = render(many);
    expect(html).toContain("其他滑鼠（共 5 款）");
    expect(html).toContain("未列入比較");
    // Excluded come after the ranked rows.
    expect(at(html, "results-otherMice-row")).toBeLessThan(
      at(html, "results-excluded-list"),
    );
  });

  it("carries the share button beside the purchase links on a wide screen and under Other mice on a phone, not in the top bar (2026-10-26)", () => {
    const html = render(many);
    expect(html.match(/data-testid="share-card-button"/g)).toHaveLength(2);
    expect(html).not.toContain("shareCard-button-link");
    expect(html.match(/shareCard-button-primary/g)).toHaveLength(2);
    expect(html).not.toContain('data-share-position="top"');
    for (const position of ["hero", "bottom"])
      expect(html).toContain(`data-share-position="${position}"`);
    expect(at(html, 'data-share-position="hero"')).toBeLessThan(
      at(html, 'data-share-position="bottom"'),
    );
  });

  it("shares the top pick on a detail page too: the card is about the hand type, not this page's mouse", () => {
    // The button is given the whole response, so rank 1 is what it draws.
    const html = render(many, { rank: 3, scanId: many.scanId });
    expect(html.match(/data-testid="share-card-button"/g)).toHaveLength(2);
  });

  it("shows no share button when there are no results", () => {
    const html = render({ ...many, results: [] });
    expect(html).not.toContain("share-card-button");
  });

  it("carries no early-preview line of its own (nor does the site footer for now)", () => {
    expect(render(many, { language: "en" })).not.toMatch(/Early preview/i);
  });

  it("puts 重新掃描 last, after the share button under Other mice (2026-10-26)", () => {
    const html = render(many);
    expect(html.match(/href="\/scan\/easy"/g)).toHaveLength(1);
    expect(at(html, 'href="/scan/easy"')).toBeGreaterThan(
      at(html, 'data-share-position="bottom"'),
    );
    expect(html).toMatch(/results-rescan-link[^>]*>重新掃描</);
    expect(render(many, { language: "en" })).toMatch(
      /results-rescan-link[^>]*>Scan again</,
    );
  });

  it("puts the mark and the site name, a link home, then the menu in the top bar (2026-10-26)", () => {
    const html = render(many);
    const bar = html.slice(
      at(html, "results-topBar"),
      html.indexOf("</nav>", at(html, "results-topBar")),
    );
    expect(bar).toMatch(
      /<a[^>]*href="\/"[^>]*brandLockup|<a[^>]*brandLockup[^>]*href="\/"/,
    );
    expect(bar).toContain("brandLockup-mark");
    expect(bar).toContain(">Palmate<");
    expect(bar).toContain("navMenuTrigger");
    expect(bar).not.toContain("重新掃描");
  });

  it("puts no lang attribute on its elements: <html lang> carries the language", () => {
    for (const language of ["zh-TW", "en"] as const) {
      expect(render(many, { language })).not.toMatch(/ lang="/);
    }
  });
});

describe("excluded rows", () => {
  const withTotal = render(many, { language: "en" });

  /** The visible words of a row, in reading order. */
  const words = (row: string) =>
    row
      .replace(/<span aria-hidden="true">.*?<\/span>/g, " · ")
      .replace(/<[^>]+>/g, "")
      .replace(/&#x27;/g, "'")
      .replace(/ /g, "~");
  const rowsOf = (html: string) =>
    [
      ...html.matchAll(/<li><span class="results-excluded-name">.*?<\/li>/g),
    ].map((m) => m[0]);

  it("put the reason first, then the number labelled as the mirrored shape's score", () => {
    const rows = rowsOf(withTotal);
    expect(rows).toHaveLength(2);
    const wrongHand = rows.find((r) => r.includes("Basilisk"))!;
    // A right-hand scan: the mouse is made for the left hand, the number is
    // for the right-hand version of its shape.
    expect(words(wrongHand)).toBe(
      "Razer Basilisk V3 X (left-handed)Made for the left hand · as a right-hand shape:~58 / 100",
    );
    // Source order is reading order: reason, label, number.
    expect(at(wrongHand, "results-excluded-reason")).toBeLessThan(
      at(wrongHand, "results-excluded-mirror-label"),
    );
    expect(at(wrongHand, "results-excluded-mirror-label")).toBeLessThan(
      at(wrongHand, "results-excluded-score"),
    );
    // Tabular figures, and the label and number in one unbreakable unit.
    expect(wrongHand).toMatch(/results-excluded-score results-tabularNum/);
    expect(wrongHand).toMatch(
      /<span class="results-excluded-mirror">.*results-excluded-score.*<\/span><\/span>/,
    );
  });

  it("read the same in zh-TW", () => {
    const wrongHand = rowsOf(render(many, { language: "zh-TW" })).find((r) =>
      r.includes("Basilisk"),
    )!;
    expect(words(wrongHand)).toBe(
      "Razer Basilisk V3 X (left-handed)為左手設計 · 若是右手形狀：~58 / 100",
    );
  });

  it("mirror the hand words for a left-hand scan", () => {
    const left = { ...many, hand: "left" as const };
    const en = rowsOf(render(left, { language: "en" })).find((r) =>
      r.includes("Basilisk"),
    )!;
    expect(words(en)).toContain(
      "Made for the right hand · as a left-hand shape:~58 / 100",
    );
    const zh = rowsOf(render(left, { language: "zh-TW" })).find((r) =>
      r.includes("Basilisk"),
    )!;
    expect(words(zh)).toContain("為右手設計 · 若是左手形狀：~58 / 100");
  });

  it("show the reason only, with no number or dash, when there is no total", () => {
    const rows = [
      ...withTotal.matchAll(
        /<li><span class="results-excluded-name">.*?<\/li>/g,
      ),
    ].map((m) => m[0]);
    const vertical = rows.find((r) => r.includes("Lift Vertical"))!;
    expect(vertical).toContain(
      "Vertical mouse: our scoring doesn&#x27;t cover this shape yet",
    );
    expect(vertical).not.toContain("results-excluded-score");
    // The words only: no tags, and the apostrophe's entity has digits in it.
    const text = vertical.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'");
    expect(text).not.toMatch(/\d|—|–/);
    expect(text).not.toMatch(/shape:|形狀/);
  });

  it("have no link or button", () => {
    const from = withTotal.indexOf("results-excluded-list");
    const list = withTotal.slice(from, withTotal.indexOf("</ul>", from));
    expect(list).not.toMatch(/<a |<button/);
  });

  it("are counted in Other mice", () => {
    expect(withTotal).toContain("Other mice (5)");
  });

  it("is shown in the page language", () => {
    const zh = render(many, { language: "zh-TW" });
    expect(zh).toContain("為左手設計");
    expect(zh).toContain("垂直滑鼠：目前的評分方式不適用");
  });
});

describe("the retired pieces", () => {
  it("no longer show the mouse header or an early-preview notice", () => {
    const html = render(many);
    expect(html).not.toContain("results-mouseHeader");
    expect(html).not.toContain("results-previewNotice");
  });
});

describe("a detail page", () => {
  const detail = render(many, { rank: 3, scanId: many.scanId });

  it("has the same layout, about the chosen mouse", () => {
    expect(detail).toContain("第 3 名 · Logitech");
    expect(detail).toContain("results-hand-title");
    expect(detail).toContain(`<h2 class="results-score-model">G309`);
  });

  it("does not carry the written analysis", () => {
    const withAnalysis = renderToStaticMarkup(
      createElement(ResultsView, {
        response: many,
        language: "en",
        rank: 3,
        analysisState: {
          status: "ready",
          response: {
            output: {
              headline: "h",
              whyTopPick: "w",
              tradeoffs: [],
              whatToAvoid: [],
              caveats: [],
            },
            source: "model",
            cached: false,
          },
        },
      }),
    );
    expect(withAnalysis).not.toContain("results-analysis");
    const main = renderToStaticMarkup(
      createElement(ResultsView, {
        response: many,
        language: "en",
        analysisState: {
          status: "ready",
          response: {
            output: {
              headline: "h",
              whyTopPick: "w",
              tradeoffs: [],
              whatToAvoid: [],
              caveats: [],
            },
            source: "model",
            cached: false,
          },
        },
      }),
    );
    expect(main).toContain("results-analysis");
  });

  it("lists rank 1 first among the other picks, linking back to the main page", () => {
    const cards = [...detail.matchAll(/<a [^>]*class="results-card"[^>]*>/g)];
    expect(cards).toHaveLength(4);
    expect(cards[0][0]).toContain(`href="/results/${many.scanId}"`);
    expect(detail).not.toContain(`/m/${many.results[2].mouse.slug}"`);
  });
});

describe("a poor fit", () => {
  it("says so on the main page only", () => {
    const poor: FitResponse = {
      ...many,
      results: many.results.map((r) => ({ ...r, total: 40 })),
    };
    expect(render(poor, { language: "en" })).toContain(
      "None of these fits your hand well.",
    );
    expect(render(poor, { language: "en", rank: 2 })).not.toContain(
      "None of these fits your hand well.",
    );
  });
});

describe("cautions and links", () => {
  // The page reads the links of the mouse on screen from the per-mouse store
  // (`useMouseLinks`, filled from /api/mice/<slug>/links), not from the entry.
  const withLinks: FitResponse = many;
  const prime = (slug = "logitech-g-pro-x-superlight-2") =>
    primeMouseLinks(slug, {
      officialUrl: null,
      officialKind: null,
      purchaseLinks: [
        { label: "Shop A", url: "https://shop.example/superlight" },
      ],
    });
  afterEach(() => resetMouseLinks());

  it("puts the typed-length and left-hand notes before the purchase links", () => {
    prime();
    const html = renderToStaticMarkup(
      createElement(ResultsView, {
        response: { ...withLinks, hand: "left" },
        language: "en",
        enteredLengthMm: 186,
      }),
    );
    const purchase = at(html, "results-purchase");
    const notes = [...html.matchAll(/results-handNotice/g)].map(
      (m) => m.index!,
    );
    expect(notes).toHaveLength(2);
    for (const note of notes) expect(note).toBeLessThan(purchase);
  });

  it("shows no purchase box at all without links", () => {
    expect(render(many)).not.toContain("results-purchase");
  });

  it("puts the purchase links after the reasons and before the collapsed details", () => {
    prime();
    const html = render(withLinks);
    expect(at(html, "results-why-list")).toBeLessThan(
      at(html, "results-purchase"),
    );
    expect(at(html, "results-purchase")).toBeLessThan(
      at(html, "results-details"),
    );
    expect(html).toContain("https://shop.example/superlight");
    // The heading is one word, and there is no visible note line.
    expect(render(withLinks, { language: "zh-TW" })).toContain(">購買</h2>");
    expect(render(withLinks, { language: "en" })).toContain(">Buy</h2>");
    expect(html).not.toContain("results-purchase-note");
  });

  it("shows the links of the mouse on screen: a detail page reads its own entry, not rank 1's", () => {
    prime();
    expect(render(withLinks, { rank: 2 })).not.toContain("results-purchase");
  });
});

describe("the written analysis heading", () => {
  const ready: AnalysisState = {
    status: "ready",
    response: {
      output: {
        headline: "h",
        whyTopPick: "w",
        tradeoffs: ["t"],
        whatToAvoid: ["a"],
        caveats: [],
      },
      source: "model",
      cached: false,
    },
  };

  it("is an h3 under the page's h2 sections, with h4s below it, behind the closed line", () => {
    const html = renderToStaticMarkup(
      createElement(ResultsView, {
        response: many,
        language: "en",
        analysisState: ready,
      }),
    );
    // Closed on the page (Kirby 2026-10-28): the line, not the text.
    expect(html).toContain("results-analysisLine");
    expect(html).not.toMatch(/Why this one/);
    // What 「看分析」 opens: the slot at level 3.
    const opened = renderToStaticMarkup(
      createElement(AnalysisSlot, {
        state: ready,
        headingLevel: 3,
        language: "en",
      }),
    );
    expect(opened).toMatch(/<h3 class="results-analysis-heading">Why this one/);
    expect(opened).toContain("<h4>Tradeoffs</h4>");
  });
});

describe("the same-shell variants line (SHELL-1)", () => {
  const withVariants = (rank: number): FitResponse => ({
    ...many,
    results: many.results.map((e) =>
      e.rank === rank
        ? {
            ...e,
            variants: [
              { slug: "v-1", model: "Variant One", weightG: 70 },
              { slug: "v-2", model: "Variant Two", weightG: null },
            ],
          }
        : e,
    ),
  });

  it("is absent when no entry has variants", () => {
    expect(render(many)).not.toContain("results-variants");
    expect(render(many, { language: "en" })).not.toContain("results-variants");
  });

  it("shows on the top pick, in zh-TW and English, as text with no link", () => {
    const zh = render(withVariants(1));
    expect(zh).toContain("同款殼：Variant One、Variant Two");
    const en = render(withVariants(1), { language: "en" });
    expect(en).toContain("Same shell: Variant One, Variant Two");
    expect(en).not.toContain("v-1");
  });

  it("shows on an Other picks card, and not on the other cards", () => {
    const html = render(withVariants(3), { scanId: "s" });
    expect(html.match(/results-variants/g)).toHaveLength(1);
    const cards = html.slice(html.indexOf("results-others-grid"));
    expect(cards).toContain("同款殼：Variant One、Variant Two");
  });

  it("shows on the detail page of a shown entry", () => {
    const html = render(withVariants(2), { rank: 2, scanId: "s" });
    expect(html).toContain("同款殼：Variant One、Variant Two");
    expect(html.indexOf("results-variants")).toBeLessThan(
      html.indexOf("results-others-grid"),
    );
  });

  it("carries no score or rank for a variant", () => {
    const html = render(withVariants(1));
    const line = html.slice(html.indexOf("results-variants"));
    const text = line.slice(0, line.indexOf("</span>"));
    expect(text).not.toMatch(/\d/);
  });
});

// Click the big photo to enlarge it (candidate, 2026-10-11). The static markup
// is what the page renders before any script: the closed button and its corner
// icon. The dialog itself is mounted only on click; jsdom has no showModal
// layout, so the open dialog is covered by tests/e2e/photo-zoom.spec.ts (not
// run here: Playwright is off limits on this machine) and by the pure zoom
// maths in tests/unit/photo-zoom.test.ts.
describe("the enlarge-photo button", () => {
  const withPhotos: FitResponse = {
    ...many,
    results: many.results.map((r) => ({
      ...r,
      mouse: { ...r.mouse, imageUrl: `/images/mice/${r.mouse.slug}.webp` },
    })),
  };
  const buttons = (html: string) =>
    [...html.matchAll(/<button[^>]*results-photoZoom-btn[^>]*>/g)].map(
      (m) => m[0],
    );

  it("makes the big photo a button with a name, a dialog hint and the corner icon", () => {
    const html = render(withPhotos, { scanId: many.scanId });
    const found = buttons(html);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('type="button"');
    expect(found[0]).toContain('aria-haspopup="dialog"');
    const top = withPhotos.results[0].mouse;
    expect(found[0]).toContain(
      `aria-label="放大照片：${top.brand} ${top.model}"`,
    );
    // Inside the hero photo panel, after its image.
    const panel = html.slice(html.indexOf("results-hero-photo"));
    expect(panel.indexOf("<img")).toBeLessThan(
      panel.indexOf("results-photoZoom-btn"),
    );
    expect(html).toContain('class="results-photoZoom-icon"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("says it in English on an English page", () => {
    const html = render(withPhotos, { language: "en", scanId: many.scanId });
    const top = withPhotos.results[0].mouse;
    expect(html).toContain(
      `aria-label="Enlarge photo: ${top.brand} ${top.model}"`,
    );
  });

  it("is on the detail page's big photo too", () => {
    const html = render(withPhotos, { rank: 2, scanId: many.scanId });
    expect(buttons(html)).toHaveLength(1);
    const second = withPhotos.results[1].mouse;
    expect(html).toContain(`放大照片：${second.brand} ${second.model}`);
  });

  it("is not on a silhouette (no photo): no button, no icon", () => {
    const html = render(many);
    expect(html).toContain('data-has-photo="false"');
    expect(html).not.toContain("results-photoZoom");
    // The share entries open a dialog too (V3.2 F21), and the menu button
    // in the top bar; no other control does.
    const withoutShare = html.replace(
      /<button[^>]*(data-testid="share-card-button"|navMenuTrigger)[^>]*>/g,
      "",
    );
    expect(withoutShare).not.toContain("aria-haspopup");
  });

  it("is not on the small cards or in the other-mice list", () => {
    const html = render(withPhotos, { scanId: many.scanId });
    const cards =
      html.match(/<ul class="results-others-grid">.*?<\/ul>/s)?.[0] ?? "";
    expect(cards).toContain("results-photo-img");
    expect(cards).not.toContain("results-photoZoom");
    expect(cards).not.toContain("<button");
    const list = html.match(/<ol class="results-otherMice-list">.*?<\/ol>/s);
    expect(list?.[0]).not.toContain("results-photoZoom");
  });

  it("mounts no dialog until it is clicked", () => {
    const html = render(withPhotos, { scanId: many.scanId });
    expect(html).not.toContain("<dialog");
    expect(html).not.toContain("results-photoDialog");
  });
});
