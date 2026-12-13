/**
 * `GrantStore` over Auth.js's `verification_tokens` table (spec 4.7 option a,
 * decisions 2026-12-13: no migration; candidate, 未拍板). Nothing else in
 * `src/` reads or writes this table and the Email provider is off, so the
 * `mcp-` identifiers cannot collide with Auth.js rows.
 *
 * neon-http has no interactive transaction, so every state change that must
 * be atomic is ONE statement (a data-modifying CTE): Postgres runs all of its
 * parts on one snapshot, atomically.
 *
 * Every time comparison uses the database clock (`now()`); the application
 * clock only decides the `expires` values it writes. Prefixes are matched
 * with `left(identifier, n) = prefix`, not LIKE, so no id can act as a
 * wildcard.
 *
 * Known cost (spec 4.7): `verification_tokens` has no foreign key to users,
 * so account deletion, the 90-day purge and the expiry cron must delete these
 * rows themselves (spec 3.8–3.9, a later stage; `userRowPrefixes`).
 */
import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "../../../db/client";
import {
  REPLAY_GRACE_S,
  codeIdentifier,
  grantIdentifier,
  usedIdentifier,
  userRowPrefixes,
  type GrantStore,
  type RedeemOutcome,
  type RotateOutcome,
} from "./grant-store";

/** neon-http in production, PGlite in tests: both return `{ rows }`. */
export type GrantDb = Pick<ReturnType<typeof getDb>, "execute">;

type Row = Record<string, unknown>;

async function rows(
  db: GrantDb,
  query: ReturnType<typeof sql>,
): Promise<Row[]> {
  const result = (await db.execute(query)) as unknown as { rows: Row[] };
  return result.rows;
}

