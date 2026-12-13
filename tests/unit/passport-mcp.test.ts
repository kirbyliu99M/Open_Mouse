import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  mintPassportKey,
  readPassportMcpConfig,
  verifyPassportKey,
} from "../../src/server/passport-mcp/link";
import {
  buildCheckFit,
  buildHandProfile,
  buildRecommendation,
  findMouse,
  normaliseName,
  SCORES_HIDDEN_NOTE,
} from "../../src/server/passport-mcp/present";
import {
  LATEST_PROTOCOL_VERSION,
  TOOLS,
  callTool,
  handleMcpPost,
  handleMessage,
  negotiateVersion,
  type HandRecord,
  type PassportDeps,
} from "../../src/server/passport-mcp/protocol";
import { handlePassportRequest } from "../../src/server/passport-mcp/handler";
import { makeEntry, makeFit, makeMeasurements } from "./analysis-fixtures";
import type { FitEntry } from "../../src/lib/contracts/fit";

const SECRET = "x".repeat(40);
const USER = "user-kirby";
const ORIGIN = "https://preview.example";

function entry(
  slug: string,
  brand: string,
  model: string,
  total: number,
  extra: Partial<FitEntry> = {},
): FitEntry {
  const base = makeEntry();
  return {
    ...base,
    total,
    mouse: { ...base.mouse, slug, brand, model },
    ...extra,
  };
}

function fit() {
  return makeFit({
    handType: { size: "medium", grip: "claw", width: "wide" },
    results: [
      entry("razer-deathadder-v3-pro", "Razer", "DeathAdder V3 Pro", 90, {
        rank: 1,
        variants: [
          { slug: "razer-deathadder-v3", model: "DeathAdder V3", weightG: 59 },
        ],
      }),
      entry(
        "logitech-g-pro-x-superlight-2",
        "Logitech",
        "G Pro X Superlight 2",
        80,
        { rank: 2 },
      ),
      entry("zowie-ec2-cw", "Zowie", "EC2-CW", 72, { rank: 3 }),
      entry("logitech-g703", "Logitech", "G703 Lightspeed", 55, { rank: 4 }),
    ],
  });
}

const record: HandRecord = {
  fit: fit(),
  measurements: makeMeasurements({ handLengthMm: 190.4, palmWidthMm: 88.6 }),
  scan: {
    scannedAt: new Date("2026-12-01T04:00:00Z"),
    calibrationMethod: "card-edge",
  },
};

function deps(hand: HandRecord | null = record): PassportDeps {
  return {
    loadHand: async () => hand,
    siteOrigin: ORIGIN,
    now: () => new Date("2026-12-13T04:00:00Z"),
  };
}

/** Every number in a tool's output, as text. */
function numbersIn(value: unknown): number[] {
  const out: number[] = [];
  JSON.stringify(value, (_k, v) => {
    if (typeof v === "number") out.push(v);
    return v;
  });
  return out;
}

describe("signed link", () => {
  const config = readPassportMcpConfig({
    PASSPORT_MCP_SECRET: SECRET,
    PASSPORT_MCP_USERS: `${USER}, other`,
  })!;

  it("is off without a long secret or a user list", () => {
    expect(readPassportMcpConfig({})).toBeNull();
    expect(
      readPassportMcpConfig({
        PASSPORT_MCP_SECRET: "short",
        PASSPORT_MCP_USERS: USER,
      }),
    ).toBeNull();
    expect(
      readPassportMcpConfig({
        PASSPORT_MCP_SECRET: SECRET,
        PASSPORT_MCP_USERS: " , ",
      }),
    ).toBeNull();
  });

  it("round-trips for a listed user", () => {
    expect(verifyPassportKey(config, mintPassportKey(SECRET, USER))).toBe(USER);
  });

  it("refuses a wrong secret, a tampered user, an unlisted user and junk", () => {
    expect(
      verifyPassportKey(config, mintPassportKey("y".repeat(40), USER)),
    ).toBeNull();
    const [v, , sig] = mintPassportKey(SECRET, USER).split(".");
    const other = Buffer.from("other").toString("base64url");
    expect(verifyPassportKey(config, `${v}.${other}.${sig}`)).toBeNull();
    expect(
      verifyPassportKey(config, mintPassportKey(SECRET, "stranger")),
    ).toBeNull();
    for (const junk of [
      "",
      "pm1",
      "pm1..",
      "pm2.a.b",
      "a.b.c.d",
      "pm1." + "a".repeat(600) + ".b",
    ]) {
      expect(verifyPassportKey(config, junk)).toBeNull();
    }
  });
});

