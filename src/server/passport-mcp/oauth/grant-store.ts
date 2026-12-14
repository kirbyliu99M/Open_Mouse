/**
 * Where one-time codes and refresh-token grants live (spec 4.7, decisions
 * 2026-12-13 #3, red-team 4 and 9d; candidate, 未拍板). The production
 * implementation is `./drizzle-grant-store.ts` over `verification_tokens` (no
 * migration); swapping in a dedicated table later only replaces that file.
 *
 * Rows (identifier → token, expires):
 *  - `mcp-code:<uid>:<jti>`      → sha256(code), exp + 10 s
 *  - `mcp-rt:<uid>:<fam>`        → sha256(current refresh token), its exp.
 *                                  The grant: an access token is valid only
 *                                  while this row exists and is unexpired.
 *  - `mcp-rt-used:<uid>:<fam>`   → sha256(a rotated-out refresh token),
 *                                  now() + 60 s: the replay grace window.
 *
 * Every time comparison uses the DATABASE clock (`now()`). Every method fails
 * by throwing; callers fail closed.
 */

export const CODE_PREFIX = "mcp-code:";
export const GRANT_PREFIX = "mcp-rt:";
export const USED_PREFIX = "mcp-rt-used:";
/** Seconds a rotated-out refresh token is recognised as a benign retry. */
export const REPLAY_GRACE_S = 60;

/** Outcome of redeeming a code: one statement consumes, checks the user and inserts the grant. */
export type RedeemOutcome = "ok" | "replayed" | "no_user";

/**
 * Outcome of a refresh rotation:
 *  - ok: old row replaced by the new hash, used-row written
 *  - grace_replay: the old token was rotated out < 60 s ago; refuse, keep the family
 *  - replay: unknown or long-rotated token; the caller revokes the family
 *  - no_user: the account is gone
 */
export type RotateOutcome = "ok" | "grace_replay" | "replay" | "no_user";

export interface GrantStore {
  saveCode(input: {
    uid: string;
    jti: string;
    codeHash: string;
    expires: Date;
  }): Promise<void>;
  redeemCode(input: {
    uid: string;
    jti: string;
    codeHash: string;
    fam: string;
    grantHash: string;
    grantExpires: Date;
  }): Promise<RedeemOutcome>;
  rotateRefresh(input: {
    uid: string;
    fam: string;
    oldHash: string;
    newHash: string;
    newExpires: Date;
  }): Promise<RotateOutcome>;
  /** Deletes the family's grant and used rows. */
  revokeFamily(uid: string, fam: string): Promise<void>;
  /** Every code, grant and used row of the user (帳號頁「中斷連接」). */
  revokeAllForUser(uid: string): Promise<void>;
  countActiveGrants(uid: string): Promise<number>;
  /** One query: does the user exist, and is this family's grant row live? */
  checkAccess(
    sub: string,
    fam: string,
  ): Promise<{ userExists: boolean; grantActive: boolean }>;
}

/**
 * An id we put inside an identifier. ':' is the separator, so it may not
 * appear; users.id is a UUID, jti is base64url and a family id is
 * `<base36 seconds>.<jti>`, so real values pass. '.' is not a LIKE wildcard,
 * and every prefix match uses `left()` or `split_part()` anyway.
 */
export const SAFE_ID_PART = /^[A-Za-z0-9._-]{1,128}$/;

export function assertSafeIdPart(value: string, what: string): void {
  if (!SAFE_ID_PART.test(value)) {
    throw new Error(`unsafe ${what}`);
  }
}

/** Marks a family whose grant includes `passport:report` (`makeFamilyId`). */
export const REPORT_FAMILY_SUFFIX = ".w";

/**
 * A family id that carries when the connection was made (hardening
 * 2026-12-13, candidate; Pencil AU-6 「連接時間」 without a migration):
 * `<issued-at seconds in base36>.<code jti>`. Built from the CODE (its iat and
 * jti), not from the redemption clock, so a replayed code names the same
 * family and its revocation still finds the grant. The code is redeemed
 * within its 130 s life, so the time is the moment of consent ± 2 minutes.
 *
 * `canReport` (2026-12-15, candidate, 未拍板): a family whose code carried
 * `passport:report` gets the suffix `.w`, so 「我的檔案」 can tell a connection
 * that saves reports from a read-only one without a migration. Display only:
 * what a call may do is decided by the access token's `sc`, never by this
 * suffix. Same code, same suffix, so a replayed code still names the family.
 */
export function makeFamilyId(
  issuedAtS: number,
  jti: string,
  canReport = false,
): string {
  if (!Number.isSafeInteger(issuedAtS) || issuedAtS < 0) {
    throw new Error("bad family time");
  }
  const fam = `${issuedAtS.toString(36)}.${jti}${canReport ? REPORT_FAMILY_SUFFIX : ""}`;
  assertSafeIdPart(fam, "fam");
  return fam;
}

const FAMILY_ID = /^([0-9a-z]{1,10})\.[A-Za-z0-9_-]{22}(\.w)?$/;

/**
 * Whether the family was granted `passport:report`, read from its id. An
 * older id (bare jti, or time + jti without the suffix) is read-only.
 */
export function familyCanReport(fam: string): boolean {
  const m = FAMILY_ID.exec(fam);
  return m !== null && m[2] === REPORT_FAMILY_SUFFIX;
}

/** 2020-01-01: anything earlier is not a time we wrote. */
const FAMILY_EPOCH_MIN_S = 1_577_836_800;

/**
 * When the family was started, or null for an id without a time (an older
 * family id is a bare jti) or with an implausible one. The account page then
 * shows the grant's expiry instead.
 */
export function familyIssuedAt(fam: string): Date | null {
  const m = FAMILY_ID.exec(fam);
  if (!m) return null;
  const s = parseInt(m[1]!, 36);
  if (!Number.isSafeInteger(s) || s < FAMILY_EPOCH_MIN_S) return null;
  const d = new Date(s * 1000);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function codeIdentifier(uid: string, jti: string): string {
  assertSafeIdPart(uid, "uid");
  assertSafeIdPart(jti, "jti");
  return `${CODE_PREFIX}${uid}:${jti}`;
}

export function grantIdentifier(uid: string, fam: string): string {
  assertSafeIdPart(uid, "uid");
  assertSafeIdPart(fam, "fam");
  return `${GRANT_PREFIX}${uid}:${fam}`;
}

export function usedIdentifier(uid: string, fam: string): string {
  assertSafeIdPart(uid, "uid");
  assertSafeIdPart(fam, "fam");
  return `${USED_PREFIX}${uid}:${fam}`;
}

/**
 * The identifier prefixes of every row a user owns. Account deletion and the
 * 90-day purge (spec 3.9, a later stage) must delete all three.
 */
export function userRowPrefixes(uid: string): [string, string, string] {
  assertSafeIdPart(uid, "uid");
  return [
    `${CODE_PREFIX}${uid}:`,
    `${GRANT_PREFIX}${uid}:`,
    `${USED_PREFIX}${uid}:`,
  ];
}
