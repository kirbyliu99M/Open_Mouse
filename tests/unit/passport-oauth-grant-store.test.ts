/**
 * `createDrizzleGrantStore` against a real Postgres (PGlite) with the repo's
 * migrations: the code-redeem CTE (consume + user check + insert in one
 * statement), the refresh rotation with the 60 s replay grace, revocation,
 * and prefix deletes that cannot reach another user's rows. Candidate, 未拍板.
 */
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

vi.mock("server-only", () => ({}));

import {
  createDrizzleGrantStore,
  redeemCodeSql,
  rotateRefreshSql,
  type GrantDb,
} from "../../src/server/passport-mcp/oauth/drizzle-grant-store";
import {
  codeIdentifier,
  grantIdentifier,
  usedIdentifier,
  userRowPrefixes,
  type GrantStore,
} from "../../src/server/passport-mcp/oauth/grant-store";
import { migratedDatabase } from "./fixtures/pglite";

const A = "3f1c9a52-7d1e-4c0b-9a51-2f0d6c1b8e77";
const B = "3f1c9a52-7d1e-4c0b-9a51-2f0d6c1b8e78";
const FAM = "f".repeat(22);
const JTI = "j".repeat(22);
const later = (s: number) => new Date(Date.now() + s * 1000);

let pg: PGlite;
let store: GrantStore;

async function identifiers(): Promise<string[]> {
  const { rows } = await pg.query<{ identifier: string }>(
    `SELECT identifier FROM verification_tokens`,
  );
  // Sorted in JS: the database collation orders '-' and ':' differently.
  return rows.map((r) => r.identifier).sort();
}

async function reset() {
  await pg.exec(`DELETE FROM verification_tokens`);
}

beforeAll(async () => {
  const db = await migratedDatabase();
  pg = db.pg;
  store = createDrizzleGrantStore(db.db as unknown as GrantDb);
  await pg.query(
    `INSERT INTO users (id, email) VALUES ($1, 'a@x'), ($2, 'b@x')`,
    [A, B],
  );
});