describe("present", () => {
  it("profile: band words, own hand mm rounded, Taipei date, no rescan yet", () => {
    const p = buildHandProfile(
      record.fit,
      record.measurements,
      record.scan,
      new Date("2026-12-13T04:00:00Z"),
    );
    expect(p.handType).toBe("中型滑鼠・抓握・寬身");
    expect(p.measurementsMm).toEqual({ handLength: 190, palmWidth: 89 });
    expect(p.scannedOn).toBe("2026-12-01");
    expect(p.daysSinceScan).toBe(12);
    expect(p.suggestRescan).toBe(false);
    expect(p.typedByHand).toBe(false);
  });

  it("profile: flags an old scan", () => {
    const p = buildHandProfile(
      record.fit,
      record.measurements,
      record.scan,
      new Date("2027-07-01T00:00:00Z"),
    );
    expect(p.suggestRescan).toBe(true);
  });

  it("recommend: names, bands and reasons only; no mouse dimension, weight or score", () => {
    const r = buildRecommendation(record.fit, {}, ORIGIN);
    expect(r.items.map((i) => i.name)).toEqual([
      "Razer DeathAdder V3 Pro",
      "Logitech G Pro X Superlight 2",
      "Zowie EC2-CW",
    ]);
    expect(r.items[0]!.band).toBe("非常適合你");
    expect(r.items[0]!.sameShell).toEqual(["Razer DeathAdder V3"]);
    expect(r.items[0]!.page).toBe(`${ORIGIN}/mice/razer-deathadder-v3-pro`);
    expect(numbersIn(r)).toEqual([]);
    const text = JSON.stringify(r);
    for (const leaked of [
      "lengthMm",
      "widthMm",
      "heightMm",
      "weightG",
      "total",
      "deltaMm",
    ]) {
      expect(text).not.toContain(leaked);
    }
  });

  it("recommend: limit is capped at five and at least one", () => {
    expect(
      buildRecommendation(record.fit, { limit: 1 }, ORIGIN).items,
    ).toHaveLength(1);
    expect(
      buildRecommendation(record.fit, { limit: 99 }, ORIGIN).items,
    ).toHaveLength(4);
  });

  it("recommend: hides bands when the hand is outside the catalogue's lengths", () => {
    const f = makeFit({
      results: record.fit.results,
      coverage: {
        lengthOutOfRange: true,
        direction: "above",
        usedGripLengthTargetMm: 140,
        catalogueLengthRangeMm: [100, 130],
      },
    });
    const r = buildRecommendation(f, {}, ORIGIN);
    expect(r.items.every((i) => i.band === null)).toBe(true);
    expect(r.scoresHiddenNote).toBe(SCORES_HIDDEN_NOTE);
    expect(numbersIn(r)).toEqual([]);
  });

  it("finds mice by model, by brand + model, through a variant, case and spacing ignored", () => {
    const name = (q: string) => {
      const r = findMouse(record.fit, q);
      return r.status === "found" ? r.hit.name : r.status;
    };
    expect(normaliseName("G Pro X  Superlight-2")).toBe("gproxsuperlight2");
    expect(name("g703")).toBe("Logitech G703 Lightspeed");
    expect(name("zowie ec2-cw")).toBe("Zowie EC2-CW");
    expect(findMouse(record.fit, "DeathAdder V3")).toMatchObject({
      status: "found",
      hit: { kind: "variant" },
    });
    expect(name("x")).toBe("none");
  });

  // Review 2026-12-13: a longer query must not land on a shorter sibling, and
  // a short or brand-only query must not pick one mouse at random.
  const siblings = makeFit({
    results: [
      entry("lg-sl", "Logitech", "G Pro X Superlight", 80, { rank: 1 }),
      entry("lg-sl2", "Logitech", "G Pro X Superlight 2", 80, { rank: 2 }),
      entry("gl-o2", "Glorious", "Model O 2", 80, { rank: 3 }),
      entry("gl-o2m", "Glorious", "Model O 2 Mini", 80, { rank: 4 }),
      entry("rz-b3", "Razer", "Basilisk V3", 80, { rank: 5 }),
      entry("rz-b3p", "Razer", "Basilisk V3 Pro", 80, { rank: 6 }),
      entry("as-cx", "ASUS", "ROG Chakram X", 80, { rank: 7 }),
      entry("lg-mx", "Logitech", "MX Master 3S", 80, { rank: 8 }),
    ],
  });
  const pick = (q: string) => {
    const r = findMouse(siblings, q);
    return r.status === "found" ? r.hit.name : r.status;
  };

  it("does not fall back to a shorter sibling", () => {
    expect(pick("羅技 G Pro X Superlight 2")).toBe(
      "Logitech G Pro X Superlight 2",
    );
    expect(pick("G Pro X Superlight 2 白色")).toBe(
      "Logitech G Pro X Superlight 2",
    );
    expect(pick("Glorious Model O 2")).toBe("Glorious Model O 2");
    expect(pick("Basilisk V3 Pro 白")).toBe("Razer Basilisk V3 Pro");
    expect(pick("雷蛇 Basilisk V3")).toBe("Razer Basilisk V3");
  });

  it("asks back instead of guessing, and never matches inside a word", () => {
    expect(pick("Logitech")).toBe("ambiguous");
    // The whole tail of one name only: gen 1. (The real catalogue also has a
    // G305 X Superlight, so there it asks back.)
    expect(pick("Superlight")).toBe("Logitech G Pro X Superlight");
    expect(pick("Pro X")).toBe("ambiguous");
    expect(pick("Superlight 2")).toBe("Logitech G Pro X Superlight 2");
    expect(pick("MX")).toBe("Logitech MX Master 3S");
    const c = buildCheckFit(siblings, "Logitech", ORIGIN);
    expect(c).toMatchObject({ found: false });
    expect((c as { didYouMean: string[] }).didYouMean).toContain(
      "Logitech G Pro X Superlight 2",
    );
  });

  it("recommend with a connectivity filter shows the member that matches", () => {
    const f = makeFit({
      results: [
        entry("x-wired", "Brand", "Shell", 90, {
          rank: 1,
          mouse: {
            ...makeEntry().mouse,
            slug: "x-wired",
            brand: "Brand",
            model: "Shell",
            connectivity: "wired",
          },
          variants: [
            {
              slug: "x-wl",
              model: "Shell Wireless",
              weightG: 60,
              connectivity: "wireless",
            },
          ],
        }),
      ],
    });
    const r = buildRecommendation(f, { connectivity: "wireless" }, ORIGIN);
    expect(r.items[0]).toMatchObject({
      name: "Brand Shell Wireless",
      connectivity: "無線",
      sameShell: ["Brand Shell"],
      page: `${ORIGIN}/mice/x-wl`,
    });
  });

  it("days since scan count Taipei calendar days", () => {
    const p = buildHandProfile(
      record.fit,
      record.measurements,
      { scannedAt: new Date("2026-12-12T15:00:00Z"), calibrationMethod: null },
      new Date("2026-12-13T00:00:00Z"),
    );
    expect(p.scannedOn).toBe("2026-12-12");
    expect(p.daysSinceScan).toBe(1);
  });

  it("no string in recommend or check_fit carries a size, weight or score", () => {
    const texts: string[] = [];
    for (const v of [
      buildRecommendation(record.fit, { limit: 5 }, ORIGIN),
      buildCheckFit(record.fit, "G703", ORIGIN),
    ]) {
      JSON.stringify(v, (_k, x) => {
        if (typeof x === "string") texts.push(x);
        return x;
      });
    }
    for (const t of texts)
      expect(t).not.toMatch(/\d+(\.\d+)?\s*(mm|g\b|公克|克|分)/);
  });

  it("check_fit: a weak fit names stronger alternatives", () => {
    const c = buildCheckFit(record.fit, "G703", ORIGIN);
    expect(c).toMatchObject({
      found: true,
      status: "ranked",
      band: "勉強可用",
      alternatives: ["Razer DeathAdder V3 Pro"],
    });
    expect(numbersIn(c)).toEqual([]);
  });

  it("check_fit: an excluded mouse says why; an unknown one suggests names", () => {
    const x = buildCheckFit(record.fit, "Lift Vertical", ORIGIN);
    expect(x).toMatchObject({ found: true, status: "excluded" });
    const u = buildCheckFit(record.fit, "Superlite 2", ORIGIN);
    expect(u).toMatchObject({ found: false });
    expect((u as { didYouMean: string[] }).didYouMean).toContain(
      "Logitech G Pro X Superlight 2",
    );
  });
});