function int(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function bool(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

/** The SQL of `redeemCode`, exported so a test can lock its shape. */
export function redeemCodeSql(input: {
  codeId: string;
  codeHash: string;
  uid: string;
  grantId: string;
  grantHash: string;
  grantExpires: Date;
}) {
  return sql`
    WITH consumed AS (
      DELETE FROM verification_tokens
       WHERE identifier = ${input.codeId}
         AND token = ${input.codeHash}
         AND expires > now()
      RETURNING 1 AS one
    ), lock_user AS (
      SELECT id FROM users WHERE id = ${input.uid} FOR KEY SHARE
    ), u AS (
      SELECT EXISTS (SELECT 1 FROM lock_user) AS ok
    ), ins AS (
      INSERT INTO verification_tokens (identifier, token, expires)
      SELECT ${input.grantId}, ${input.grantHash}, ${input.grantExpires.toISOString()}::timestamptz
        FROM consumed, u
       WHERE u.ok
      RETURNING 1 AS one
    )
    SELECT (SELECT count(*)::int FROM consumed) AS consumed,
           (SELECT ok FROM u) AS user_ok,
           (SELECT count(*)::int FROM ins) AS inserted`;
}

/**
 * The SQL of `rotateRefresh` (decisions #3 grace CTE), exported for a shape
 * test.
 *
 * The grant row is rotated IN PLACE with one UPDATE, never DELETE + INSERT
 * (hardening 2026-12-13, candidate). Under READ COMMITTED a concurrent
 * 「中斷連接」 DELETE that meets this row while we hold its lock waits, then
 * re-checks its WHERE against the UPDATED row (EvalPlanQual) and deletes it.
 * With DELETE + INSERT it would skip the deleted old row and never see the
 * freshly inserted one, leaving the family alive after the person
 * disconnected. Two refreshes with the same token: the second UPDATE re-checks
 * `token = old` on the new version, matches nothing, and falls through to the
 * grace look-up exactly as before.
 *
 * `FOR KEY SHARE` on the user row: an account deletion that has already
 * deleted the user makes this statement wait and then see no user (no
 * rotation); one that comes after waits for us, and its later DELETE of the
 * `mcp-` rows sees the rotated row.
 */
export function rotateRefreshSql(input: {
  grantId: string;
  usedId: string;
  uid: string;
  oldHash: string;
  newHash: string;
  newExpires: Date;
}) {
  return sql`
    WITH lock_user AS (
      SELECT id FROM users WHERE id = ${input.uid} FOR KEY SHARE
    ), u AS (
      SELECT EXISTS (SELECT 1 FROM lock_user) AS ok
    ), old AS (
      UPDATE verification_tokens
         SET token = ${input.newHash},
             expires = ${input.newExpires.toISOString()}::timestamptz
       WHERE identifier = ${input.grantId}
         AND token = ${input.oldHash}
         AND expires > now()
         AND (SELECT ok FROM u)
      RETURNING identifier
    ), used AS (
      INSERT INTO verification_tokens (identifier, token, expires)
      SELECT ${input.usedId}, ${input.oldHash}, now() + make_interval(secs => ${REPLAY_GRACE_S})
        FROM old
      ON CONFLICT (identifier, token) DO UPDATE SET expires = EXCLUDED.expires
      RETURNING 1 AS one
    ), grace AS (
      SELECT EXISTS (
        SELECT 1 FROM verification_tokens
         WHERE identifier = ${input.usedId}
           AND token = ${input.oldHash}
           AND expires > now()
      ) AS hit
    )
    SELECT (SELECT count(*)::int FROM old) AS rotated,
           (SELECT ok FROM u) AS user_ok,
           (SELECT count(*)::int FROM used) AS used_written,
           (SELECT hit FROM grace) AS in_grace`;
}

export function createDrizzleGrantStore(db: GrantDb = getDb()): GrantStore {
  return {
    async saveCode({ uid, jti, codeHash, expires }) {
      await db.execute(sql`
        INSERT INTO verification_tokens (identifier, token, expires)
        VALUES (${codeIdentifier(uid, jti)}, ${codeHash}, ${expires.toISOString()}::timestamptz)`);
    },

    async redeemCode(input): Promise<RedeemOutcome> {
      const [row] = await rows(
        db,
        redeemCodeSql({
          codeId: codeIdentifier(input.uid, input.jti),
          codeHash: input.codeHash,
          uid: input.uid,
          grantId: grantIdentifier(input.uid, input.fam),
          grantHash: input.grantHash,
          grantExpires: input.grantExpires,
        }),
      );
      if (!row || int(row.consumed) !== 1) return "replayed";
      if (!bool(row.user_ok) || int(row.inserted) !== 1) return "no_user";
      return "ok";
    },

    async rotateRefresh(input): Promise<RotateOutcome> {
      const [row] = await rows(
        db,
        rotateRefreshSql({
          grantId: grantIdentifier(input.uid, input.fam),
          usedId: usedIdentifier(input.uid, input.fam),
          uid: input.uid,
          oldHash: input.oldHash,
          newHash: input.newHash,
          newExpires: input.newExpires,
        }),
      );
      if (!row) return "replay";
      // The account is gone: nothing was rotated, and nothing is revoked
      // either; the rows go with the account deletion or the cron's orphan
      // sweep (`./user-rows.ts`).
      if (!bool(row.user_ok)) return "no_user";
      if (int(row.rotated) !== 1) {
        if (bool(row.in_grace)) return "grace_replay";
        // Two refreshes with the same token at once (Claude refreshes early
        // and on a 401): this statement's UPDATE waited for the other one's
        // row lock, but its `grace` read used the snapshot from before that
        // commit. A fresh statement sees the other request's used-row.
        const [again] = await rows(
          db,
          sql`
            SELECT EXISTS (
              SELECT 1 FROM verification_tokens
               WHERE identifier = ${usedIdentifier(input.uid, input.fam)}
                 AND token = ${input.oldHash}
                 AND expires > now()
            ) AS hit`,
        );
        return bool(again?.hit) ? "grace_replay" : "replay";
      }
      return "ok";
    },

    async revokeFamily(uid, fam) {
      await db.execute(sql`
        DELETE FROM verification_tokens
         WHERE identifier IN (${grantIdentifier(uid, fam)}, ${usedIdentifier(uid, fam)})`);
    },

    async revokeAllForUser(uid) {
      const [a, b, c] = userRowPrefixes(uid);
      await db.execute(sql`
        DELETE FROM verification_tokens
         WHERE left(identifier, ${a.length}) = ${a}
            OR left(identifier, ${b.length}) = ${b}
            OR left(identifier, ${c.length}) = ${c}`);
    },

    async countActiveGrants(uid) {
      const [, grantPrefix] = userRowPrefixes(uid);
      const [row] = await rows(
        db,
        sql`
          SELECT count(*)::int AS n FROM verification_tokens
           WHERE left(identifier, ${grantPrefix.length}) = ${grantPrefix}
             AND expires > now()`,
      );
      return int(row?.n);
    },

    async checkAccess(sub, fam) {
      const [row] = await rows(
        db,
        sql`
          SELECT EXISTS (SELECT 1 FROM users WHERE id = ${sub}) AS u,
                 EXISTS (SELECT 1 FROM verification_tokens
                          WHERE identifier = ${grantIdentifier(sub, fam)}
                            AND expires > now()) AS g`,
      );
      return { userExists: bool(row?.u), grantActive: bool(row?.g) };
    },
  };
}
