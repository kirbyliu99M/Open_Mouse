/**
 * The hand-passport OAuth rows outside the grant store, on a real Postgres
 * (PGlite with the repo's migrations; candidate, 未拍板, spec 3.8–3.9):
 *  - "Delete everything" removes every `mcp-` row of that user and nothing else;
 *  - the 90-day purge removes them in the same statement as the account;
 *  - the expiry cron sweep removes expired `mcp-` rows and orphans (no user);
 *  - a successful tools/call stamps `last_active_at` with a 24 h throttle.
 * `verification_tokens` has no foreign key to `users`, so without these
 * statements the rows would outlive the account.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("server-only", () => ({}));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

import { recordAssistantActivity } from "../../src/server/account/activity";
import {
  deleteUserAccounts,
  type PurgeDb,
} from "../../src/server/account/purge";
import type { AccountRepo } from "../../src/server/account/repo";
import { handleExpireSessions } from "../../src/server/scans/expire-cron";
import {
  codeIdentifier,
  grantIdentifier,
  usedIdentifier,
} from "../../src/server/passport-mcp/oauth/grant-store";
import {
  MCP_ROW_KINDS,
  deleteExpiredMcpRows,
} from "../../src/server/passport-mcp/oauth/user-rows";
import type { GrantDb } from "../../src/server/passport-mcp/oauth/drizzle-grant-store";
import { createPgliteSurveyWorld } from "./fixtures/survey-world";

const A = "3f1c9a52-7d1e-4c0b-9a51-2f0d6c1b8e77";
const B = "3f1c9a52-7d1e-4c0b-9a51-2f0d6c1b8e78";
/** A user id that is a prefix of A's, to prove whole-field matching. */
const A_PREFIX = "3f1c9a52-7d1e-4c0b-9a51-2f0d6c1b8e7";

let world: Awaited<ReturnType<typeof createPgliteSurveyWorld>>;
let repo: AccountRepo;

beforeAll(async () => {
  world = await createPgliteSurveyWorld();
  const { createDrizzleAccountRepo } =
    await import("../../src/server/account/drizzle-repo");
  type AccountDb = Parameters<typeof createDrizzleAccountRepo>[0];
  repo = createDrizzleAccountRepo(world.db as AccountDb);
});
afterAll(() => world.close());
beforeEach(async () => {
  await world.reset();
  await world.pg.exec(`DELETE FROM verification_tokens`);
});

async function addUser(id: string, lastActive = "now()") {
  await world.pg.query(
    `INSERT INTO users (id, email, last_active_at) VALUES ($1, $2, ${lastActive})`,
    [id, `${id}@example.test`],
  );
}

/** Every kind of OAuth row for one user, live, plus one already expired. */
async function addOAuthRows(uid: string) {
  const live = `now() + interval '1 day'`;
  for (const id of [
    codeIdentifier(uid, "jti1"),
    grantIdentifier(uid, "fam1"),
    usedIdentifier(uid, "fam1"),
  ]) {
    await world.pg.query(
      `INSERT INTO verification_tokens (identifier, token, expires) VALUES ($1, 'h', ${live})`,
      [id],
    );
  }
  await world.pg.query(
    `INSERT INTO verification_tokens (identifier, token, expires) VALUES ($1, 'old', now() - interval '1 minute')`,
    [grantIdentifier(uid, "fam0")],
  );
}

async function identifiers(): Promise<string[]> {
  const { rows } = await world.pg.query<{ identifier: string }>(
    `SELECT identifier FROM verification_tokens`,
  );
  return rows.map((r) => r.identifier).sort();
}

const mcpRowsOf = async (uid: string) =>
  (await identifiers()).filter((id) => id.split(":")[1] === uid);

/** An Auth.js-style row (Email provider) that must never be touched. */
async function addForeignRow() {
  await world.pg.query(
    `INSERT INTO verification_tokens (identifier, token, expires) VALUES ($1, 't', now() - interval '1 day')`,
    [`${A}@example.test`],
  );
}

describe("the identifier kinds", () => {
  it("are exactly the three prefixes the grant store writes", () => {
    expect(MCP_ROW_KINDS).toEqual(["mcp-code", "mcp-rt", "mcp-rt-used"]);
  });
});