describe("tools", () => {
  it("lists five tools with object input schemas", () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      "get_hand_profile",
      "recommend",
      "check_fit",
      "report_outcome",
      "start_scan",
    ]);
    for (const t of TOOLS) expect(t.inputSchema.type).toBe("object");
  });

  it("without a scan, hand tools answer with the scan link", async () => {
    for (const [name, args] of [
      ["get_hand_profile", {}],
      ["recommend", {}],
      ["check_fit", { mouse: "G703" }],
    ] as const) {
      const r = await callTool(name, args, deps(null));
      expect(r.isError).toBe(false);
      expect(r.structuredContent).toMatchObject({
        hasProfile: false,
        scan: { url: `${ORIGIN}/scan/easy` },
      });
    }
  });

  it("passes the grip to the loader", async () => {
    const loadHand = vi.fn(async () => record);
    await callTool("recommend", { grip: "palm" }, { ...deps(), loadHand });
    expect(loadHand).toHaveBeenCalledWith({ gripStyle: "palm" });
  });

  it("report_outcome stores nothing and says so", async () => {
    const loadHand = vi.fn(async () => record);
    const r = await callTool(
      "report_outcome",
      { mouse: "G703", outcome: "kept", comfort: 4 },
      { ...deps(), loadHand },
    );
    expect(r.structuredContent).toMatchObject({
      received: true,
      stored: false,
      outcome: "留著",
    });
    expect(loadHand).not.toHaveBeenCalled();
  });

  it("bad arguments are a tool error, not a crash", async () => {
    expect((await callTool("recommend", { limit: 9 }, deps())).isError).toBe(
      true,
    );
    expect((await callTool("check_fit", {}, deps())).isError).toBe(true);
    expect((await callTool("get_hand_profile", { x: 1 }, deps())).isError).toBe(
      true,
    );
  });

  it("a loader failure becomes a tool error without details, and is recorded by tool name", async () => {
    const onToolError = vi.fn();
    const reply = await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "recommend", arguments: {} },
      },
      {
        ...deps(),
        onToolError,
        loadHand: async () => {
          throw new Error("db down: secret detail");
        },
      },
    );
    expect(JSON.stringify(reply)).not.toContain("secret detail");
    expect(reply).toMatchObject({ result: { isError: true } });
    expect(onToolError).toHaveBeenCalledWith("recommend", expect.any(Error));
  });
});

