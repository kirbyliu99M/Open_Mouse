/**
 * The MCP Apps card (src/server/passport-mcp/card/card-html.ts; spec 5.4,
 * red-team 10–13; candidate). The shipped script is run in a `node:vm`
 * context against a tiny fake DOM and a fake host, so the handshake order,
 * rendering and links are tested as they actually run.
 */
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  CARD_PROTOCOL_VERSION,
  PASSPORT_CARD_URI,
  buildCardHtml,
} from "../../src/server/passport-mcp/card/card-html";
import {
  HAND_TYPE_KICKER,
  HAND_TYPE_NOTE,
  SCAN_MEASUREMENTS_NOTE,
  buildCheckFit,
  buildRecommendation,
} from "../../src/server/passport-mcp/present";
import { zhTW as BANDS } from "../../src/lib/copy/fit-bands";
import {
  callTool,
  type PassportDeps,
} from "../../src/server/passport-mcp/protocol";
import { makeEntry, makeFit } from "./analysis-fixtures";
import { FANTECH_ARIA_E_165_76_V1 } from "./fixtures/caveat-entries";
import type { FitEntry } from "../../src/lib/contracts/fit";

const ISSUER = "https://issuer.example";

// ---- a fake DOM just big enough for the card -----------------------------

type Listener = (e: unknown) => void;

class FakeEl {
  children: FakeEl[] = [];
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  className = "";
  hidden = false;
  private text = "";
  private listeners: Record<string, Listener[]> = {};
  constructor(readonly tagName: string) {}
  appendChild(c: FakeEl) {
    this.children.push(c);
    return c;
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.children = [];
    this.text = v;
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = String(v);
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  removeAttribute(k: string) {
    delete this.attrs[k];
  }
  addEventListener(type: string, fn: Listener) {
    (this.listeners[type] ??= []).push(fn);
  }
  dispatch(type: string) {
    for (const fn of this.listeners[type] ?? []) fn({ type });
  }
  getBoundingClientRect() {
    return { width: 420, height: 100 + 20 * this.all().length };
  }
  all(): FakeEl[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  find(pred: (e: FakeEl) => boolean): FakeEl[] {
    return this.all().filter(pred);
  }
}

interface Msg {
  jsonrpc: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number };
}

function scriptOf(html: string): string {
  const m = /<script>([\s\S]*)<\/script>/.exec(html);
  if (!m) throw new Error("no script");
  return m[1]!;
}

function mountCard(origin = ISSUER) {
  const posted: Msg[] = [];
  const parent = {
    postMessage: (m: Msg, target: string) => {
      expect(target).toBe("*");
      posted.push(JSON.parse(JSON.stringify(m)) as Msg);
    },
  };
  const html = new FakeEl("html");
  const body = new FakeEl("body");
  html.appendChild(body);
  const app = new FakeEl("main");
  const kind = new FakeEl("span");
  const byId: Record<string, FakeEl> = { app, kind };
  const messageListeners: Listener[] = [];
  const window = {
    parent,
    addEventListener: (type: string, fn: Listener) => {
      if (type === "message") messageListeners.push(fn);
    },
    matchMedia: () => ({ matches: false }),
  };
  const document = {
    createElement: (t: string) => new FakeEl(t),
    getElementById: (id: string) => byId[id] ?? null,
    documentElement: html,
    body,
  };
  runInNewContext(scriptOf(buildCardHtml(origin)), { window, document });
  const deliver = (data: unknown, source: unknown = parent) => {
    for (const fn of messageListeners) fn({ source, data });
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  /** Answers the card's ui/initialize request. */
  const initialize = async (result: Record<string, unknown> = {}) => {
    const init = posted.find((m) => m.method === "ui/initialize")!;
    deliver({ jsonrpc: "2.0", id: init.id, result });
    await tick();
  };
  const toolResult = async (params: unknown) => {
    deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params,
    });
    await tick();
  };
  return { posted, app, kind, html, deliver, tick, initialize, toolResult };
}

function entry(
  slug: string,
  brand: string,
  model: string,
  total: number,
  rank: number,
): FitEntry {
  const base = makeEntry();
  return { ...base, rank, total, mouse: { ...base.mouse, slug, brand, model } };
}

