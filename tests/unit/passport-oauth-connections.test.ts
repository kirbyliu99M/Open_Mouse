/**
 * 「已連接的 AI 助理」 on the account page (spec 3.7, 7.3; Pencil AU-6;
 * candidate, 未拍板): listing a person's live hand-passport connections and
 * disconnecting one or all, against a real Postgres (PGlite with the repo's
 * migrations), plus the pure parts and the copy.
 */
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
vi.mock("server-only", () => ({}));

import {
  MAX_LISTED_CONNECTIONS,
  assistantLabel,
  disconnectAssistants,
  listConnectedAssistants,
  parseDisconnectTarget,
} from "../../src/server/passport-mcp/oauth/connections";
import {
  createDrizzleGrantStore,
  type GrantDb,
} from "../../src/server/passport-mcp/oauth/drizzle-grant-store";
import {
  codeIdentifier,
  familyCanReport,
  familyIssuedAt,
  grantIdentifier,
  makeFamilyId,
  usedIdentifier,
  type GrantStore,
} from "../../src/server/passport-mcp/oauth/grant-store";
import * as accountCopy from "../../src/lib/copy/account";
import * as legal from "../../src/lib/copy/legal";
import { migratedDatabase } from "./fixtures/pglite";

const A = "3f1c9a52-7d1e-4c0b-9a51-2f0d6c1b8e77";
const B = "3f1c9a52-7d1e-4c0b-9a51-2f0d6c1b8e78";
/** A user id that is a prefix of A's: its rows must never show up for A. */
const A_PREFIX = "3f1c9a52-7d1e-4c0b-9a51-2f0d6c1b8e7";
const FAM1 = "famOne_aaaaaaaaaaaaaaaa";
const FAM2 = "famTwo_bbbbbbbbbbbbbbbb";

let pg: PGlite;
let db: GrantDb;
let store: GrantStore;

async function addRow(identifier: string, expires: string) {
  await pg.query(
    `INSERT INTO verification_tokens (identifier, token, expires) VALUES ($1, 'h', ${expires})`,
    [identifier],
  );
}

async function identifiers(): Promise<string[]> {
  const { rows } = await pg.query<{ identifier: string }>(
    `SELECT identifier FROM verification_tokens`,
  );
  return rows.map((r) => r.identifier).sort();
}

const LIVE = `now() + interval '10 days'`;
const LATER = `now() + interval '14 days'`;
const PAST = `now() - interval '1 minute'`;

beforeAll(async () => {
  const migrated = await migratedDatabase();
  pg = migrated.pg;
  db = migrated.db as unknown as GrantDb;
  store = createDrizzleGrantStore(db);
});

beforeEach(async () => {
  await pg.exec(`DELETE FROM verification_tokens`);
  // A: two live families, one expired family, a replay-grace row and a code.
  await addRow(grantIdentifier(A, FAM1), LIVE);
  await addRow(grantIdentifier(A, FAM2), LATER);
  await addRow(grantIdentifier(A, "famOld"), PAST);
  await addRow(usedIdentifier(A, FAM1), LIVE);
  await addRow(codeIdentifier(A, "jtiPending"), LIVE);
  // Other people.
  await addRow(grantIdentifier(B, "famB"), LIVE);
  await addRow(grantIdentifier(A_PREFIX, "famP"), LIVE);
  // An Auth.js-style row that is not ours.
  await addRow(`${A}`, LIVE);
});