describe("drizzle grant store (PGlite)", () => {
  it("redeems a code once: consumes it, inserts the grant; a second redeem is a replay", async () => {
    await reset();
    await store.saveCode({
      uid: A,
      jti: JTI,
      codeHash: "ch",
      expires: later(130),
    });
    const input = {
      uid: A,
      jti: JTI,
      codeHash: "ch",
      fam: FAM,
      grantHash: "rt1",
      grantExpires: later(3600),
    };
    expect(await store.redeemCode(input)).toBe("ok");
    expect(await identifiers()).toEqual([grantIdentifier(A, FAM)]);
    expect(await store.redeemCode(input)).toBe("replayed");
    expect(await store.checkAccess(A, FAM)).toEqual({
      userExists: true,
      grantActive: true,
    });
  });

  it("refuses a wrong hash, an expired code row, and a missing user", async () => {
    await reset();
    await store.saveCode({
      uid: A,
      jti: JTI,
      codeHash: "ch",
      expires: later(130),
    });
    const base = {
      uid: A,
      jti: JTI,
      fam: FAM,
      grantHash: "rt1",
      grantExpires: later(3600),
    };
    expect(await store.redeemCode({ ...base, codeHash: "other" })).toBe(
      "replayed",
    );
    await pg.query(
      `UPDATE verification_tokens SET expires = now() - interval '1 second'`,
    );
    expect(await store.redeemCode({ ...base, codeHash: "ch" })).toBe(
      "replayed",
    );

    await reset();
    const ghost = "00000000-0000-0000-0000-000000000000";
    await store.saveCode({
      uid: ghost,
      jti: JTI,
      codeHash: "ch",
      expires: later(130),
    });
    expect(
      await store.redeemCode({ ...base, uid: ghost, codeHash: "ch" }),
    ).toBe("no_user");
    expect(await identifiers()).toEqual([]); // consumed, no grant
  });

  it("rotates a refresh token, writes a 60 s used-row, and the old token is then a grace replay", async () => {
    await reset();
    await store.saveCode({
      uid: A,
      jti: JTI,
      codeHash: "ch",
      expires: later(130),
    });
    await store.redeemCode({
      uid: A,
      jti: JTI,
      codeHash: "ch",
      fam: FAM,
      grantHash: "rt1",
      grantExpires: later(3600),
    });
    expect(
      await store.rotateRefresh({
        uid: A,
        fam: FAM,
        oldHash: "rt1",
        newHash: "rt2",
        newExpires: later(86400),
      }),
    ).toBe("ok");
    expect(await identifiers()).toEqual(
      [grantIdentifier(A, FAM), usedIdentifier(A, FAM)].sort(),
    );
    const { rows } = await pg.query<{ secs: number }>(
      `SELECT extract(epoch FROM expires - now())::int AS secs FROM verification_tokens WHERE identifier = $1`,
      [usedIdentifier(A, FAM)],
    );
    expect(rows[0]!.secs).toBeGreaterThan(55);
    expect(rows[0]!.secs).toBeLessThanOrEqual(60);

    expect(
      await store.rotateRefresh({
        uid: A,
        fam: FAM,
        oldHash: "rt1",
        newHash: "rt3",
        newExpires: later(86400),
      }),
    ).toBe("grace_replay");
    // The family is untouched: rt2 still rotates.
    expect(
      await store.rotateRefresh({
        uid: A,
        fam: FAM,
        oldHash: "rt2",
        newHash: "rt4",
        newExpires: later(86400),
      }),
    ).toBe("ok");
  });

  it("outside the grace window a replay is a plain replay", async () => {
    await reset();
    await pg.query(
      `INSERT INTO verification_tokens VALUES ($1, 'rt2', now() + interval '1 day'), ($2, 'rt1', now() - interval '1 second')`,
      [grantIdentifier(A, FAM), usedIdentifier(A, FAM)],
    );
    expect(
      await store.rotateRefresh({
        uid: A,
        fam: FAM,
        oldHash: "rt1",
        newHash: "x",
        newExpires: later(86400),
      }),
    ).toBe("replay");
    expect(
      await store.rotateRefresh({
        uid: A,
        fam: FAM,
        oldHash: "never-issued",
        newHash: "x",
        newExpires: later(86400),
      }),
    ).toBe("replay");
    await store.revokeFamily(A, FAM);
    expect(await identifiers()).toEqual([]);
  });

  it("does not rotate an expired grant, and reports a deleted user", async () => {
    await reset();
    await pg.query(
      `INSERT INTO verification_tokens VALUES ($1, 'rt1', now() - interval '1 second')`,
      [grantIdentifier(A, FAM)],
    );
    expect(
      await store.rotateRefresh({
        uid: A,
        fam: FAM,
        oldHash: "rt1",
        newHash: "x",
        newExpires: later(86400),
      }),
    ).toBe("replay");
    await reset();
    const ghost = "00000000-0000-0000-0000-000000000000";
    await pg.query(
      `INSERT INTO verification_tokens VALUES ($1, 'rt1', now() + interval '1 day')`,
      [grantIdentifier(ghost, FAM)],
    );
    expect(
      await store.rotateRefresh({
        uid: ghost,
        fam: FAM,
        oldHash: "rt1",
        newHash: "x",
        newExpires: later(86400),
      }),
    ).toBe("no_user");
    // Nothing rotated, no used-row; the orphan goes with the cron's sweep.
    expect(await identifiers()).toEqual([grantIdentifier(ghost, FAM)]);
  });

  it("rotates the grant row in place (one row, new hash); a revoke after it leaves nothing (hardening)", async () => {
    await reset();
    await pg.query(
      `INSERT INTO verification_tokens VALUES ($1, 'rt1', now() + interval '1 day')`,
      [grantIdentifier(A, FAM)],
    );
    expect(
      await store.rotateRefresh({
        uid: A,
        fam: FAM,
        oldHash: "rt1",
        newHash: "rt2",
        newExpires: later(86400),
      }),
    ).toBe("ok");
    const { rows } = await pg.query<{ token: string }>(
      `SELECT token FROM verification_tokens WHERE identifier = $1`,
      [grantIdentifier(A, FAM)],
    );
    expect(rows.map((r) => r.token)).toEqual(["rt2"]);
    // A revoke right after (what 「中斷連接」 does) leaves nothing usable.
    await store.revokeFamily(A, FAM);
    expect(await store.checkAccess(A, FAM)).toEqual({
      userExists: true,
      grantActive: false,
    });
    expect(await identifiers()).toEqual([]);
  });

  it("checkAccess reads the user and the live grant in one query", async () => {
    await reset();
    expect(await store.checkAccess(A, FAM)).toEqual({
      userExists: true,
      grantActive: false,
    });
    await pg.query(
      `INSERT INTO verification_tokens VALUES ($1, 'rt1', now() - interval '1 second')`,
      [grantIdentifier(A, FAM)],
    );
    expect(await store.checkAccess(A, FAM)).toEqual({
      userExists: true,
      grantActive: false,
    });
    expect(
      await store.checkAccess("00000000-0000-0000-0000-000000000000", FAM),
    ).toEqual({
      userExists: false,
      grantActive: false,
    });
  });

  it("revokeAllForUser removes every mcp- row of that user only; countActiveGrants counts live grants", async () => {
    await reset();
    const fam2 = "g".repeat(22);
    await pg.query(
      `INSERT INTO verification_tokens VALUES
        ($1, 'c', now() + interval '1 minute'),
        ($2, 'r', now() + interval '1 day'),
        ($3, 'r', now() + interval '1 day'),
        ($4, 'u', now() + interval '1 minute'),
        ($5, 'r', now() + interval '1 day'),
        ($6, 'r', now() - interval '1 day'),
        ('someone@example.com', 'authjs', now() + interval '1 day')`,
      [
        codeIdentifier(A, JTI),
        grantIdentifier(A, FAM),
        grantIdentifier(A, fam2),
        usedIdentifier(A, FAM),
        grantIdentifier(B, FAM),
        grantIdentifier(B, fam2),
      ],
    );
    expect(await store.countActiveGrants(A)).toBe(2);
    expect(await store.countActiveGrants(B)).toBe(1);
    await store.revokeAllForUser(A);
    const left = await identifiers();
    expect(
      left.filter((id) => userRowPrefixes(A).some((p) => id.startsWith(p))),
    ).toEqual([]);
    expect(left).toEqual(
      [
        grantIdentifier(B, FAM),
        grantIdentifier(B, fam2),
        "someone@example.com",
      ].sort(),
    );
    expect(await store.countActiveGrants(A)).toBe(0);
  });

  it("refuses ids that could break the identifier format", async () => {
    await expect(store.revokeAllForUser("a:b")).rejects.toThrow();
    await expect(store.revokeAllForUser("%")).rejects.toThrow();
    await expect(store.checkAccess(A, "x:y")).rejects.toThrow();
  });
});