const fit = makeFit({
  handType: { size: "medium", grip: "claw", width: "wide" },
  results: [
    entry("razer-deathadder-v3-pro", "Razer", "DeathAdder V3 Pro", 90, 1),
    entry(
      "logitech-g-pro-x-superlight-2",
      "Logitech",
      "G Pro X Superlight 2",
      80,
      2,
    ),
    entry("zowie-ec2-cw", "Zowie", "EC2-CW", 72, 3),
    entry("logitech-g703", "Logitech", "G703 Lightspeed", 55, 4),
  ],
});

function asToolResult(structuredContent: Record<string, unknown>) {
  return {
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    structuredContent,
    isError: false,
  };
}

const imgs = (root: FakeEl) => root.find((e) => e.tagName === "img");
const buttons = (root: FakeEl) => root.find((e) => e.tagName === "button");

// ---- static checks ---------------------------------------------------------

describe("card HTML", () => {
  const html = buildCardHtml(ISSUER);

  it("is one small classic page with the handshake and no secrets", () => {
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(new TextEncoder().encode(html).length).toBeLessThanOrEqual(
      12 * 1024,
    );
    expect(html).not.toContain('type="module"');
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).toContain('"ui/initialize"');
    expect(html).toContain('"ui/notifications/"');
    expect(html).toContain('note("initialized")');
    expect(html).toContain(CARD_PROTOCOL_VERSION);
    for (const secret of ["Bearer", "pat1", "prt1", "pco1"]) {
      expect(html).not.toContain(secret);
    }
    expect(html).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
  });

  it("never writes HTML from data (red-team 13)", () => {
    for (const sink of [
      "innerHTML",
      "outerHTML",
      "insertAdjacentHTML",
      "document.write",
      "eval(",
      "new Function",
    ]) {
      expect(html).not.toContain(sink);
    }
  });

  it("embeds only a bare origin; anything else throws", () => {
    expect(html).toContain(`var O="${ISSUER}"`);
    for (const bad of [
      "https://x.example/",
      "https://x.example/path",
      'https://x.example"</script>',
      "javascript:alert(1)",
      "",
    ]) {
      expect(() => buildCardHtml(bad)).toThrow();
    }
    expect(PASSPORT_CARD_URI).toMatch(/^ui:\/\/passport\/card-v\d+\.html$/);
  });

  it("is version 7 (scan-numbers note, 2026-12-15)", () => {
    expect(PASSPORT_CARD_URI).toBe("ui://passport/card-v7.html");
  });

  it("tags watch-outs with the site's own caveat labels", () => {
    expect(html).toContain(`wo:"${BANDS.caveatLabel.strong}"`);
    expect(html).toContain(`mi:"${BANDS.caveatLabel.mild}"`);
    expect(BANDS.caveatLabel).toEqual({ strong: "要注意", mild: "小提醒" });
  });
});

// ---- behaviour ---------------------------------------------------------------