describe("listConnectedAssistants", () => {
  it("lists only the person's live grant rows, latest expiry first, labelled Claude", async () => {
    const list = await listConnectedAssistants(db, A);
    expect(list.map((c) => c.family)).toEqual([FAM2, FAM1]);
    for (const c of list) {
      expect(c.label).toBe("Claude");
      expect(c.expiresAt).toBeInstanceOf(Date);
      expect(c.expiresAt.getTime()).toBeGreaterThan(Date.now());
      // Older-format ids carry no time: the page falls back to 有效到.
      expect(c.connectedAt).toBeNull();
      // ... and no passport:report: read only (2026-12-15).
      expect(c.canReport).toBe(false);
    }
  });

  it("reads the connection time from a timed family id (hardening 2026-12-13)", async () => {
    const at = 1_797_000_000; // 2026-12-11T14:40:00Z
    const fam = makeFamilyId(at, "j".repeat(22));
    await addRow(grantIdentifier(A, fam), `now() + interval '20 days'`);
    const list = await listConnectedAssistants(db, A);
    expect(list[0]).toMatchObject({ family: fam });
    expect(list[0]!.connectedAt).toEqual(new Date(at * 1000));
    expect(list[0]!.canReport).toBe(false);
    // And it can be disconnected by that id.
    expect(parseDisconnectTarget(fam)).toEqual({ kind: "family", family: fam });
    await disconnectAssistants(store, A, { kind: "family", family: fam });
    expect(await identifiers()).not.toContain(grantIdentifier(A, fam));
  });

  it("is empty for a person with no connection, and never reaches a prefix-sharing id", async () => {
    await pg.query(`DELETE FROM verification_tokens WHERE identifier = $1`, [
      grantIdentifier(A_PREFIX, "famP"),
    ]);
    const fresh = "3f1c9a52-7d1e-4c0b-9a51-2f0d6c1b8e70";
    expect(await listConnectedAssistants(db, fresh)).toEqual([]);
    const prefix = await listConnectedAssistants(db, A_PREFIX);
    expect(prefix).toEqual([]);
  });

  it(`stops at ${MAX_LISTED_CONNECTIONS} rows`, async () => {
    for (let i = 0; i < MAX_LISTED_CONNECTIONS + 3; i++) {
      await addRow(grantIdentifier(B, `fam${String(i)}`), LIVE);
    }
    const list = await listConnectedAssistants(db, B);
    expect(list).toHaveLength(MAX_LISTED_CONNECTIONS);
  });

  it("refuses an unsafe user id before any SQL runs", async () => {
    await expect(listConnectedAssistants(db, "a:b")).rejects.toThrow();
    await expect(listConnectedAssistants(db, "%")).rejects.toThrow();
  });
});

describe("disconnectAssistants on the real store", () => {
  it("one family: removes its grant and replay rows, keeps the person's other connection and everyone else's", async () => {
    await disconnectAssistants(store, A, { kind: "family", family: FAM1 });
    const left = await identifiers();
    expect(left).not.toContain(grantIdentifier(A, FAM1));
    expect(left).not.toContain(usedIdentifier(A, FAM1));
    expect(left).toContain(grantIdentifier(A, FAM2));
    expect(left).toContain(grantIdentifier(B, "famB"));
    expect(left).toContain(grantIdentifier(A_PREFIX, "famP"));
    const access = await store.checkAccess(A, FAM1);
    expect(access.grantActive).toBe(false);
    expect((await store.checkAccess(A, FAM2)).grantActive).toBe(true);
  });

  it("all: removes every mcp- row of the person and nothing else", async () => {
    await disconnectAssistants(store, A, { kind: "all" });
    const left = await identifiers();
    expect(left.filter((id) => id.includes(`:${A}:`))).toEqual([]);
    expect(left).toEqual(
      [A, grantIdentifier(A_PREFIX, "famP"), grantIdentifier(B, "famB")].sort(),
    );
  });

  it("a family id of someone else's row only ever names the caller's own row", async () => {
    // B's family id, submitted by A: the identifier built is A's, so B keeps it.
    await disconnectAssistants(store, A, { kind: "family", family: "famB" });
    expect(await identifiers()).toContain(grantIdentifier(B, "famB"));
  });
});

describe("disconnectAssistants routing (fake store)", () => {
  it("calls revokeFamily for one family and revokeAllForUser for all", async () => {
    const calls: string[] = [];
    const fake = {
      revokeFamily: async (uid: string, fam: string) => {
        calls.push(`family ${uid} ${fam}`);
      },
      revokeAllForUser: async (uid: string) => {
        calls.push(`all ${uid}`);
      },
    };
    await disconnectAssistants(fake, A, { kind: "family", family: FAM1 });
    await disconnectAssistants(fake, A, { kind: "all" });
    expect(calls).toEqual([`family ${A} ${FAM1}`, `all ${A}`]);
  });

  it("passes a store error on, so the action can report it", async () => {
    const failing = {
      revokeFamily: () => Promise.reject(new Error("db down")),
      revokeAllForUser: () => Promise.reject(new Error("db down")),
    };
    await expect(
      disconnectAssistants(failing, A, { kind: "all" }),
    ).rejects.toThrow();
  });
});

