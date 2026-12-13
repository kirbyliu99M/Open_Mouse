import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The signed link of the hand-passport MCP connector (2026-12-13, candidate,
 * 未拍板). For the investor demo the connector is added to claude.ai by URL,
 * with no OAuth: the URL itself carries a key that names one user and is
 * signed with a server secret. OAuth is the later route.
 *
 * Key: `pm1.<base64url(userId)>.<base64url(HMAC-SHA256(secret, "pm1.<base64url(userId)>"))>`.
 *
 * A key is only honoured for a user on the allow list (`PASSPORT_MCP_USERS`),
 * so a leaked secret alone still cannot read anyone else; removing the user
 * from the list, or rotating the secret, revokes every link at once.
 */

export const KEY_VERSION = "pm1";
/** A shorter secret is treated as no secret: the connector stays off. */
export const MIN_SECRET_LENGTH = 32;

export interface PassportMcpConfig {
  secret: string;
  allowedUserIds: ReadonlySet<string>;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function sign(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

/**
 * The config from the environment, or null when the connector is off: no
 * secret, a secret shorter than `MIN_SECRET_LENGTH`, or an empty allow list.
 * Off means every request gets the same 404 as a path that does not exist.
 */
export function readPassportMcpConfig(env: {
  readonly PASSPORT_MCP_SECRET?: string;
  readonly PASSPORT_MCP_USERS?: string;
}): PassportMcpConfig | null {
  const secret = env.PASSPORT_MCP_SECRET?.trim() ?? "";
  if (secret.length < MIN_SECRET_LENGTH) return null;
  const users = (env.PASSPORT_MCP_USERS ?? "")
    .split(",")
    .map((u) => u.trim())
    .filter((u) => u.length > 0);
  if (users.length === 0) return null;
  return { secret, allowedUserIds: new Set(users) };
}

/** The key for `userId`. Used by the script that prints Kirby's link. */
export function mintPassportKey(secret: string, userId: string): string {
  if (userId.length === 0) throw new Error("userId must not be empty");
  const payload = `${KEY_VERSION}.${b64url(userId)}`;
  return `${payload}.${b64url(sign(secret, payload))}`;
}

/**
 * The user a key names, or null when the key is malformed, not signed with
 * this secret, or names a user who is not on the allow list. All failures
 * look the same to the caller.
 */
export function verifyPassportKey(
  config: PassportMcpConfig,
  key: string,
): string | null {
  if (key.length > 512) return null;
  const parts = key.split(".");
  if (parts.length !== 3 || parts[0] !== KEY_VERSION) return null;
  const [version, userPart, sigPart] = parts as [string, string, string];
  const payload = `${version}.${userPart}`;
  const expected = sign(config.secret, payload);
  const given = Buffer.from(sigPart, "base64url");
  if (given.length !== expected.length) return null;
  if (!timingSafeEqual(given, expected)) return null;
  const userId = Buffer.from(userPart, "base64url").toString("utf8");
  if (userId.length === 0 || !config.allowedUserIds.has(userId)) return null;
  return userId;
}