describe("card handshake", () => {
  it("asks ui/initialize first and sends no size before its result (red-team 11)", async () => {
    const c = mountCard();
    await c.tick();
    expect(c.posted).toHaveLength(1);
    expect(c.posted[0]).toMatchObject({
      jsonrpc: "2.0",
      method: "ui/initialize",
      params: {
        protocolVersion: "2026-01-26",
        appInfo: { name: "palmate-passport-card", version: "2.0.0" },
        appCapabilities: { availableDisplayModes: ["inline"] },
      },
    });
    expect(typeof c.posted[0]!.id).toBe("number");
    // A tool result before initialize renders, but still reports no size.
    await c.toolResult(
      asToolResult(buildRecommendation(fit, {}, ISSUER, ISSUER)),
    );
    expect(c.posted.some((m) => m.method?.includes("size-changed"))).toBe(
      false,
    );

    await c.initialize({
      hostContext: { theme: "dark" },
      hostCapabilities: {},
    });
    const methods = c.posted.map((m) => m.method);
    expect(methods.slice(0, 3)).toEqual([
      "ui/initialize",
      "ui/notifications/initialized",
      "ui/notifications/size-changed",
    ]);
    const size = c.posted[2]!.params as { width: number; height: number };
    expect(size.height).toBeGreaterThan(0);
    expect(c.posted[1]!.params).toBeUndefined();
    expect(c.html.getAttribute("data-theme")).toBe("dark");
  });

  it("ignores messages that are not from the host window", async () => {
    const c = mountCard();
    c.deliver(
      {
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: asToolResult({ url: "https://evil.example", steps: ["x"] }),
      },
      { postMessage() {} },
    );
    await c.tick();
    expect(c.app.textContent).toBe("");
  });

  it("answers ping and resource-teardown with {}, anything else -32601", async () => {
    const c = mountCard();
    await c.initialize();
    c.deliver({ jsonrpc: "2.0", id: 50, method: "ping" });
    c.deliver({
      jsonrpc: "2.0",
      id: 51,
      method: "ui/resource-teardown",
      params: {},
    });
    c.deliver({ jsonrpc: "2.0", id: 52, method: "tools/call", params: {} });
    expect(c.posted.find((m) => m.id === 50)).toEqual({
      jsonrpc: "2.0",
      id: 50,
      result: {},
    });
    expect(c.posted.find((m) => m.id === 51)).toMatchObject({ result: {} });
    expect(c.posted.find((m) => m.id === 52)).toMatchObject({
      error: { code: -32601 },
    });
  });

  it("caps its height at the host's containerDimensions.maxHeight: the body scrolls, the size never exceeds it", async () => {
    const c = mountCard();
    await c.initialize({
      hostContext: { containerDimensions: { maxHeight: 520 } },
    });
    c.html.children[0]!.appendChild(c.app); // so the fake measures the content
    await c.toolResult(
      asToolResult(buildRecommendation(fit, { limit: 5 }, ISSUER, ISSUER)),
    );
    const body = c.html.children[0]!;
    expect(body.style.maxHeight).toBe("520px");
    expect(body.style.overflowY).toBe("auto");
    expect(c.html.getAttribute("data-c")).toBeNull();
    const sizes = c.posted
      .filter((m) => m.method === "ui/notifications/size-changed")
      .map((m) => (m.params as { height: number }).height);
    expect(sizes.length).toBeGreaterThan(0);
    for (const h of sizes) expect(h).toBeLessThanOrEqual(520);
    expect(Math.max(...sizes)).toBe(520); // the fake DOM is taller than that
  });

  it("a small container drops the photo (data-c), a host-context change lifts it, a fixed height counts too", async () => {
    const c = mountCard();
    await c.initialize({
      hostContext: { containerDimensions: { height: 400 } },
    });
    expect(c.html.getAttribute("data-c")).toBe("1");
    expect(c.html.children[0]!.style.maxHeight).toBe("400px");
    c.deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { containerDimensions: { maxHeight: 900 } },
    });
    expect(c.html.getAttribute("data-c")).toBeNull();
    expect(c.html.children[0]!.style.maxHeight).toBe("900px");
    c.deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { containerDimensions: {} },
    });
    expect(c.html.children[0]!.style.maxHeight).toBe("");
    expect(c.html.children[0]!.style.overflowY).toBe("");
  });

  it("applies host-context-changed theme", async () => {
    const c = mountCard();
    await c.initialize({ hostContext: { theme: "dark" } });
    c.deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { theme: "light" },
    });
    expect(c.html.getAttribute("data-theme")).toBe("light");
  });
});