describe("Delete everything (account repo)", () => {
  it("removes every OAuth row of the user, and no row of another user or of Auth.js", async () => {
    await addUser(A);
    await addUser(B);
    await addUser(A_PREFIX);
    await addOAuthRows(A);
    await addOAuthRows(B);
    await addOAuthRows(A_PREFIX);
    await addForeignRow();
    expect(await mcpRowsOf(A)).toHaveLength(4);

    await repo.deleteAllScans(A);

    expect(await mcpRowsOf(A)).toEqual([]);
    expect(await mcpRowsOf(B)).toHaveLength(4);
    expect(await mcpRowsOf(A_PREFIX)).toHaveLength(4);
    expect(await identifiers()).toContain(`${A}@example.test`);
    const { rows } = await world.pg.query(`SELECT 1 FROM users WHERE id = $1`, [
      A,
    ]);
    expect(rows).toHaveLength(0);
  });
});

describe("Delete everything: statement order (hardening 2026-12-13)", () => {
  it("deletes the users row BEFORE the mcp- rows, so a racing refresh cannot leave one behind", async () => {
    await addUser(A);
    await addOAuthRows(A);
    const { createDrizzleAccountRepo } =
      await import("../../src/server/account/drizzle-repo");
    type AccountDb = Parameters<typeof createDrizzleAccountRepo>[0];
    const inner = world.db as unknown as {
      batch: (q: PromiseLike<unknown>[]) => Promise<unknown>;
    };
    const order: string[] = [];
    const spy = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop !== "batch") return Reflect.get(target, prop, receiver);
        return async (queries: PromiseLike<unknown>[]) => {
          for (const q of queries) {
            const toSQL = (q as { toSQL?: () => { sql: string } }).toSQL;
            order.push(typeof toSQL === "function" ? toSQL.call(q).sql : "?");
          }
          return target.batch(queries);
        };
      },
    });
    await createDrizzleAccountRepo(spy as unknown as AccountDb).deleteAllScans(
      A,
    );
    const usersAt = order.findIndex((q) => /^delete from "users"/i.test(q));
    const tokensAt = order.findIndex((q) =>
      /^delete from "verification_tokens"/i.test(q),
    );
    expect(usersAt).toBeGreaterThan(-1);
    expect(tokensAt).toBe(order.length - 1);
    expect(tokensAt).toBeGreaterThan(usersAt);
    expect(await mcpRowsOf(A)).toEqual([]);
  });
});

describe("the 90-day purge", () => {
  it("deletes the account's OAuth rows in the same statement, and only for accounts it deleted", async () => {
    await addUser(A, `now() - interval '120 days'`);
    await addUser(B, `now() - interval '5 days'`);
    await addOAuthRows(A);
    await addOAuthRows(B);
    await addForeignRow();

    const deleted = await deleteUserAccounts(world.db as PurgeDb, [A, B], {
      windowDays: 90,
    });

    expect(deleted).toEqual([A]);
    expect(await mcpRowsOf(A)).toEqual([]);
    expect(await mcpRowsOf(B)).toHaveLength(4);
    expect(await identifiers()).toContain(`${A}@example.test`);
  });

  it("without a guard it deletes exactly the ids given, and their rows", async () => {
    await addUser(A);
    await addUser(B);
    await addOAuthRows(A);
    await addOAuthRows(B);
    expect(await deleteUserAccounts(world.db as PurgeDb, [B])).toEqual([B]);
    expect(await mcpRowsOf(B)).toEqual([]);
    expect(await mcpRowsOf(A)).toHaveLength(4);
  });
});