describe("grant store SQL shape", () => {
  const dialect = new PgDialect();

  it("redeem is one statement: DELETE the code, check users, INSERT the grant", () => {
    const q = dialect.sqlToQuery(
      redeemCodeSql({
        codeId: "c",
        codeHash: "h",
        uid: A,
        grantId: "g",
        grantHash: "gh",
        grantExpires: new Date(0),
      }),
    );
    const s = q.sql.replace(/\s+/g, " ");
    expect(s).toMatch(/^ ?WITH consumed AS \( DELETE FROM verification_tokens/);
    // The user row is key-share locked, so an account deletion either waits
    // for this statement or makes it see no user (hardening 2026-12-13).
    expect(s).toMatch(/SELECT id FROM users WHERE id = \$\d+ FOR KEY SHARE/);
    expect(s).toContain("SELECT EXISTS (SELECT 1 FROM lock_user) AS ok");
    expect(s).toContain(
      "INSERT INTO verification_tokens (identifier, token, expires)",
    );
    expect(s).toContain("FROM consumed, u WHERE u.ok");
    expect(s).toContain("expires > now()");
    expect(s.match(/;/g)).toBeNull();
  });

  it("rotate is one statement: UPDATE in place, the used-row insert and the grace check", () => {
    const q = dialect.sqlToQuery(
      rotateRefreshSql({
        grantId: "g",
        usedId: "u",
        uid: A,
        oldHash: "o",
        newHash: "n",
        newExpires: new Date(0),
      }),
    );
    const s = q.sql.replace(/\s+/g, " ");
    // In place, never DELETE + INSERT of the grant row (hardening
    // 2026-12-13): a concurrent revoke's DELETE then re-checks the updated
    // row and removes it instead of missing a freshly inserted one.
    expect(s).toMatch(
      /old AS \( UPDATE verification_tokens SET token = \$\d+, expires = \$\d+::timestamptz WHERE identifier = \$\d+ AND token = \$\d+ AND expires > now\(\)/,
    );
    expect(s).not.toMatch(/DELETE FROM verification_tokens/);
    expect(s.match(/INSERT INTO verification_tokens/g)).toHaveLength(1); // the used-row only
    expect(s).toMatch(/SELECT id FROM users WHERE id = \$\d+ FOR KEY SHARE/);
    expect(s).toContain("now() + make_interval(secs => $");
    expect(s).toContain("ON CONFLICT (identifier, token) DO UPDATE");
    expect(s).toContain("AS in_grace");
    expect(q.params).toContain(60);
    expect(s.match(/;/g)).toBeNull();
  });
});