describe("card rendering", () => {
  it("renders recommend from structuredContent: names as text, photos from ISSUER/images only", async () => {
    const c = mountCard();
    await c.initialize();
    const sc = buildRecommendation(fit, { limit: 5 }, ISSUER, ISSUER);
    // Hostile values must stay inert text and never become an image source.
    const hostile = {
      ...sc,
      items: [
        { ...sc.items[0]!, name: '<img src=x onerror="alert(1)">' },
        { ...sc.items[1]!, image: "https://evil.example/images/mice/x.webp" },
        { ...sc.items[2]!, image: `${ISSUER}/images/../api/mcp` },
        sc.items[3]!,
      ],
    };
    await c.toolResult(asToolResult(hostile));
    expect(c.kind.textContent).toBe("滑鼠建議");
    const text = c.app.textContent;
    expect(text).toContain('<img src=x onerror="alert(1)">');
    expect(text).toContain("Logitech G Pro X Superlight 2");
    expect(text).toContain("長度"); // a reason key
    expect(text).toContain(sc.items[0]!.why[0]!);
    const sources = imgs(c.app).map((i) => i.getAttribute("src"));
    expect(sources).toEqual([
      `${ISSUER}/images/mice/razer-deathadder-v3-pro.webp`,
    ]);
    for (const s of sources)
      expect(s!.startsWith(`${ISSUER}/images/`)).toBe(true);
    // Band pill coloured by key, not by label.
    expect(
      c.app.find((e) => e.className === "pill very_good").length,
    ).toBeGreaterThan(0);
    // Compact inline layout: one full card (photo, band, at most two
    // reasons), the other three as one-line rows; nothing folded away.
    expect(c.app.find((e) => e.tagName === "details")).toHaveLength(0);
    expect(c.app.find((e) => e.className === "m")).toHaveLength(1);
    const lines = c.app.find((e) => e.className === "m c");
    expect(lines).toHaveLength(3);
    for (const l of lines) {
      expect(imgs(l)).toHaveLength(0);
      expect(l.find((e) => e.tagName === "li")).toHaveLength(0);
    }
    expect(c.app.find((e) => e.tagName === "li").length).toBeLessThanOrEqual(2);
    expect(c.app.find((e) => e.tagName === "h2")).toHaveLength(0);
  });

  it("a compact row's name opens its page through ui/open-link", async () => {
    const c = mountCard();
    await c.initialize({ hostCapabilities: { openLinks: {} } });
    const sc = buildRecommendation(fit, {}, ISSUER, ISSUER);
    await c.toolResult(asToolResult(sc));
    const row = c.app.find((e) => e.className === "m c")[0]!;
    const button = buttons(row)[0]!;
    expect(button.textContent).toBe(sc.items[1]!.name);
    button.dispatch("click");
    const req = c.posted.find((m) => m.method === "ui/open-link")!;
    expect(req.params).toEqual({ url: sc.items[1]!.page });
  });

  it("check_fit shows the one mouse in full: photo, meaning, at most two reasons", async () => {
    const c = mountCard();
    await c.initialize();
    const sc = buildCheckFit(fit, "DeathAdder V3 Pro", ISSUER, ISSUER);
    await c.toolResult(asToolResult(sc));
    expect(c.kind.textContent).toBe("合手檢查");
    expect(imgs(c.app)).toHaveLength(1);
    expect(c.app.find((e) => e.tagName === "li").length).toBeLessThanOrEqual(2);
    expect(buttons(c.app).map((b) => b.textContent)).toEqual([
      "看這支的詳細頁",
    ]);
  });

  it("a photo on another origin is dropped even when the card serves SITE_URL", async () => {
    const c = mountCard("https://palmate.example");
    await c.initialize();
    await c.toolResult(
      asToolResult(buildRecommendation(fit, {}, ISSUER, ISSUER)),
    );
    expect(imgs(c.app)).toHaveLength(0);
  });

  it("render is idempotent: a second result replaces the first", async () => {
    const c = mountCard();
    await c.initialize();
    const d: PassportDeps = {
      loadHand: async () => null,
      siteOrigin: ISSUER,
      assetOrigin: ISSUER,
    };
    await c.toolResult(
      asToolResult(buildRecommendation(fit, {}, ISSUER, ISSUER)),
    );
    const scan = await callTool("start_scan", {}, d);
    await c.toolResult(scan);
    expect(c.kind.textContent).toBe("手型掃描");
    // Pencil AU-5: sign in with the same Google account first, above the steps.
    const signIn = c.app.find((e) => e.className === "si")[0]!;
    expect(signIn.textContent).toContain("同一個 Google 帳號登入");
    expect(c.app.all().indexOf(signIn)).toBeLessThan(
      c.app.all().indexOf(c.app.find((e) => e.tagName === "ol")[0]!),
    );
    expect(c.app.textContent).not.toContain("Razer");
    expect(c.app.find((e) => e.tagName === "h2")).toHaveLength(1);
    expect(c.app.find((e) => e.tagName === "li")).toHaveLength(3);
  });

  it("no structured content, or an error, falls back to the text", async () => {
    const c = mountCard();
    await c.initialize();
    await c.toolResult({ content: [{ type: "text", text: "純文字退路" }] });
    expect(c.app.textContent).toBe("純文字退路");
    await c.toolResult({
      content: [{ type: "text", text: "暫時讀不到手型資料，請稍後再試。" }],
      structuredContent: { error: "暫時讀不到手型資料，請稍後再試。" },
      isError: true,
    });
    expect(c.app.textContent).toBe("暫時讀不到手型資料，請稍後再試。");
  });

  it("renders the hand profile and the no-profile scan prompt", async () => {
    const c = mountCard();
    await c.initialize();
    await c.toolResult(
      asToolResult({
        hasProfile: true,
        scannedOn: "2026-12-01",
        daysSinceScan: 12,
        suggestRescan: false,
        hand: "右手",
        handType: "中型滑鼠・抓握・寬身",
        handTypeKicker: HAND_TYPE_KICKER,
        handTypeNote: HAND_TYPE_NOTE,
        grip: { used: "抓握", source: "依手的比例推估" },
        measurementsMm: { handLength: 190, palmWidth: 89 },
        typedByHand: false,
        note: "估算",
        scanUrl: `${ISSUER}/scan/easy`,
      }),
    );
    expect(c.kind.textContent).toBe("手型護照");
    expect(c.app.textContent).toContain("190 mm");
    expect(c.app.textContent).toContain("中型滑鼠・抓握・寬身");
    expect(buttons(c.app).map((b) => b.textContent)).toEqual(["重新掃描"]);
    // The kicker above the title, the note below it (2026-12-14, candidate).
    const all = c.app.all();
    const h2 = c.app.find((e) => e.tagName === "h2")[0]!;
    const kicker = c.app.find(
      (e) => e.tagName === "p" && e.textContent === HAND_TYPE_KICKER,
    )[0]!;
    const note = c.app.find(
      (e) => e.className === "sm" && e.textContent === HAND_TYPE_NOTE,
    )[0]!;
    // Both must exist: `find(...)[0]` is undefined when missing, and
    // indexOf(undefined) = -1 would pass the "above" check on its own.
    expect(all.indexOf(kicker)).toBeGreaterThanOrEqual(0);
    expect(all.indexOf(note)).toBeGreaterThanOrEqual(0);
    expect(all.indexOf(kicker)).toBeLessThan(all.indexOf(h2));
    expect(all.indexOf(note)).toBeGreaterThan(all.indexOf(h2));

    await c.toolResult(
      asToolResult({
        hasProfile: false,
        message: "還沒有手型掃描紀錄。",
        scan: { url: `${ISSUER}/scan/easy`, steps: ["一", "二"], note: "n" },
      }),
    );
    expect(c.app.textContent).toContain("還沒有手型掃描紀錄。");
    expect(buttons(c.app).map((b) => [b.textContent, b.className])).toEqual([
      ["開始掃描", "btn"],
    ]);
  });

  it("tool-cancelled shows a neutral state", async () => {
    const c = mountCard();
    await c.initialize();
    c.deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-cancelled",
      params: {},
    });
    expect(c.app.textContent).toBe("這次沒有完成。");
  });
});