describe("parseDisconnectTarget", () => {
  it("accepts 'all' and a base64url family id", () => {
    expect(parseDisconnectTarget("all")).toEqual({ kind: "all" });
    expect(parseDisconnectTarget(FAM1)).toEqual({
      kind: "family",
      family: FAM1,
    });
  });

  it.each([
    ["empty", ""],
    ["separator", "fam:1"],
    ["LIKE wildcard", "fam%"],
    ["space", "fam 1"],
    ["too long", "a".repeat(129)],
    ["not a string", null],
    ["a File-like object", { name: "x" }],
  ])("rejects %s", (_name, value) => {
    expect(parseDisconnectTarget(value)).toBeNull();
  });
});

describe("family ids with a time (makeFamilyId / familyIssuedAt)", () => {
  it("round-trips the seconds and keeps the id safe for identifiers", () => {
    const jti = "Ab_-".repeat(5) + "xy";
    const fam = makeFamilyId(1_797_000_000, jti);
    expect(fam).toMatch(/^[0-9a-z]+\.[A-Za-z0-9_-]{22}$/);
    expect(familyIssuedAt(fam)).toEqual(new Date(1_797_000_000_000));
    expect(grantIdentifier(A, fam)).toBe(`mcp-rt:${A}:${fam}`);
  });

  it("is null for a bare jti, junk, or an implausible time", () => {
    expect(familyIssuedAt("f".repeat(22))).toBeNull();
    expect(familyIssuedAt(FAM1)).toBeNull();
    expect(familyIssuedAt(`1.${"f".repeat(22)}`)).toBeNull(); // 1970
    expect(familyIssuedAt(`ZZ.${"f".repeat(22)}`)).toBeNull();
    expect(familyIssuedAt(`abc.${"f".repeat(21)}`)).toBeNull();
    expect(() => makeFamilyId(-1, "f".repeat(22))).toThrow();
    expect(() => makeFamilyId(1.5, "f".repeat(22))).toThrow();
    expect(() => makeFamilyId(1_797_000_000, "a:b")).toThrow();
  });
});

describe("family ids that can report (passport:report, 2026-12-15)", () => {
  const jti = "Ab_-".repeat(5) + "xy";

  it("marks the family with .w; time still reads; the id stays identifier-safe", () => {
    const fam = makeFamilyId(1_797_000_000, jti, true);
    expect(fam.endsWith(".w")).toBe(true);
    expect(familyCanReport(fam)).toBe(true);
    expect(familyIssuedAt(fam)).toEqual(new Date(1_797_000_000_000));
    expect(grantIdentifier(A, fam)).toBe(`mcp-rt:${A}:${fam}`);
    expect(parseDisconnectTarget(fam)).toEqual({ kind: "family", family: fam });
  });

  it("every older id is read only", () => {
    expect(familyCanReport(makeFamilyId(1_797_000_000, jti))).toBe(false);
    expect(familyCanReport(jti)).toBe(false);
    expect(familyCanReport(`${jti}.w`)).toBe(false); // no time: not ours
    expect(familyCanReport(`abc.${jti}.x`)).toBe(false);
  });

  it("listConnectedAssistants reports which connection can save", async () => {
    const full = makeFamilyId(1_797_100_000, "k".repeat(22), true);
    const old = makeFamilyId(1_797_000_000, "m".repeat(22));
    await addRow(grantIdentifier(A, full), `now() + interval '30 days'`);
    await addRow(grantIdentifier(A, old), `now() + interval '29 days'`);
    const list = await listConnectedAssistants(db, A);
    const byFam = new Map(list.map((c) => [c.family, c.canReport]));
    expect(byFam.get(full)).toBe(true);
    expect(byFam.get(old)).toBe(false);
  });
});

