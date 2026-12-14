/**
 * The account page's 「已連接的 AI 助理」 (spec 3.7, 7.3; Pencil AU-6;
 * decisions 2026-12-13: per-family disconnect, no migration; candidate,
 * 未拍板): which hand-passport connections a person has, and taking one or all
 * of them away.
 *
 * A connection is one live grant row `mcp-rt:<uid>:<fam>` (`./grant-store.ts`).
 * That row holds only a token hash and an expiry, so:
 *  - when the connection was made is read from the family id itself
 *    (`<base36 seconds>.<jti>`, `makeFamilyId`, hardening 2026-12-13): no
 *    migration. A family id without a time (older format) shows the grant's
 *    expiry instead, which is exact: an access token stops working then;
 *  - which client made it is NOT stored. Every client we accept today names Claude (the
 *    CIMD snapshot, and the DCR redirect allowlist is claude.ai only), so the
 *    label is derived from that list; if the list ever names two products,
 *    the label becomes null and the page shows a generic name.
 *
 * Every id that goes into SQL passes `assertSafeIdPart` (via
 * `userRowPrefixes` / `grantIdentifier`), and the user id always comes from
 * the signed-in session, never from the form: a forged family id can only
 * ever name one of the person's own rows.
 */
import { sql } from "drizzle-orm";
import { CIMD_CLIENTS, REDIRECT_ALLOWLIST, clientLabel } from "./clients";
import type { GrantDb } from "./drizzle-grant-store";
import {
  SAFE_ID_PART,
  assertSafeIdPart,
  familyCanReport,
  familyIssuedAt,
  userRowPrefixes,
  type GrantStore,
} from "./grant-store";

/** At most this many connections are listed; more is a sign of a loop, not a person. */
export const MAX_LISTED_CONNECTIONS = 20;

export interface ConnectedAssistant {
  /** The family id (the grant row's third field). The disconnect form posts it back. */
  family: string;
  /** "Claude", or null when the accepted clients name more than one product. */
  label: string | null;
  /** When the grant row expires (database value). */
  expiresAt: Date;
  /** When the connection was made, from the family id; null for an older id. */
  connectedAt: Date | null;
  /**
   * Whether the connection was granted `passport:report`, from the family id
   * (`.w`, 2026-12-15, candidate). false for every connection made before:
   * 「我的檔案」 marks it 「只能讀取」 so the person knows to reconnect.
   */
  canReport: boolean;
}

/**
 * The one product name every accepted client maps to, or null. Derived, not
 * stored: grant rows do not record the client.
 */
export function assistantLabel(
  cimd: Readonly<Record<string, { label: string }>> = CIMD_CLIENTS,
  redirectAllowlist: readonly string[] = REDIRECT_ALLOWLIST,
): string | null {
  const labels = new Set<string>([
    ...Object.values(cimd).map((c) => c.label),
    ...redirectAllowlist.map((u) => clientLabel(new URL(u).host)),
  ]);
  return labels.size === 1 ? [...labels][0]! : null;
}

/**
 * The live grant rows of one user, newest expiry first. `left(identifier, n)
 * = 'mcp-rt:<uid>:'` cannot match `mcp-rt-used:` rows (the eighth character
 * differs) or another user's rows (the prefix ends with ':').
 */
export function listConnectionsSql(uid: string) {
  const [, grantPrefix] = userRowPrefixes(uid);
  return sql`
    SELECT split_part(identifier, ':', 3) AS family, expires
      FROM verification_tokens
     WHERE left(identifier, ${grantPrefix.length}) = ${grantPrefix}
       AND expires > now()
     ORDER BY expires DESC
     LIMIT ${MAX_LISTED_CONNECTIONS}`;
}

function toDate(value: unknown): Date | null {
  const date =
    value instanceof Date ? value : new Date(String(value ?? "invalid"));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Reads the person's connections. Throws on a database error; the page shows a fallback. */
export async function listConnectedAssistants(
  db: GrantDb,
  uid: string,
): Promise<ConnectedAssistant[]> {
  const result = (await db.execute(listConnectionsSql(uid))) as unknown as {
    rows: Record<string, unknown>[];
  };
  const label = assistantLabel();
  const out: ConnectedAssistant[] = [];
  for (const row of result.rows) {
    const family = typeof row.family === "string" ? row.family : "";
    const expiresAt = toDate(row.expires);
    if (!SAFE_ID_PART.test(family) || expiresAt === null) continue;
    out.push({
      family,
      label,
      expiresAt,
      connectedAt: familyIssuedAt(family),
      canReport: familyCanReport(family),
    });
  }
  return out;
}

export type DisconnectTarget =
  { kind: "family"; family: string } | { kind: "all" };

/** The form's `target` field: "all", or one family id. Anything else is null. */
export function parseDisconnectTarget(value: unknown): DisconnectTarget | null {
  if (value === "all") return { kind: "all" };
  if (typeof value !== "string") return null;
  try {
    assertSafeIdPart(value, "family");
  } catch {
    return null;
  }
  return { kind: "family", family: value };
}

/**
 * Deletes one family's rows (grant and replay-grace rows) or every
 * hand-passport row of the user (codes too). The next MCP request with that
 * family's access token answers 401 (`checkAccess`).
 */
export async function disconnectAssistants(
  store: Pick<GrantStore, "revokeFamily" | "revokeAllForUser">,
  uid: string,
  target: DisconnectTarget,
): Promise<void> {
  if (target.kind === "all") await store.revokeAllForUser(uid);
  else await store.revokeFamily(uid, target.family);
}