describe("card rows: the caveat rule (2026-12-14, candidate)", () => {
  const WHY = ["握寬剛好。", "前端有支撐。"];
  const WHY_KEYS = ["握寬", "前端外擴"];
  function checkSc(
    bandKey: string,
    watchOut: string[],
    watchOutLevels: string[],
    why = WHY,
  ) {
    return {
      found: true,
      status: "ranked",
      name: "Example Mouse",
      band: "標籤",
      bandKey,
      meaning: "意思",
      why,
      whyKeys: WHY_KEYS.slice(0, why.length),
      watchOut,
      watchOutKeys: ["長度", "高度與駝峰", "拇指支撐"].slice(
        0,
        watchOut.length,
      ),
      watchOutLevels,
      alternatives: [],
      scoresHiddenNote: null,
      page: `${ISSUER}/mice/example`,
      image: null,
      note: "n",
    };
  }
  async function rowsOf(sc: Record<string, unknown>) {
    const c = mountCard();
    await c.initialize();
    await c.toolResult(asToolResult(sc));
    return c.app
      .find((e) => e.tagName === "li")
      .map((li) => ({
        key: li.children[0]!.textContent,
        tag: li.find((e) => e.tagName === "b")[0] ?? null,
        text: li.children[li.children.length - 1]!.textContent,
      }));
  }

  it("fair with one small note: one why row, then the note tagged 小提醒", async () => {
    const rows = await rowsOf(checkSc("fair", ["略長。"], ["mild"]));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.tag).toBeNull();
    expect(rows[0]!.text).toBe(WHY[0]);
    expect(rows[1]!.tag!.className).toBe("tg mi");
    expect(rows[1]!.tag!.textContent).toBe("小提醒");
    expect(rows[1]!.text).toBe("略長。");
  });

  it.each(["fair", "poor"])(
    "%s with two or more caveats: both rows are watch-outs, tagged 要注意",
    async (band) => {
      const rows = await rowsOf(
        checkSc(
          band,
          ["太長。", "太高。", "沒托板。"],
          ["strong", "strong", "mild"],
        ),
      );
      expect(rows.map((r) => r.key)).toEqual(["長度", "高度與駝峰"]);
      for (const r of rows) {
        expect(r.tag!.className).toBe("tg");
        expect(r.tag!.textContent).toBe("要注意");
      }
    },
  );

  it("very_good with only small notes keeps two why rows and no tag", async () => {
    const rows = await rowsOf(
      checkSc("very_good", ["略長。", "略有出入。"], ["mild", "mild"]),
    );
    expect(rows.map((r) => r.text)).toEqual(WHY);
    expect(rows.every((r) => r.tag === null)).toBe(true);
  });

  it("very_good whose first caveat is strong: one why row and one 要注意 row", async () => {
    const rows = await rowsOf(
      checkSc("very_good", ["太高。", "略長。"], ["strong", "mild"]),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]!.tag).toBeNull();
    expect(rows[1]!.tag!.textContent).toBe("要注意");
    expect(rows[1]!.text).toBe("太高。");
  });

  it("good with a caveat: one why row and one watch-out row", async () => {
    const rows = await rowsOf(checkSc("good", ["太高。"], ["strong"]));
    expect(rows.map((r) => r.text)).toEqual([WHY[0], "太高。"]);
  });

  it("a watch-out fills a row when there are fewer than two why", async () => {
    const rows = await rowsOf(
      checkSc("very_good", ["略長。"], ["mild"], [WHY[0]!]),
    );
    expect(rows.map((r) => r.text)).toEqual([WHY[0], "略長。"]);
    expect(rows[1]!.tag!.textContent).toBe("小提醒");
  });

  it("never draws more than two rows, whatever the lists hold", async () => {
    for (const band of ["very_good", "good", "fair", "poor", null]) {
      for (const n of [0, 1, 2, 3]) {
        const levels = ["strong", "mild", "strong"].slice(0, n);
        const rows = await rowsOf(
          checkSc(
            band as string,
            ["一句。", "二句。", "三句。"].slice(0, n),
            levels,
          ),
        );
        expect(rows.length, `${band} ${n}`).toBeLessThanOrEqual(2);
      }
    }
  });

  it("the G703 report: a fair check_fit now shows its mismatches, not two positive rows", async () => {
    const base = makeEntry();
    const g703: FitEntry = {
      ...base,
      rank: 1,
      total: 55,
      mouse: {
        ...base.mouse,
        slug: "logitech-g703",
        brand: "Logitech",
        model: "G703 Lightspeed",
      },
      subscores: {
        length: {
          score: 9,
          weight: 0.3,
          reason: { code: "length_long", params: {} },
        },
        gripWidth: {
          score: 93,
          weight: 0.25,
          reason: { code: "width_ideal", params: {} },
        },
        heightHump: {
          score: 43,
          weight: 0.2,
          reason: { code: "height_high", params: {} },
        },
        frontFlare: {
          score: 95,
          weight: 0.1,
          reason: { code: "flare_supports_fingers", params: {} },
        },
        thumb: {
          score: 85,
          weight: 0.1,
          reason: { code: "thumb_neutral", params: {} },
        },
        weight: {
          score: null,
          weight: 0.05,
          reason: { code: "no_preference", params: {} },
        },
      },
    };
    const sc = buildCheckFit(
      makeFit({ results: [g703] }),
      "G703",
      ISSUER,
      ISSUER,
    );
    const rows = await rowsOf(sc as unknown as Record<string, unknown>);
    expect(rows.map((r) => r.key)).toEqual(["長度", "高度與駝峰"]);
    expect(rows.map((r) => r.tag!.textContent)).toEqual(["要注意", "要注意"]);
  });

  it("a good pick with no ideal dimension: the near reason, then 要注意 (candidate, 未拍板 2026-12-14)", async () => {
    const base = makeEntry();
    const fantech: FitEntry = {
      ...base,
      rank: 1,
      total: FANTECH_ARIA_E_165_76_V1.total,
      mouse: {
        ...base.mouse,
        slug: "fantech-aria-e",
        brand: "Fantech",
        model: "Aria E",
      },
      subscores: FANTECH_ARIA_E_165_76_V1.subscores,
    };
    const sc = buildCheckFit(
      makeFit({ results: [fantech] }),
      "Aria E",
      ISSUER,
      ISSUER,
    );
    const rows = await rowsOf(sc as unknown as Record<string, unknown>);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.key).toBe("握寬");
    expect(rows[0]!.text).toBe("握寬和你的手大致相符。");
    expect(rows[0]!.tag).toBeNull();
    expect(rows[1]!.key).toBe("高度與駝峰");
    expect(rows[1]!.tag!.textContent).toBe("要注意");
  });
});

