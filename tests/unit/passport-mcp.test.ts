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
  HAND_TYPE_KICKER,
  HAND_TYPE_NOTE,
  normaliseName,
  presentEntry,
  RESEARCH_GUIDANCE,
  RESEARCH_HINT,
  SCAN_MEASUREMENTS_NOTE,
  scoresHiddenNoteOf,
  SINGLE_COVERAGE_NOTE,
  similarNames,
} from "../../src/server/passport-mcp/present";
import { RESULTS_PAGE_COPY } from "../../src/lib/copy/results-page";
import {
  CARD_RESOURCE,
  LATEST_PROTOCOL_VERSION,
  RESOURCE_NOT_FOUND,
  SCAN_SIGN_IN_FIRST,
  TOOLS,
  assetOriginOf,
  callTool,
  handleMcpPost,
  handleMessage,
  negotiateVersion,
  type HandRecord,
  type PassportDeps,
} from "../../src/server/passport-mcp/protocol";
import { handlePassportRequest } from "../../src/server/passport-mcp/handler";
import {
  PASSPORT_CARD_MIME,
  PASSPORT_CARD_URI,
} from "../../src/server/passport-mcp/card/card-html";
import { SITE_URL } from "../../src/lib/site";
import { makeEntry, makeFit, makeMeasurements } from "./analysis-fixtures";
import type {
  FitCoverage,
  FitEntry,
  ReasonCode,
} from "../../src/lib/contracts/fit";
import { zhTW as BANDS } from "../../src/lib/copy/fit-bands";
import {
  FANTECH_ARIA_E_165_76_V1,
  G4_174_70_V3_PALM,
  MM720_160_82_V3_MILD_ONLY,
  X2F_160_70_V1_MILD_ONLY,
  caveatEntry,
  sub,
} from "./fixtures/caveat-entries";

const SECRET = "x".repeat(40);
const USER = "user-kirby";
const ORIGIN = "https://preview.example";
/** The fixed card-image origin (red-team 12), distinct from the link origin. */
const ASSET = "https://issuer.example";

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

