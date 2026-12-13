/**
 * The hand-passport OAuth rows in `verification_tokens`, seen from outside the
 * grant store (spec 3.8–3.9; candidate, 未拍板). That table has no foreign key
 * to `users`, so nothing cascades: account deletion, the 90-day purge and the
 * expiry cron delete these rows themselves, with the conditions below.
 *
 * Every row we write is `<kind>:<uid>:<id>` with kind one of
 * `mcp-code`, `mcp-rt`, `mcp-rt-used` (`./grant-store.ts`). A row belongs to a
 * user when the first `:`-separated field is one of those kinds and the second
 * field is the user id. `split_part` compares whole fields, so no user id can
 * act as a LIKE wildcard, and one user's id can never match a prefix of
 * another's. Auth.js rows (the Email provider is off) never start with `mcp-`.
 */
import { sql, type SQL } from "drizzle-orm";
import { users, verificationTokens } from "../../../db/schema";
import { CODE_PREFIX, GRANT_PREFIX, USED_PREFIX } from "./grant-store";
import type { GrantDb } from "./drizzle-grant-store";

/** `mcp-code`, `mcp-rt`, `mcp-rt-used`: the identifier kinds we own. */
export const MCP_ROW_KINDS: readonly string[] = [
  CODE_PREFIX,
  GRANT_PREFIX,
  USED_PREFIX,
].map((p) => p.slice(0, -1));

function kindIn(identifier: SQL): SQL {
  return sql`split_part(${identifier}, ':', 1) IN (${sql.join(
    MCP_ROW_KINDS.map((k) => sql`${k}`),
    sql`, `,
  )})`;
}

const IDENTIFIER = sql`${verificationTokens.identifier}`;

/**
 * WHERE condition on `verification_tokens`: every OAuth row of one user
 * (codes, grants, replay-grace rows). For `db.delete(verificationTokens)`.
 */
export function mcpRowsOfUser(userId: string): SQL {
  return sql`(${kindIn(IDENTIFIER)} AND split_part(${IDENTIFIER}, ':', 2) = ${userId})`;
}

/**
 * WHERE condition: every OAuth row whose user id is produced by `userIds`, a
 * subquery returning one text column (the purge's deleted ids).
 */
export function mcpRowsOfUsersIn(userIds: SQL): SQL {
  return sql`(${kindIn(IDENTIFIER)} AND split_part(${IDENTIFIER}, ':', 2) IN (${userIds}))`;
}

/**
 * The cron's sweep (spec 3.8): OAuth rows whose expiry has passed, on the
 * database clock, AND orphans: rows whose user no longer exists (hardening
 * 2026-12-13, candidate). An account deletion or the 90-day purge that runs
 * while a code redemption or refresh commits can leave such a row behind (the
 * purge's single statement cannot see a row committed after its snapshot).
 * Orphans can never be used (`checkAccess` needs the user, and user ids are
 * random UUIDs, never reused), and this sweep removes them at the next run
 * instead of when they expire.
 */
export function expiredMcpRowsSql(): SQL {
  return sql`WITH swept AS (
      DELETE FROM ${verificationTokens}
       WHERE ${kindIn(IDENTIFIER)}
         AND (${verificationTokens.expires} < now()
              OR NOT EXISTS (
                SELECT 1 FROM ${users}
                 WHERE ${users.id} = split_part(${IDENTIFIER}, ':', 2)))
      RETURNING 1 AS one
    )
    SELECT count(*)::int AS n FROM swept`;
}

/** Runs the sweep (expired rows and orphans) and returns how many rows it deleted. */
export async function deleteExpiredMcpRows(db: GrantDb): Promise<number> {
  const result = (await db.execute(expiredMcpRowsSql())) as unknown as {
    rows: { n: unknown }[];
  };
  return Number(result.rows[0]?.n ?? 0);
}