describe("card hand-type subline (Kirby item 4, 2026-12-14)", () => {
  it("recommend: 「適合你的滑鼠型：…」 once, the grip not repeated, then the note", async () => {
    const c = mountCard();
    await c.initialize();
    const sc = buildRecommendation(fit, {}, ISSUER, ISSUER);
    await c.toolResult(asToolResult(sc));
    const [sub, note] = c.app.children;
    expect(sub!.tagName).toBe("p");
    expect(sub!.textContent).toBe("適合你的滑鼠型：中型滑鼠・抓握・寬身");
    expect(sub!.textContent.split("抓握")).toHaveLength(2);
    expect(note!.className).toBe("sm");
    expect(note!.textContent).toBe(HAND_TYPE_NOTE);
  });

  it("recommend with no hand type shows the grip, and no note", async () => {
    const c = mountCard();
    await c.initialize();
    const sc = buildRecommendation(
      { ...fit, handType: undefined },
      {},
      ISSUER,
      ISSUER,
    );
    expect(sc.handType).toBeNull();
    await c.toolResult(asToolResult(sc));
    const [sub] = c.app.children;
    expect(sub!.textContent).toBe("抓握");
    expect(c.app.textContent).not.toContain(HAND_TYPE_NOTE);
  });
});

// Option A (Kirby 2026-12-15; candidate, 未拍板): the profile's scan
// numbers carry a note; typed sizes carry none.
describe("card scan-numbers note (2026-12-15)", () => {
  const profile = (typedByHand: boolean) => ({
    hasProfile: true,
    scannedOn: "2026-12-01",
    daysSinceScan: 12,
    suggestRescan: false,
    hand: "右手",
    handType: "中型滑鼠・抓握・寬身",
    handTypeKicker: HAND_TYPE_KICKER,
    handTypeNote: HAND_TYPE_NOTE,
    grip: { used: "抓握", source: "依手的比例推估" },
    measurementsMm: { handLength: 190, palmWidth: 66 },
    measurementsNote: typedByHand ? null : SCAN_MEASUREMENTS_NOTE,
    typedByHand,
    note: "估算",
    scanUrl: `${ISSUER}/scan/easy`,
  });

  it("a scan: the note is a small line after the hand rows", async () => {
    const c = mountCard();
    await c.initialize();
    await c.toolResult(asToolResult(profile(false)));
    const all = c.app.all();
    const line = c.app.find(
      (e) => e.tagName === "p" && e.textContent === SCAN_MEASUREMENTS_NOTE,
    )[0];
    expect(line?.className).toBe("sm");
    const dl = c.app.find((e) => e.tagName === "dl")[0]!;
    expect(all.indexOf(line!)).toBeGreaterThan(all.indexOf(dl));
    // Written for the person, not the model: no tool or parameter names
    // anywhere on the profile card (fix round 2026-12-15).
    expect(c.app.textContent).not.toMatch(
      /handLengthMm|palmWidthMm|recommend|check_fit/,
    );
  });

  it("typed sizes: no note", async () => {
    const c = mountCard();
    await c.initialize();
    await c.toolResult(asToolResult(profile(true)));
    expect(c.app.textContent).not.toContain(SCAN_MEASUREMENTS_NOTE);
    expect(c.app.textContent).toContain("（手動輸入）");
  });
});

