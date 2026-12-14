import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { mice, passportOutcomes } from "../../db/schema";
import type { PassportOutcomeRepo } from "./outcomes";

type Db = ReturnType<typeof getDb>;

/**
 * The real `PassportOutcomeRepo` over the Neon HTTP driver (candidate,
 * 未拍板 2026-12-15). One statement per call; nothing is logged.
 *
 * `insert` is one `INSERT ... SELECT`: it writes only when the slug is a
 * catalogue mouse AND the scan belongs to the user (a scan of their own
 * session), so a wrong id from a caller cannot attach a report to someone
 * else's scan. Which of the two failed is told apart with one more read only
 * when nothing was written.
 */
export function createDrizzlePassportOutcomeRepo(
  db: Db = getDb(),
): PassportOutcomeRepo {
  return {
    async insert(row) {
      const inserted = await db.execute<{ id: string }>(sql`
        INSERT INTO passport_outcomes
          (user_id, scan_id, mouse_id, outcome, comfort, grip, note, source)
        SELECT ${row.userId}, s.id, m.id, ${row.outcome},
               ${row.comfort}::smallint, ${row.grip}::grip_style,
               ${row.note}, 'connector'
          FROM mice m, scans s
          JOIN scan_sessions ss ON ss.id = s.session_id
         WHERE m.slug = ${row.mouseSlug}
           AND s.id = ${row.scanId}::uuid
           AND ss.user_id = ${row.userId}
        RETURNING id`);
      if (rowsOf(inserted).length > 0) return "stored";
      const known = await db
        .select({ id: mice.id })
        .from(mice)
        .where(eq(mice.slug, row.mouseSlug))
        .limit(1);
      return known.length === 0 ? "unknown_mouse" : "scan_gone";
    },

    async listForUser(userId) {
      const rows = await db
        .select({
          id: passportOutcomes.id,
          brand: mice.brand,
          model: mice.model,
          outcome: passportOutcomes.outcome,
          comfort: passportOutcomes.comfort,
          grip: passportOutcomes.grip,
          note: passportOutcomes.note,
          createdAt: passportOutcomes.createdAt,
        })
        .from(passportOutcomes)
        .innerJoin(mice, eq(mice.id, passportOutcomes.mouseId))
        .where(eq(passportOutcomes.userId, userId))
        .orderBy(desc(passportOutcomes.createdAt), desc(passportOutcomes.id));
      return rows.map((r) => ({
        id: r.id,
        mouseName: `${r.brand} ${r.model}`,
        outcome: r.outcome,
        comfort: r.comfort,
        grip: r.grip,
        note: r.note,
        createdAt: r.createdAt,
      }));
    },

    async deleteForUser(userId, id) {
      const deleted = await db
        .delete(passportOutcomes)
        .where(
          and(eq(passportOutcomes.id, id), eq(passportOutcomes.userId, userId)),
        )
        .returning({ id: passportOutcomes.id });
      return deleted.length > 0;
    },
  };
}

/** neon-http's `execute` answers `{ rows }`; PGlite's drizzle does too. */
function rowsOf<T>(result: unknown): T[] {
  const rows = (result as { rows?: T[] }).rows;
  return Array.isArray(rows) ? rows : [];
}