describe("assistantLabel", () => {
  it("is Claude for today's accepted clients", () => {
    expect(assistantLabel()).toBe("Claude");
  });

  it("is null when the accepted clients name more than one product", () => {
    expect(
      assistantLabel({ x: { label: "Claude" }, y: { label: "Other" } }, []),
    ).toBeNull();
    expect(
      assistantLabel({ x: { label: "Claude" } }, ["https://example.com/cb"]),
    ).toBeNull();
    expect(
      assistantLabel({ x: { label: "Claude" } }, [
        "https://claude.ai/api/mcp/auth_callback",
      ]),
    ).toBe("Claude");
  });
});

describe("the copy (candidate, 未拍板)", () => {
  const KEYS = [
    "assistantsHeading",
    "assistantFallbackName",
    "disconnect",
    "disconnecting",
    "disconnectAll",
    "assistantsEmpty",
    "assistantsReadError",
    "disconnectError",
    "assistantsSignOutNote",
  ] as const;

  it("has no digits of its own: dates come in as an argument", () => {
    for (const copy of [accountCopy.zhTW, accountCopy.en]) {
      for (const key of KEYS) expect(copy[key], key).not.toMatch(/[0-9０-９]/);
      expect(copy.assistantActiveUntil("D")).not.toMatch(/[0-9０-９]/);
      expect(copy.assistantConnectedOn("D")).not.toMatch(/[0-9０-９]/);
      expect(copy.assistantConnectedOn("12/13")).toContain("12/13");
      expect(copy.disconnectLabel("N", "D")).not.toMatch(/[0-9０-９]/);
      expect(copy.assistantActiveUntil("12/28")).toContain("12/28");
      expect(copy.disconnectLabel("Claude", "12/28")).toContain("Claude");
    }
  });

  it("zh-TW uses 中斷連接 (Pencil AU-6) and says signing out does not disconnect", () => {
    const zh = accountCopy.zhTW;
    expect(zh.assistantsHeading).toBe("已連接的 AI 助理");
    expect(zh.disconnect).toBe("中斷連接");
    expect(zh.assistantsSignOutNote).toContain("登出網站不會中斷");
    expect(accountCopy.en.assistantsSignOutNote).toMatch(
      /Signing out .* does not disconnect/,
    );
  });

  it("the policy draft names hash, expiry, connection time and account ID (red-team #14) in both languages", () => {
    const zh = JSON.stringify(legal.zhTW.privacySections);
    const en = JSON.stringify(legal.en.privacySections);
    expect(zh).toContain(
      "雜湊值、效期、連接時間、是否允許存回報和你的帳號編號",
    );
    expect(en).toContain(
      "a hash of the connection code, its expiry, when you connected, whether it may save reports, and your account ID",
    );
    // 三.9 lists everything the tools send (present.ts), in step in both languages.
    const zh39 = legal.zhTW.privacySections[2]!.paragraphs.at(-1)!;
    for (const fact of [
      "手型",
      "手長和掌寬",
      "左右手",
      "握法",
      "掃描日期",
      "自己輸入",
      "滑鼠建議",
    ]) {
      expect(zh39, fact).toContain(fact);
    }
    const en39 = legal.en.privacySections[2]!.paragraphs.at(-1)!;
    for (const fact of [
      "hand type",
      "hand length and palm width",
      "which hand",
      "grip",
      "scan date",
      "typed the sizes in",
      "mouse picks",
    ]) {
      expect(en39, fact).toContain(fact);
    }
    // The 一 and 五 exception, and 三.4's "use through an assistant counts".
    expect(zh.match(/你自己要求傳給你連接的 AI 助理的資料除外/g)).toHaveLength(
      2,
    );
    expect(en.match(/except what you yourself ask us to send/g)).toHaveLength(
      2,
    );
    expect(zh).toContain("透過你連接的 AI 助理讀取資料也算使用");
    // Section 三 / 3 grew by one item, in both languages.
    const three = (c: legal.LegalCopy) => c.privacySections[2]!.paragraphs;
    // The item title is what the consent page's legal line names
    // (oauth.ts legalAfter: 第三節第 9 項「連接 AI 助理」).
    expect(three(legal.zhTW).at(-1)).toMatch(/^9\. 連接 AI 助理（/);
    expect(three(legal.en).at(-1)).toMatch(/^3\.9 Connecting an AI assistant /);
  });
});