describe("card typed-size line (demo prep 2026-12-15)", () => {
  const NOTE =
    "依你輸入的手長 18.5 公分、掌寬 8.2 公分估算；掌長為估計值。這次不是用掃描結果，輸入的數字也不會存檔。";

  it("recommend: the typed note is drawn as a small line above the mice", async () => {
    const c = mountCard();
    await c.initialize();
    const sc = {
      ...buildRecommendation(fit, {}, ISSUER, ISSUER),
      typedNote: NOTE,
    };
    await c.toolResult(asToolResult(sc));
    const line = c.app.children.find((e) => e.textContent === NOTE);
    expect(line?.className).toBe("sm");
    const first = c.app.children.findIndex((e) => e.className === "m");
    expect(c.app.children.indexOf(line!)).toBeLessThan(first);
  });

  it("check_fit: the typed note is drawn before the mouse", async () => {
    const c = mountCard();
    await c.initialize();
    const sc = {
      ...buildCheckFit(fit, "DeathAdder V3 Pro", ISSUER, ISSUER),
      typedNote: NOTE,
    };
    await c.toolResult(asToolResult(sc));
    const idx = c.app.children.findIndex((e) => e.textContent === NOTE);
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(
      c.app.children.findIndex((e) => e.className === "m"),
    );
  });

  it("no typed note (a scan): nothing extra, and no scan claim added", async () => {
    const c = mountCard();
    await c.initialize();
    const sc = {
      ...buildRecommendation(fit, {}, ISSUER, ISSUER),
      typedNote: null,
    };
    await c.toolResult(asToolResult(sc));
    expect(c.app.textContent).not.toContain("輸入");
  });
});