const record = {
  fit: fit(),
  measurements: makeMeasurements({ handLengthMm: 190.4, palmWidthMm: 88.6 }),
  scan: {
    scannedAt: new Date("2026-12-01T04:00:00Z"),
    calibrationMethod: "card-edge",
  },
} satisfies HandRecord;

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
      ORIGIN,
    );
    expect(p.handType).toBe("中型滑鼠・抓握・寬身");
    expect(p.measurementsMm).toEqual({ handLength: 190, palmWidth: 89 });
    expect(p.scannedOn).toBe("2026-12-01");
    expect(p.daysSinceScan).toBe(12);
    expect(p.suggestRescan).toBe(false);
    expect(p.typedByHand).toBe(false);
    expect(p.scanUrl).toBe(`${ORIGIN}/scan/easy`);
  });

  // Option A (Kirby 2026-12-15; candidate, 未拍板): a scan's numbers are
  // marked as scan numbers, not typed sizes; typed sizes get no note.
  it("profile: a scan carries the scan-numbers note; typed sizes none", () => {
    const scanned = buildHandProfile(
      record.fit,
      record.measurements,
      record.scan,
      new Date("2026-12-13T04:00:00Z"),
      ORIGIN,
    );
    expect(scanned.measurementsNote).toBe(SCAN_MEASUREMENTS_NOTE);
    expect(SCAN_MEASUREMENTS_NOTE).toContain("掌寬是掃描量的");
    expect(SCAN_MEASUREMENTS_NOTE).toContain("比用尺量的小");
    expect(SCAN_MEASUREMENTS_NOTE).not.toMatch(/\d/);
    // The card draws it for the person: no parameter or tool names, and the
    // hand length is not called a scan number (a `user-length` scan's length
    // is the person's ruler number). Fix round 2026-12-15.
    expect(SCAN_MEASUREMENTS_NOTE).not.toMatch(/[A-Za-z]/);
    expect(SCAN_MEASUREMENTS_NOTE).not.toContain("手長");
    const typed = buildHandProfile(
      record.fit,
      record.measurements,
      { ...record.scan, calibrationMethod: "manual-entry" },
      new Date("2026-12-13T04:00:00Z"),
      ORIGIN,
    );
    expect(typed.typedByHand).toBe(true);
    expect(typed.measurementsNote).toBeNull();
  });

  it("profile: flags an old scan", () => {
    const p = buildHandProfile(
      record.fit,
      record.measurements,
      record.scan,
      new Date("2027-07-01T00:00:00Z"),
      ORIGIN,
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
    // The results page's own sentence for this direction (2026-12-15).
    expect(r.scoresHiddenNote).toBe(
      RESULTS_PAGE_COPY["zh-TW"].coverageNotice.above,
    );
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
      ORIGIN,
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
      alternativesBand: BANDS.bands.very_good.label,
    });
    expect(numbersIn(c)).toEqual([]);
  });

  describe("check_fit alternatives fall back to good (2026-12-15)", () => {
    const noVeryGood = () =>
      makeFit({
        results: [
          entry("a-one", "Acme", "One", 80, { rank: 1 }),
          entry("a-two", "Acme", "Two", 76, {
            rank: 2,
            variants: [{ slug: "a-two-wl", model: "Two WL", weightG: 60 }],
          }),
          entry("a-three", "Acme", "Three", 74, { rank: 3 }),
          entry("a-four", "Acme", "Four", 55, { rank: 4 }),
        ],
      });

    it("no very good: the best two good shells, best first, labelled good", () => {
      const c = buildCheckFit(noVeryGood(), "Acme Four", ORIGIN);
      expect(c).toMatchObject({
        band: BANDS.bands.fair.label,
        alternatives: ["Acme One", "Acme Two"],
        alternativesBand: BANDS.bands.good.label,
      });
      expect(numbersIn(c)).toEqual([]);
    });

    it("very good present: only very good ones, never padded with good", () => {
      const c = buildCheckFit(record.fit, "G703", ORIGIN);
      if (!c.found || c.status !== "ranked") throw new Error("not ranked");
      expect(c.alternatives).toEqual(["Razer DeathAdder V3 Pro"]);
    });

    it("a good or very good mouse gets no alternatives", () => {
      const c = buildCheckFit(noVeryGood(), "Acme Three", ORIGIN);
      expect(c).toMatchObject({ alternatives: [], alternativesBand: null });
    });

    it("the checked mouse's own shell is never its alternative", () => {
      const f = makeFit({
        results: [
          entry("a-one", "Acme", "One", 78, { rank: 1 }),
          entry("a-four", "Acme", "Four", 40, { rank: 2 }),
        ],
      });
      const c = buildCheckFit(f, "Acme Four", ORIGIN);
      expect(c).toMatchObject({
        alternatives: ["Acme One"],
        alternativesBand: BANDS.bands.good.label,
      });
      const none = buildCheckFit(
        makeFit({
          results: [entry("a-four", "Acme", "Four", 40, { rank: 1 })],
        }),
        "Acme Four",
        ORIGIN,
      );
      expect(none).toMatchObject({ alternatives: [], alternativesBand: null });
    });
  });

  describe("out-of-range note = the results page's (2026-12-15)", () => {
    const cov = (direction: "above" | "below" | null): FitCoverage => ({
      lengthOutOfRange: true,
      direction,
      usedGripLengthTargetMm: 140,
      catalogueLengthRangeMm: [100, 130],
    });
    const SITE = RESULTS_PAGE_COPY["zh-TW"].coverageNotice;

    it.each([
      ["above", SITE.above, SINGLE_COVERAGE_NOTE.above],
      ["below", SITE.below, SINGLE_COVERAGE_NOTE.below],
      [null, SITE.partial, SITE.partial],
    ] as const)("direction %s", (direction, text, single) => {
      expect(scoresHiddenNoteOf(cov(direction))).toBe(text);
      const f = makeFit({
        results: record.fit.results,
        coverage: cov(direction),
      });
      expect(buildRecommendation(f, {}, ORIGIN).scoresHiddenNote).toBe(text);
      expect(buildCheckFit(f, "G703", ORIGIN)).toMatchObject({
        scoresHiddenNote: single,
        band: null,
        alternatives: [],
      });
    });

    it("check_fit (one mouse) never says 「下面是最接近的幾支」, and otherwise says what the site says", () => {
      for (const direction of ["above", "below"] as const) {
        const one = SINGLE_COVERAGE_NOTE[direction];
        expect(one).not.toContain("下面");
        // The site's sentence with only the list clause taken out.
        expect(SITE[direction].replace("下面是最接近的幾支，", "")).toBe(one);
      }
    });

    it("partial mode no longer claims the hand is past every mouse", () => {
      expect(scoresHiddenNoteOf(cov(null))).not.toContain(
        "超出目錄裡滑鼠的長度範圍",
      );
    });

    it("in range: no note", () => {
      expect(scoresHiddenNoteOf(undefined)).toBeNull();
      expect(
        scoresHiddenNoteOf({ ...cov(null), lengthOutOfRange: false }),
      ).toBeNull();
    });
  });

  it("recommend and check_fit carry the research hint; the server instructions the full guidance", async () => {
    expect(buildRecommendation(record.fit, {}, ORIGIN).researchHint).toBe(
      RESEARCH_HINT,
    );
    expect(buildCheckFit(record.fit, "G703", ORIGIN)).toMatchObject({
      researchHint: RESEARCH_HINT,
    });
    const reply = (await handleMessage(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      deps(),
    )) as { result: { instructions: string } };
    expect(reply.result.instructions).toContain(RESEARCH_GUIDANCE);
    // Kept apart from the size judgement, sourced, never re-ranking.
    for (const t of [RESEARCH_HINT, RESEARCH_GUIDANCE]) {
      expect(t).toContain("來源");
      expect(t).toContain("排序");
      expect(t).toContain("預算");
      expect(t).not.toMatch(/\d/);
    }
  });

  it("card fields: bandKey, image, whyKeys and watchOutKeys, all without numbers", () => {
    const r = buildRecommendation(record.fit, { limit: 5 }, ORIGIN, ASSET);
    const [first, second, third, fourth] = r.items;
    expect(first!.bandKey).toBe("very_good");
    expect(fourth!.bandKey).toBe("fair");
    // Main shell photo from src/data/mouse-media.json, on the FIXED origin.
    expect(first!.image).toBe(
      `${ASSET}/images/mice/razer-deathadder-v3-pro.webp`,
    );
    expect(second!.image).toBe(
      `${ASSET}/images/mice/logitech-g-pro-x-superlight-2.webp`,
    );
    expect(third!.image).toBeNull(); // no photo in the media file
    for (const i of r.items) {
      expect(i.whyKeys).toHaveLength(i.why.length);
      expect(i.watchOutKeys).toHaveLength(i.watchOut.length);
      expect(i.page.startsWith(ORIGIN)).toBe(true);
    }
    // The fixture's reasons, by score (the results page's rule, caveats.ts):
    // weight (95) and length (90) lead the positives; front flare (70) is
    // the one to watch, a mild one.
    expect(first!.whyKeys).toEqual(["重量", "長度"]);
    expect(first!.watchOutKeys).toEqual(["前端外擴"]);
    expect(first!.watchOutLevels).toEqual(["mild"]);
    expect(numbersIn(r)).toEqual([]);
    // Without an asset origin, photos use the fixed SITE_URL, never a request origin.
    expect(buildRecommendation(record.fit, {}, ORIGIN).items[0]!.image).toBe(
      `${SITE_URL}/images/mice/razer-deathadder-v3-pro.webp`,
    );
  });

  it("card fields: a shown variant keeps the main shell's photo; hidden scores have no bandKey", () => {
    const f = makeFit({
      results: [
        entry("razer-deathadder-v3-pro", "Razer", "DeathAdder V3 Pro", 90, {
          mouse: {
            ...makeEntry().mouse,
            slug: "razer-deathadder-v3-pro",
            brand: "Razer",
            model: "DeathAdder V3 Pro",
            connectivity: "wireless",
          },
          variants: [
            {
              slug: "razer-deathadder-v3",
              model: "DeathAdder V3",
              weightG: 59,
              connectivity: "wired",
            },
          ],
        }),
      ],
      coverage: {
        lengthOutOfRange: true,
        direction: "above",
        usedGripLengthTargetMm: 140,
        catalogueLengthRangeMm: [100, 130],
      },
    });
    const item = buildRecommendation(
      f,
      { connectivity: "wired" },
      ORIGIN,
      ASSET,
    ).items[0]!;
    expect(item.name).toBe("Razer DeathAdder V3");
    expect(item.image).toBe(
      `${ASSET}/images/mice/razer-deathadder-v3-pro.webp`,
    );
    expect(item.bandKey).toBeNull();
    expect(item.band).toBeNull();
  });

  it("check_fit carries the same card fields, without numbers", () => {
    const c = buildCheckFit(record.fit, "DeathAdder V3 Pro", ORIGIN, ASSET);
    expect(c).toMatchObject({
      found: true,
      status: "ranked",
      bandKey: "very_good",
      image: `${ASSET}/images/mice/razer-deathadder-v3-pro.webp`,
      whyKeys: ["重量", "長度"],
      watchOutKeys: ["前端外擴"],
      watchOutLevels: ["mild"],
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

describe("similarNames (connector feedback 2026-12-14)", () => {
  // Ranked so the junk names come first: the old code broke ties by fit rank.
  const names = makeFit({
    results: [
      entry("wlmouse-huan", "WLmouse", "Huan", 95, { rank: 1 }),
      entry("wlmouse-beast-x-mini-pro", "WLmouse", "Beast X Mini Pro", 94, {
        rank: 2,
      }),
      entry(
        "pulsar-zywoo-mini",
        "Pulsar",
        "ZywOo The Chosen Mouse - Mini",
        93,
        {
          rank: 3,
        },
      ),
      entry("ninjutso-origin-one-x", "Ninjutso", "Origin One X", 92, {
        rank: 4,
      }),
      entry("logitech-superlight-2c", "Logitech", "G Pro X Superlight 2c", 91, {
        rank: 5,
      }),
      entry("logitech-superlight-2", "Logitech", "G Pro X Superlight 2", 60, {
        rank: 6,
      }),
      entry("logitech-g304", "Logitech", "G304 Lightspeed", 59, { rank: 7 }),
      entry("razer-deathadder-v3-pro", "Razer", "DeathAdder V3 Pro", 58, {
        rank: 8,
      }),
    ],
  });

  it.each([
    "Nonexistent Mouse ZZ999",
    "Nonexistent ZZ999",
    "Gaming Mouse",
    "無線滑鼠",
  ])("suggests nothing for %s (generic words never match)", (q) => {
    expect(findMouse(names, q).status).toBe("none");
    expect(similarNames(names, q)).toEqual([]);
    expect(buildCheckFit(names, q, ORIGIN)).toMatchObject({
      found: false,
      didYouMean: [],
    });
  });

  it("puts the closest name first, not the best-fitting one", () => {
    expect(similarNames(names, "Superlite 2")[0]).toBe(
      "Logitech G Pro X Superlight 2",
    );
    expect(similarNames(names, "Deathader V3 Pro")[0]).toBe(
      "Razer DeathAdder V3 Pro",
    );
  });

  it("applies the Chinese brand names and keeps a brand typed with a space", () => {
    expect(similarNames(names, "羅技 G3O4")).toContain(
      "Logitech G304 Lightspeed",
    );
    expect(similarNames(names, "WL mouse Beest")).toContain(
      "WLmouse Beast X Mini Pro",
    );
  });

  it("leaves the lookup itself alone: 「mouse」 still finds the ZywOo by word", () => {
    // The generic-word strip is for suggestions only; findMouse is unchanged.
    const r = findMouse(names, "mouse");
    expect(r.status).toBe("found");
    expect(r.status === "found" && r.hit.name).toBe(
      "Pulsar ZywOo The Chosen Mouse - Mini",
    );
  });
});

describe("watch-outs and the band sentence (caveats.ts, 2026-12-14)", () => {
  const origins = { site: ORIGIN, asset: ASSET };

  it("lists up to three caveats, worst first, with index-aligned keys and levels and no number", () => {
    // G703-like (fair): length, height and grip width all clearly off.
    const e = caveatEntry(
      {
        length: sub(42, 0.3, "length_long"),
        gripWidth: sub(63, 0.25, "width_narrow"),
        heightHump: sub(51, 0.2, "height_high"),
        frontFlare: sub(95, 0.1, "flare_supports_fingers"),
        thumb: sub(85, 0.1, "thumb_neutral"),
        weight: sub(null, 0.05, "no_preference"),
      },
      59,
    );
    const p = presentEntry(e, undefined, origins);
    expect(p.watchOut).toEqual([
      BANDS.impact.length_long,
      BANDS.impact.height_high,
      BANDS.impact.width_narrow,
    ]);
    expect(p.watchOutKeys).toEqual(["長度", "高度與駝峰", "握寬"]);
    expect(p.watchOutLevels).toEqual(["strong", "strong", "strong"]);
    expect(p.meaning).toBe(BANDS.bands.fair.meaning);
    expect(numbersIn(p)).toEqual([]);
  });

  it("words a small deviation on a very good mouse as a small note, never a strong watch-out", () => {
    // Keychron G4-like (very_good): length a little long, hump a little off.
    const e = caveatEntry(
      {
        length: sub(85, 0.3, "length_long"),
        gripWidth: sub(100, 0.25, "width_ideal"),
        heightHump: sub(94, 0.2, "hump_mismatch_grip"),
        frontFlare: sub(100, 0.1, "flare_supports_fingers"),
        thumb: sub(85, 0.1, "thumb_neutral"),
      },
      92,
    );
    const p = presentEntry(e, undefined, origins);
    expect(p.watchOut[0]).toBe(BANDS.impactMild.length_long);
    expect(p.watchOutLevels[0]).toBe("mild");
    expect(p.watchOutLevels).not.toContain("strong");
    expect(p.why).toEqual([
      BANDS.impact.width_ideal,
      BANDS.impact.flare_supports_fingers,
    ]);
  });

  it("keeps the full sentence for a dimension that is clearly off", () => {
    const e = caveatEntry({ length: sub(50, 0.3, "length_long") }, 75);
    const p = presentEntry(e, undefined, origins);
    expect(p.watchOut).toEqual([BANDS.impact.length_long]);
    expect(p.watchOutLevels).toEqual(["strong"]);
  });

  it("never shows a band sentence that claims mismatches the list does not show", () => {
    const negatives: [keyof FitEntry["subscores"], ReasonCode][] = [
      ["length", "length_long"],
      ["gripWidth", "width_narrow"],
      ["heightHump", "height_high"],
    ];
    const claims = new Set([
      BANDS.bands.good.meaning,
      BANDS.bands.fair.meaning,
      BANDS.bands.poor.meaning,
    ]);
    for (const [total, band] of [
      [92, "very_good"],
      [77, "good"],
      [60, "fair"],
      [30, "poor"],
    ] as const) {
      for (let n = 0; n <= negatives.length; n++) {
        const e = caveatEntry(
          Object.fromEntries(
            negatives.slice(0, n).map(([k, code]) => [k, sub(40, 0.2, code)]),
          ),
          total,
        );
        const p = presentEntry(e, undefined, origins);
        expect(p.bandKey).toBe(band);
        expect(p.watchOut).toHaveLength(n);
        if (p.meaning !== null && claims.has(p.meaning)) {
          expect(p.watchOut.length, `${band} ${n}`).toBeGreaterThanOrEqual(1);
        }
        if (n === 0 && band === "good") {
          expect(p.meaning).toBe(BANDS.goodMeaningNoCaveat);
        }
        if (n === 0 && (band === "fair" || band === "poor")) {
          expect(p.meaning).toBeNull();
        }
        if (n > 0 || band === "very_good") {
          expect(p.meaning).toBe(BANDS.bands[band].meaning);
        }
      }
    }
  });

  it("small notes only: no fair sentence, and good says only 大致吻合 (review 2026-12-14)", () => {
    const fair = presentEntry(MM720_160_82_V3_MILD_ONLY, undefined, origins);
    expect(fair.bandKey).toBe("fair");
    expect(fair.watchOutLevels).toEqual(["mild", "mild", "mild"]);
    expect(fair.meaning).toBeNull();
    const good = presentEntry(X2F_160_70_V1_MILD_ONLY, undefined, origins);
    expect(good.bandKey).toBe("good");
    expect(good.watchOutLevels.length).toBeGreaterThan(0);
    expect(good.watchOutLevels).not.toContain("strong");
    expect(good.meaning).toBe(BANDS.goodMeaningNoCaveat);
  });

  it("a good mouse with no ideal dimension still gets one reason, worded as roughly matching, never ideal", () => {
    // candidate, 未拍板 (2026-12-14): Kirby's connector test (G4 and another
    // 適合你 mouse came back with no reason).
    const fantech = presentEntry(FANTECH_ARIA_E_165_76_V1, undefined, origins);
    expect(fantech.bandKey).toBe("good");
    expect(fantech.why).toEqual([BANDS.impactNear.width_narrow]);
    expect(fantech.whyKeys).toEqual(["握寬"]);
    expect(fantech.watchOut).toEqual([
      BANDS.impact.height_high,
      BANDS.impactMild.length_long,
      BANDS.impactMild.thumb_rest_missing,
    ]);
    expect(fantech.watchOutKeys).toEqual(["高度與駝峰", "長度", "拇指支撐"]);
    expect(fantech.watchOutLevels).toEqual(["strong", "mild", "mild"]);
    expect(fantech.meaning).toBe(BANDS.bands.good.meaning);
    expect(fantech.why).not.toContain(BANDS.impact.width_ideal);
    expect(numbersIn(fantech)).toEqual([]);

    const g4 = presentEntry(G4_174_70_V3_PALM, undefined, origins);
    expect(g4.why).toEqual([BANDS.impactNear.length_long]);
    expect(g4.whyKeys).toEqual(["長度"]);
    expect(g4.watchOut).toEqual([
      BANDS.impact.width_narrow,
      BANDS.impactMild.hump_mismatch_grip,
      BANDS.impactMild.thumb_rest_missing,
    ]);
    expect(g4.watchOutKeys).toEqual(["握寬", "高度與駝峰", "拇指支撐"]);
    expect(g4.watchOutLevels).toEqual(["strong", "mild", "mild"]);
    expect(g4.why).not.toContain(BANDS.impact.length_ideal);
    expect(numbersIn(g4)).toEqual([]);
  });

  // 2026-12-15, candidate (未拍板): out of the catalogue's length range the
  // card says no length reason; the coverage note says the length is beyond
  // the catalogue. The same rule as the results page (caveats.ts).
  it("out of the catalogue's length range: no length reason, the length caveat stays, no band", () => {
    const above: FitCoverage = {
      lengthOutOfRange: true,
      direction: "above",
      usedGripLengthTargetMm: 150.2,
      catalogueLengthRangeMm: [70.4, 138.4],
    };
    const g4 = presentEntry(G4_174_70_V3_PALM, above, origins);
    expect(g4.whyKeys).not.toContain("長度");
    expect(g4.why).not.toContain(BANDS.impactNear.length_long);
    expect(g4.watchOutKeys).toContain("長度");
    expect(g4.band).toBeNull();
    expect(g4.bandKey).toBeNull();
    const ideal = caveatEntry(
      {
        length: sub(95, 0.3, "length_ideal"),
        gripWidth: sub(90, 0.25, "width_ideal"),
      },
      90,
    );
    const hidden = presentEntry(ideal, above, origins);
    expect(hidden.why).toEqual([BANDS.impact.width_ideal]);
    expect(hidden.whyKeys).toEqual(["握寬"]);
    // Partial (the grip used is not clamped): today's reasons, still no band.
    const partial = presentEntry(ideal, { ...above, direction: null }, origins);
    expect(partial.why).toEqual([
      BANDS.impact.length_ideal,
      BANDS.impact.width_ideal,
    ]);
    expect(partial.bandKey).toBeNull();
  });
});

describe("hand type wording (Kirby item 4, 2026-12-14)", () => {
  it("says an unstated grip comes from the hand's proportions, not from the hand type", async () => {
    const profile = (await callTool("get_hand_profile", {}, deps()))
      .structuredContent as { grip: { used: string; source: string } };
    expect(profile.grip).toEqual({ used: "抓握", source: "依手的比例推估" });
    expect(profile.grip.source).not.toContain("手型");
  });

  it("get_hand_profile and recommend return the same note and the site's kicker", async () => {
    const profile = (await callTool("get_hand_profile", {}, deps()))
      .structuredContent as Record<string, unknown>;
    const rec = (await callTool("recommend", {}, deps()))
      .structuredContent as Record<string, unknown>;
    expect(profile.handTypeNote).toBe(HAND_TYPE_NOTE);
    expect(rec.handTypeNote).toBe(HAND_TYPE_NOTE);
    expect(profile.handTypeKicker).toBe("適合你的滑鼠型");
    expect(rec.handTypeKicker).toBe(HAND_TYPE_KICKER);
    expect(HAND_TYPE_KICKER).toBe("適合你的滑鼠型");
    expect(HAND_TYPE_NOTE).not.toMatch(/\d/);
    // The grip stays in the data for the model; only the card stops repeating it.
    expect(rec.gripUsed).toBe("抓握");
  });

  it("sends neither when there is no hand type", async () => {
    const bare: HandRecord = {
      ...record,
      fit: { ...record.fit, handType: undefined },
    };
    const profile = (await callTool("get_hand_profile", {}, deps(bare)))
      .structuredContent as Record<string, unknown>;
    const rec = (await callTool("recommend", {}, deps(bare)))
      .structuredContent as Record<string, unknown>;
    for (const sc of [profile, rec]) {
      expect(sc.handType).toBeNull();
      expect(sc.handTypeKicker).toBeNull();
      expect(sc.handTypeNote).toBeNull();
    }
  });

  it("tells the model the label follows the grip", () => {
    const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
    const gripOf = (name: string) =>
      (
        tool(name).inputSchema.properties as Record<
          string,
          { description?: string }
        >
      ).grip!.description!;
    expect(tool("get_hand_profile").description).toContain(
      "適合你的滑鼠型（依握法推算",
    );
    expect(tool("get_hand_profile").description).not.toContain("手型分級");
    expect(tool("recommend").description).toContain("換握法");
    expect(gripOf("recommend")).toContain("換握法");
    expect(gripOf("check_fit")).not.toContain("換握法");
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
        scan: {
          url: `${ORIGIN}/scan/easy`,
          signInFirst: true,
          signIn: SCAN_SIGN_IN_FIRST,
        },
      });
    }
  });

  it("start_scan says to sign in with the same Google account first (Pencil AU-5), in text, fields and steps", async () => {
    const r = await callTool("start_scan", {}, deps(null));
    expect(r.isError).toBe(false);
    const sc = r.structuredContent as {
      url: string;
      signInFirst: boolean;
      signIn: string;
      signInUrl: string;
      steps: string[];
    };
    expect(sc.url).toBe(`${ORIGIN}/scan/easy`);
    expect(sc.signInFirst).toBe(true);
    expect(sc.signIn).toContain("同一個 Google 帳號登入 Palmate");
    // /scan/easy has no sign-in entry: the sign-in page is 「我的檔案」.
    expect(sc.signInUrl).toBe(`${ORIGIN}/account`);
    expect(sc.steps[0]).toContain("「我的檔案」");
    expect(sc.steps[0]).toContain("同一個 Google 帳號登入");
    expect(r.content[0]!.text).toContain("同一個 Google 帳號登入");
    // Hard rule 2: the new fields carry no numbers.
    expect(numbersIn(sc)).toEqual([]);
    const tool = TOOLS.find((t) => t.name === "start_scan")!;
    expect(tool.description).toContain("同一個 Google 帳號登入");
  });

  // Review 2026-12-13: every key the tools send about the person must be on
  // the consent list (oauth.ts canRead) and in privacy 三.9. Adding a key here
  // means updating both, then this list.
  // 2026-12-14: `handTypeKicker` and `handTypeNote` are constant copy (the
  // same words for everyone, nothing about the person), and `watchOutLevels`
  // is part of the 「理由」 privacy 三.9 already lists (a strong / mild word
  // per watch-out), so neither the consent list nor the privacy text changes.
  // 2026-12-15: `researchHint` is constant copy; `typedNote` is null unless the
  // person typed sizes in this very call, and then only repeats them (nothing
  // read from the account). Whether privacy 三.9 should mention typed sizes
  // is left to Kirby (build notes). `measurementsNote` (option A, 2026-12-15)
  // is constant copy (or null), nothing about the person.
  it("tool output keys are the reviewed set (consent list and privacy 三.9 cover them)", async () => {
    const profile = (await callTool("get_hand_profile", {}, deps()))
      .structuredContent;
    expect(Object.keys(profile).sort()).toEqual(
      [
        "daysSinceScan",
        "grip",
        "hand",
        "handType",
        "handTypeKicker",
        "handTypeNote",
        "hasProfile",
        "measurementsMm",
        "measurementsNote",
        "note",
        "scanUrl",
        "scannedOn",
        "suggestRescan",
        "typedByHand",
      ].sort(),
    );
    const rec = (await callTool("recommend", {}, deps())).structuredContent as {
      items: Record<string, unknown>[];
    };
    expect(Object.keys(rec).sort()).toEqual(
      [
        "gripUsed",
        "handType",
        "handTypeKicker",
        "handTypeNote",
        "items",
        "note",
        "reminder",
        "researchHint",
        "scoresHiddenNote",
        "typedNote",
      ].sort(),
    );
    expect(Object.keys(rec.items[0]!).sort()).toEqual(
      [
        "band",
        "bandKey",
        "connectivity",
        "image",
        "meaning",
        "name",
        "page",
        "sameShell",
        "watchOut",
        "watchOutKeys",
        "watchOutLevels",
        "why",
        "whyKeys",
      ].sort(),
    );
  });

  it("passes the grip to the loader", async () => {
    const loadHand = vi.fn(async () => record);
    await callTool("recommend", { grip: "palm" }, { ...deps(), loadHand });
    expect(loadHand).toHaveBeenCalledWith({ gripStyle: "palm" });
  });

  describe("report_outcome (storage, 2026-12-15 candidate)", () => {
    const SCAN_ID = "5f0c6f7e-1c2d-4b8a-9d3e-2a1b0c9d8e7f";
    const withScan = { ...record, scanId: SCAN_ID } satisfies HandRecord;
    const saving = (
      result: Awaited<ReturnType<NonNullable<PassportDeps["saveOutcome"]>>> = {
        status: "saved",
        calibration: "saved",
      },
    ) => vi.fn(async () => result);

    it("without a store (legacy route): nothing is saved, says so, never reads the hand", async () => {
      const loadHand = vi.fn(async () => withScan);
      const r = await callTool(
        "report_outcome",
        { mouse: "G703", outcome: "kept", comfort: 4 },
        { ...deps(), loadHand },
      );
      expect(r.isError).toBe(false);
      expect(r.structuredContent).toMatchObject({
        received: true,
        stored: false,
        outcome: "留著",
      });
      expect(r.structuredContent.message).toContain("沒有存下來");
      // Retrying never helps there: it says to reconnect, not "try later".
      expect(r.structuredContent.message).toContain("重新連接");
      expect(r.structuredContent.message).not.toContain("稍後");
      expect(loadHand).not.toHaveBeenCalled();
    });

    it("OAuth token without passport:report: nothing is saved, it says to disconnect and reconnect, never reads the hand", async () => {
      const loadHand = vi.fn(async () => withScan);
      const r = await callTool(
        "report_outcome",
        { mouse: "G703", outcome: "kept", comfort: 4 },
        { ...deps(), loadHand, reportNeedsReconnect: true },
      );
      expect(r.isError).toBe(false);
      expect(r.structuredContent).toMatchObject({
        received: true,
        stored: false,
        outcome: "留著",
      });
      expect(r.structuredContent.message).toContain("沒有存下來");
      // Disconnecting on 我的檔案 is what removes the old grant (there is no
      // revocation endpoint), so the advice names that page.
      expect(r.structuredContent.message).toContain("我的檔案");
      expect(r.structuredContent.message).toContain("中斷");
      expect(r.structuredContent.message).toContain("重新連接");
      expect(r.structuredContent.message).not.toContain("舊的連接方式");
      expect(loadHand).not.toHaveBeenCalled();
    });

    it("saves against the latest scan with the resolved slug, the feel and the rest", async () => {
      const saveOutcome = saving();
      const r = await callTool(
        "report_outcome",
        {
          mouse: "G703",
          outcome: "kept",
          comfort: 4,
          length: 1,
          width: 0,
          height: -1,
          grip: "palm",
          note: "  按鍵很好按  ",
        },
        { ...deps(withScan), saveOutcome },
      );
      expect(saveOutcome).toHaveBeenCalledWith(SCAN_ID, "logitech-g703", {
        outcome: "kept",
        comfort: 4,
        grip: "palm",
        note: "按鍵很好按",
        feel: { length: 1, width: 0, height: -1 },
      });
      expect(r.structuredContent).toMatchObject({
        received: true,
        stored: true,
        mouse: "Logitech G703 Lightspeed",
        outcome: "留著",
      });
      expect(r.structuredContent.message).toContain("「我的檔案」");
      expect(r.structuredContent.calibrationNote).toContain("微調");
    });

    it("never echoes a number (no comfort, no score)", async () => {
      const r = await callTool(
        "report_outcome",
        { mouse: "G703", outcome: "kept", comfort: 4, length: 1 },
        { ...deps(withScan), saveOutcome: saving() },
      );
      expect(numbersIn(r.structuredContent)).toEqual([]);
    });

    it("left-out fields are not sent as empty answers", async () => {
      const saveOutcome = saving({ status: "saved", calibration: "no_feel" });
      const r = await callTool(
        "report_outcome",
        { mouse: "G703", outcome: "did_not_buy", note: "   " },
        { ...deps(withScan), saveOutcome },
      );
      expect(saveOutcome).toHaveBeenCalledWith(SCAN_ID, "logitech-g703", {
        outcome: "did_not_buy",
        feel: {},
      });
      expect(r.structuredContent.calibrationNote).toBeNull();
    });

    it("says why the feel did not count when it did not", async () => {
      for (const [calibration, words] of [
        ["needs_survey", "要先在結果頁填問卷"],
        ["partial_feel", "三項"],
        ["no_comfort", "舒適度"],
        ["too_many", "上限"],
        ["failed", "稍後"],
        ["failed", "問卷區"],
      ] as const) {
        const r = await callTool(
          "report_outcome",
          { mouse: "G703", outcome: "kept", length: 0 },
          {
            ...deps(withScan),
            saveOutcome: saving({ status: "saved", calibration }),
          },
        );
        expect(r.structuredContent.stored).toBe(true);
        expect(r.structuredContent.calibrationNote).toContain(words);
        // Nothing is written in these cases, comfort included.
        if (calibration !== "no_comfort") {
          expect(r.structuredContent.calibrationNote).toContain(
            "舒適度和長寬高的感覺",
          );
        }
      }
    });

    it("a written rating: a replaced one says so, a low comfort never promises fine-tuning", async () => {
      const noteOf = async (
        calibration:
          "saved" | "saved_untuned" | "replaced" | "replaced_untuned",
      ) => {
        const r = await callTool(
          "report_outcome",
          { mouse: "G703", outcome: "returned", comfort: 2 },
          {
            ...deps(withScan),
            saveOutcome: saving({ status: "saved", calibration }),
          },
        );
        expect(numbersIn(r.structuredContent)).toEqual([]);
        return r.structuredContent.calibrationNote as string;
      };
      expect(await noteOf("saved")).toContain("微調");
      expect(await noteOf("saved")).not.toContain("取代");
      for (const untuned of ["saved_untuned", "replaced_untuned"] as const) {
        const note = await noteOf(untuned);
        expect(note).toContain("不用來微調");
        expect(note).not.toContain("之後會用來微調");
      }
      expect(await noteOf("replaced")).toContain("取代");
      expect(await noteOf("replaced_untuned")).toContain("取代");
    });

    it("an unknown name: nothing saved, similar names back", async () => {
      const saveOutcome = saving();
      const r = await callTool(
        "report_outcome",
        { mouse: "G704 Lightspeed", outcome: "kept" },
        { ...deps(withScan), saveOutcome },
      );
      expect(saveOutcome).not.toHaveBeenCalled();
      expect(r.structuredContent).toMatchObject({ stored: false });
      expect(r.structuredContent.didYouMean).toContain(
        "Logitech G703 Lightspeed",
      );
    });

    it("an ambiguous name: nothing saved, the candidates back", async () => {
      const saveOutcome = saving();
      const r = await callTool(
        "report_outcome",
        { mouse: "Logitech G", outcome: "kept" },
        { ...deps(withScan), saveOutcome },
      );
      expect(saveOutcome).not.toHaveBeenCalled();
      expect(r.structuredContent.stored).toBe(false);
      expect(r.structuredContent.message).toContain("哪一支");
      expect(
        (r.structuredContent.didYouMean as string[]).length,
      ).toBeGreaterThan(1);
    });

    it("no scan (or no scan id): nothing saved, the scan link back", async () => {
      for (const hand of [null, record]) {
        const saveOutcome = saving();
        const r = await callTool(
          "report_outcome",
          { mouse: "G703", outcome: "kept" },
          { ...deps(hand), saveOutcome },
        );
        expect(saveOutcome).not.toHaveBeenCalled();
        expect(r.structuredContent.stored).toBe(false);
        expect(r.structuredContent.scan).toBeDefined();
      }
    });

    it("before the migration: a soft answer, not an error", async () => {
      const r = await callTool(
        "report_outcome",
        { mouse: "G703", outcome: "kept" },
        {
          ...deps(withScan),
          saveOutcome: saving({ status: "unavailable" }),
        },
      );
      expect(r.isError).toBe(false);
      expect(r.structuredContent).toMatchObject({ stored: false });
      expect(r.structuredContent.message).toContain("還不能存檔");
    });

    it("refuses a feel outside -1/0/1, a comfort outside 1-5 and a note with contact details", async () => {
      for (const args of [
        { mouse: "G703", outcome: "kept", length: 2 },
        { mouse: "G703", outcome: "kept", comfort: 6 },
        { mouse: "G703", outcome: "kept", note: "mail me a@b.co" },
        { mouse: "G703", outcome: "maybe" },
      ]) {
        const saveOutcome = saving();
        const r = await callTool("report_outcome", args, {
          ...deps(withScan),
          saveOutcome,
        });
        expect(r.isError).toBe(true);
        expect(saveOutcome).not.toHaveBeenCalled();
      }
    });

    it("is described as saving, and annotated as a non-destructive write", () => {
      const tool = TOOLS.find((t) => t.name === "report_outcome")!;
      expect(tool.description).not.toContain("不會存檔");
      expect(tool.description).toContain("「我的檔案」");
      expect(tool.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      });
      expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(
        [
          "comfort",
          "grip",
          "height",
          "length",
          "mouse",
          "note",
          "outcome",
          "width",
        ].sort(),
      );
    });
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
        { jsonrpc: "2.0", id: 2, method: "prompts/list" },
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
          method: "prompts/list",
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

describe("MCP Apps card (protocol)", () => {
  const rpc = (method: string, params?: Record<string, unknown>) =>
    handleMessage({ jsonrpc: "2.0", id: 1, method, params }, deps());

  it("initialize declares tools and resources", async () => {
    expect(await rpc("initialize", {})).toMatchObject({
      result: {
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
        },
      },
    });
  });

  it("four tools point at the card (new and flat keys); report_outcome does not", () => {
    const withCard = TOOLS.filter((t) => "_meta" in t).map((t) => t.name);
    expect(withCard).toEqual([
      "get_hand_profile",
      "recommend",
      "check_fit",
      "start_scan",
    ]);
    for (const t of TOOLS) {
      if (!("_meta" in t)) continue;
      expect(t._meta).toEqual({
        ui: { resourceUri: PASSPORT_CARD_URI, visibility: ["model", "app"] },
        "ui/resourceUri": PASSPORT_CARD_URI,
      });
    }
  });

  it("resources/list and resources/templates/list", async () => {
    expect(await rpc("resources/list")).toMatchObject({
      result: {
        resources: [
          {
            uri: PASSPORT_CARD_URI,
            name: "passport_card",
            mimeType: "text/html;profile=mcp-app",
          },
        ],
      },
    });
    expect(CARD_RESOURCE.mimeType).toBe(PASSPORT_CARD_MIME);
    expect(await rpc("resources/templates/list")).toMatchObject({
      result: { resourceTemplates: [] },
    });
  });

  it("resources/read: mcp-app HTML with the fixed origin in resourceDomains", async () => {
    const read = async (d: PassportDeps) =>
      (await handleMessage(
        {
          jsonrpc: "2.0",
          id: 4,
          method: "resources/read",
          params: { uri: PASSPORT_CARD_URI },
        },
        d,
      )) as {
        result: {
          contents: {
            uri: string;
            mimeType: string;
            text: string;
            _meta: {
              ui: {
                csp: { resourceDomains: string[] };
                prefersBorder: boolean;
              };
            };
          }[];
        };
      };
    const withIssuer = await read({ ...deps(), assetOrigin: ASSET });
    const item = withIssuer.result.contents[0]!;
    expect(item.uri).toBe(PASSPORT_CARD_URI);
    expect(item.mimeType).toBe("text/html;profile=mcp-app");
    expect(item.text.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(item._meta.ui.csp.resourceDomains).toEqual([ASSET]);
    expect(item._meta.ui.prefersBorder).toBe(false);
    expect(item.text).toContain(JSON.stringify(`${ASSET}`));
    // Legacy route (no assetOrigin): SITE_URL, never the request's origin.
    const legacy = await read(deps());
    expect(legacy.result.contents[0]!._meta.ui.csp.resourceDomains).toEqual([
      SITE_URL,
    ]);
    expect(legacy.result.contents[0]!.text).not.toContain(ORIGIN);
    expect(assetOriginOf({})).toBe(SITE_URL);
  });

  it("resources/read: unknown uri is -32002, missing uri -32602", async () => {
    expect(
      await rpc("resources/read", { uri: "ui://passport/other.html" }),
    ).toMatchObject({ error: { code: RESOURCE_NOT_FOUND } });
    expect(RESOURCE_NOT_FOUND).toBe(-32002);
    expect(await rpc("resources/read", {})).toMatchObject({
      error: { code: -32602 },
    });
  });

  it("tool results keep their text fallback next to structured content", async () => {
    const r = await callTool(
      "recommend",
      {},
      { ...deps(), assetOrigin: ASSET },
    );
    expect(r.content[0]!.type).toBe("text");
    expect(JSON.parse(r.content[0]!.text)).toEqual(r.structuredContent);
    const items = (r.structuredContent as { items: { image: string | null }[] })
      .items;
    expect(items[0]!.image).toBe(
      `${ASSET}/images/mice/razer-deathadder-v3-pro.webp`,
    );
    const p = await callTool("get_hand_profile", {}, deps());
    expect(p.structuredContent).toMatchObject({
      scanUrl: `${ORIGIN}/scan/easy`,
    });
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