describe("protocol", () => {
  it("initialize echoes a supported version, else the latest", async () => {
    expect(negotiateVersion("2025-06-18")).toBe("2025-06-18");
    expect(negotiateVersion("1999-01-01")).toBe(LATEST_PROTOCOL_VERSION);
    const reply = await handleMessage(
      {
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      },
      deps(),
    );
    expect(reply).toMatchObject({
      id: 0,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "palmate-hand-passport" },
      },
    });
  });

  it("notifications get 202 with no body; unknown methods -32601; bad JSON -32700", async () => {
    const note = await handleMcpPost(
      new Request("https://x/api/mcp/k", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      }),
      deps(),
    );
    expect(note.status).toBe(202);
    expect(await note.text()).toBe("");
    expect(
      await handleMessage(
        { jsonrpc: "2.0", id: 2, method: "resources/list" },
        deps(),
      ),
    ).toMatchObject({ error: { code: -32601 } });
    const bad = await handleMcpPost(
      new Request("https://x", { method: "POST", body: "{" }),
      deps(),
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: -32700 } });
  });

  it("refuses an unsupported MCP-Protocol-Version, accepts client responses, keeps the id of a bad request", async () => {
    const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
    const bad = await handleMcpPost(
      new Request("https://x", {
        method: "POST",
        headers: { "mcp-protocol-version": "1999-01-01" },
        body: ping,
      }),
      deps(),
    );
    expect(bad.status).toBe(400);
    const good = await handleMcpPost(
      new Request("https://x", {
        method: "POST",
        headers: { "mcp-protocol-version": "2025-06-18" },
        body: ping,
      }),
      deps(),
    );
    expect(good.status).toBe(200);
    const resp = await handleMcpPost(
      new Request("https://x", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 5, result: {} }),
      }),
      deps(),
    );
    expect(resp.status).toBe(202);
    expect(
      await handleMessage(
        { jsonrpc: "2.0", id: 7, method: "ping", params: null },
        deps(),
      ),
    ).toMatchObject({ id: 7, result: {} });
    const invalid = await handleMcpPost(
      new Request("https://x", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "1.0", id: 9, method: "ping" }),
      }),
      deps(),
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      id: 9,
      error: { code: -32600 },
    });
    const unknown = await handleMcpPost(
      new Request("https://x", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "resources/list",
        }),
      }),
      deps(),
    );
    expect(unknown.status).toBe(200);
  });

  it("tools/call returns text and structured content, no-store", async () => {
    const res = await handleMcpPost(
      new Request("https://x", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "a",
          method: "tools/call",
          params: { name: "get_hand_profile", arguments: {} },
        }),
      }),
      deps(),
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.result.structuredContent.measurementsMm.handLength).toBe(190);
    expect(JSON.parse(body.result.content[0].text)).toEqual(
      body.result.structuredContent,
    );
  });
});