describe("card links (red-team 10)", () => {
  const scanResult = asToolResult({
    url: `${ISSUER}/scan/easy`,
    steps: ["一"],
    note: "n",
  });
  const fallbackOf = (c: ReturnType<typeof mountCard>) =>
    c.app.find((e) => e.className === "url")[0]!;

  it("opens through ui/open-link when the host can", async () => {
    const c = mountCard();
    await c.initialize({ hostCapabilities: { openLinks: {} } });
    await c.toolResult(scanResult);
    buttons(c.app)[0]!.dispatch("click");
    const req = c.posted.find((m) => m.method === "ui/open-link")!;
    expect(req.params).toEqual({ url: `${ISSUER}/scan/easy` });
    c.deliver({ jsonrpc: "2.0", id: req.id, result: {} });
    await c.tick();
    // Shown all along (red-team 10), without the copy hint when it opened.
    expect(fallbackOf(c).hidden).toBe(false);
    expect(fallbackOf(c).textContent).toBe(`${ISSUER}/scan/easy`);
  });

  it("shows every link's URL as text before anything is clicked (red-team 10)", async () => {
    const c = mountCard();
    await c.initialize({ hostCapabilities: { openLinks: {} } });
    await c.toolResult(scanResult);
    expect(fallbackOf(c).hidden).toBe(false);
    expect(fallbackOf(c).textContent).toBe(`${ISSUER}/scan/easy`);
    expect(c.posted.some((m) => m.method === "ui/open-link")).toBe(false);

    const sc = buildRecommendation(fit, {}, ISSUER, ISSUER);
    await c.toolResult(asToolResult(sc));
    const urls = c.app
      .find((e) => e.className === "url")
      .map((e) => [e.textContent, e.hidden]);
    expect(urls).toEqual(sc.items.map((m) => [m.page, false]));
    expect(urls).toHaveLength(buttons(c.app).length);
  });

  it("shows the URL as text when the user cancels the host's confirmation", async () => {
    const c = mountCard();
    await c.initialize({ hostCapabilities: { openLinks: {} } });
    await c.toolResult(scanResult);
    buttons(c.app)[0]!.dispatch("click");
    const req = c.posted.find((m) => m.method === "ui/open-link")!;
    c.deliver({ jsonrpc: "2.0", id: req.id, result: { isError: true } });
    await c.tick();
    expect(fallbackOf(c).hidden).toBe(false);
    expect(fallbackOf(c).textContent).toContain(`${ISSUER}/scan/easy`);
    expect(fallbackOf(c).textContent).toContain("請複製這個網址");
  });

  it("shows the URL at once, with no request, when the host cannot open links", async () => {
    const c = mountCard();
    await c.initialize({ hostCapabilities: {} });
    await c.toolResult(scanResult);
    buttons(c.app)[0]!.dispatch("click");
    expect(c.posted.some((m) => m.method === "ui/open-link")).toBe(false);
    expect(fallbackOf(c).hidden).toBe(false);
    expect(fallbackOf(c).textContent).toContain(`${ISSUER}/scan/easy`);
  });

  it("a non-http link gets no button", async () => {
    const c = mountCard();
    await c.initialize({ hostCapabilities: { openLinks: {} } });
    await c.toolResult(
      asToolResult({ url: "javascript:alert(1)", steps: ["一"] }),
    );
    expect(buttons(c.app)).toHaveLength(0);
  });
});