describe("the expiry cron sweep", () => {
  it("deletes expired OAuth rows only, on the database clock, and reports the count", async () => {
    await addUser(A);
    await addUser(B);
    await addOAuthRows(A);
    await addOAuthRows(B);
    await addForeignRow();

    const n = await deleteExpiredMcpRows(world.db as unknown as GrantDb);

    expect(n).toBe(2);
    expect(await mcpRowsOf(A)).toHaveLength(3);
    expect(await mcpRowsOf(B)).toHaveLength(3);
    // The expired Auth.js-style row is not ours to delete.
    expect(await identifiers()).toContain(`${A}@example.test`);
    expect(await deleteExpiredMcpRows(world.db as unknown as GrantDb)).toBe(0);
  });

  it("also deletes live orphans: rows whose user is gone (hardening 2026-12-13)", async () => {
    // What an account deletion or purge racing a refresh can leave behind.
    await addUser(A);
    await addUser(A_PREFIX);
    await addOAuthRows(A);
    await addOAuthRows(B); // B has no users row
    await addOAuthRows(A_PREFIX);
    await addForeignRow();

    const n = await deleteExpiredMcpRows(world.db as unknown as GrantDb);

    expect(n).toBe(1 + 4 + 1); // A's expired row, all of B's, A_PREFIX's expired row
    expect(await mcpRowsOf(B)).toEqual([]);
    expect(await mcpRowsOf(A)).toHaveLength(3);
    expect(await mcpRowsOf(A_PREFIX)).toHaveLength(3);
    expect(await identifiers()).toContain(`${A}@example.test`);
  });
});

describe("recordAssistantActivity (a successful tools/call)", () => {
  type ActivityDb = Parameters<typeof recordAssistantActivity>[0];
  const lastActiveAge = async (uid: string) =>
    (
      await world.pg.query<{ s: number }>(
        `SELECT extract(epoch FROM now() - last_active_at)::int AS s FROM users WHERE id = $1`,
        [uid],
      )
    ).rows[0]!.s;

  it("stamps a value older than 24 hours", async () => {
    await addUser(A, `now() - interval '3 days'`);
    await recordAssistantActivity(world.db as ActivityDb, A);
    expect(await lastActiveAge(A)).toBeLessThan(5);
  });

  it("leaves a value younger than 24 hours alone (the throttle)", async () => {
    await addUser(A, `now() - interval '23 hours'`);
    await recordAssistantActivity(world.db as ActivityDb, A);
    expect(await lastActiveAge(A)).toBeGreaterThan(22 * 3600);
  });

  it("touches no other user, and never throws", async () => {
    await addUser(A, `now() - interval '3 days'`);
    await addUser(B, `now() - interval '3 days'`);
    await recordAssistantActivity(world.db as ActivityDb, A);
    expect(await lastActiveAge(A)).toBeLessThan(5);
    expect(await lastActiveAge(B)).toBeGreaterThan(2 * 86400);
    const broken = {
      update: () => {
        throw new Error("db down");
      },
    } as unknown as ActivityDb;
    await expect(recordAssistantActivity(broken, A)).resolves.toBeUndefined();
  });
});

describe("GET /api/cron/expire-sessions wiring of the OAuth sweep", () => {
  type Deps = Parameters<typeof handleExpireSessions>[1];
  const repo = {
    deleteExpiredAnonymousSessions: async () => 1,
    deleteEndedRateLimitWindows: async () => 2,
  } as unknown as Deps["repo"];
  const request = () =>
    new Request("https://x.test/api/cron/expire-sessions", {
      headers: { authorization: "Bearer s3cret" },
    });

  it("reports the swept count next to the other sweeps", async () => {
    const res = await handleExpireSessions(request(), {
      repo,
      cronSecret: "s3cret",
      deleteExpiredOAuthRows: async () => 7,
    });
    expect(await res.json()).toEqual({
      deleted: 1,
      rateLimitsDeleted: 2,
      oauthRowsDeleted: 7,
    });
  });

  it("a failing sweep is reported as failed and does not undo the others", async () => {
    const res = await handleExpireSessions(request(), {
      repo,
      cronSecret: "s3cret",
      deleteExpiredOAuthRows: async () => {
        throw new Error("db down");
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deleted: 1,
      rateLimitsDeleted: 2,
      oauthRowsDeleted: "failed",
    });
  });

  it("without the dependency the response is unchanged, and a bad bearer runs nothing", async () => {
    const res = await handleExpireSessions(request(), {
      repo,
      cronSecret: "s3cret",
    });
    expect(await res.json()).toEqual({ deleted: 1, rateLimitsDeleted: 2 });
    let ran = false;
    const denied = await handleExpireSessions(request(), {
      repo,
      cronSecret: "other",
      deleteExpiredOAuthRows: async () => {
        ran = true;
        return 0;
      },
    });
    expect(denied.status).toBe(401);
    expect(ran).toBe(false);
  });
});