describe("handler gate", () => {
  const config = readPassportMcpConfig({
    PASSPORT_MCP_SECRET: SECRET,
    PASSPORT_MCP_USERS: USER,
  });
  const key = mintPassportKey(SECRET, USER);
  const allow = { allow: async () => true };
  const post = (headers: Record<string, string> = {}) =>
    new Request("https://x", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });

  it("off, bad key and unlisted user all look like a missing page", async () => {
    const buildDeps = vi.fn(() => deps());
    expect(
      (
        await handlePassportRequest(post(), key, {
          config: null,
          limiter: allow,
          buildDeps,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await handlePassportRequest(post(), "nope", {
          config,
          limiter: allow,
          buildDeps,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await handlePassportRequest(
          post(),
          mintPassportKey(SECRET, "stranger"),
          { config, limiter: allow, buildDeps },
        )
      ).status,
    ).toBe(404);
    expect(buildDeps).not.toHaveBeenCalled();
  });

  it("GET is 405, a foreign Origin 403, the limit 429, and a good call reaches MCP as that user", async () => {
    const buildDeps = vi.fn(() => deps());
    expect(
      (
        await handlePassportRequest(new Request("https://x"), key, {
          config,
          limiter: allow,
          buildDeps,
        })
      ).status,
    ).toBe(405);
    expect(
      (
        await handlePassportRequest(
          post({ origin: "https://evil.example" }),
          key,
          { config, limiter: allow, buildDeps },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handlePassportRequest(post(), key, {
          config,
          limiter: { allow: async () => false },
          buildDeps,
        })
      ).status,
    ).toBe(429);
    const ok = await handlePassportRequest(
      post({ origin: "https://claude.ai" }),
      key,
      { config, limiter: allow, buildDeps },
    );
    expect(ok.status).toBe(200);
    expect(buildDeps).toHaveBeenCalledWith(USER);
  });
});
