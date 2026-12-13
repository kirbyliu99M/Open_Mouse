/**
 * Sealed tokens (spec 4.1–4.2, candidate, 未拍板): AES-256-GCM with
 * `node:crypto` only, one HKDF subkey per token type, so a token of one type
 * can never be opened as another.
 *
 * Format: `<T>.<kid>.<B>`, `B = base64url(iv[12] ‖ ciphertext ‖ tag[16])`,
 * AAD = ASCII `"<T>.<kid>"`. The payload is short-key JSON parsed with a
 * strict zod schema. There is no `alg` field, so no algorithm confusion.
 *
 * Every subkey is also bound to the issuer (HKDF info `<purpose>|<issuer>`,
 * hardening 2026-12-13, candidate): if Preview and Production were ever given
 * the same `PASSPORT_OAUTH_KEYS` by mistake, a token sealed by one still
 * cannot be opened by the other (fail closed). Spec 3.0 still requires a
 * different key per environment; this is only the second line.
 */
import { createCipheriv, createDecipheriv, hkdfSync } from "node:crypto";
import type { z } from "zod";
import type { OAuthConfig, OAuthKey, OAuthRuntime } from "./config";

/** What sealing needs from the config: the keyring and the issuer it is bound to. */
export type SealContext = Pick<OAuthConfig, "keys" | "issuer">;

export type TokenType = "pcl1" | "pct1" | "pco1" | "pat1" | "prt1";

const PURPOSE: Record<TokenType, string> = {
  pcl1: "client",
  pct1: "ticket",
  pco1: "code",
  pat1: "access",
  prt1: "refresh",
};

/** Longer tokens are refused before any decryption. */
export const MAX_TOKEN_LENGTH = 2048;
const HKDF_SALT = "pmoauth/v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const B64URL = /^[A-Za-z0-9_-]+$/;

export function subkey(
  master: Buffer,
  type: TokenType,
  issuer: string,
): Buffer {
  return Buffer.from(
    hkdfSync("sha256", master, HKDF_SALT, `${PURPOSE[type]}|${issuer}`, 32),
  );
}

/** Seals `payload` with the first key of the keyring, bound to the issuer. */
export function seal(
  type: TokenType,
  payload: unknown,
  ctx: SealContext,
  runtime: Pick<OAuthRuntime, "randomBytes">,
): string {
  const key: OAuthKey = ctx.keys[0];
  const header = `${type}.${key.kid}`;
  const iv = runtime.randomBytes(IV_BYTES);
  if (iv.length !== IV_BYTES) throw new Error("iv must be 12 bytes");
  const cipher = createCipheriv(
    "aes-256-gcm",
    subkey(key.master, type, ctx.issuer),
    iv,
  );
  cipher.setAAD(Buffer.from(header, "ascii"));
  const body = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const token = `${header}.${Buffer.concat([iv, body, tag]).toString("base64url")}`;
  if (token.length > MAX_TOKEN_LENGTH) throw new Error("token too long");
  return token;
}

/**
 * The payload of a token of `type`, or null for anything else: wrong type,
 * unknown kid, tampering, another issuer, a payload that fails the schema, or
 * an overlong token. Every failure looks the same to the caller.
 */
export function open<T>(
  type: TokenType,
  token: string,
  ctx: SealContext,
  schema: z.ZodType<T>,
): T | null {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [t, kid, b] = parts as [string, string, string];
  if (t !== type || !B64URL.test(b)) return null;
  const key = ctx.keys.find((k) => k.kid === kid);
  if (!key) return null;
  const raw = Buffer.from(b, "base64url");
  // Canonical encoding only: one token, one string, one hash in the store.
  if (raw.toString("base64url") !== b) return null;
  if (raw.length <= IV_BYTES + TAG_BYTES) return null;
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(raw.length - TAG_BYTES);
  const body = raw.subarray(IV_BYTES, raw.length - TAG_BYTES);
  let plain: string;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      subkey(key.master, type, ctx.issuer),
      iv,
    );
    decipher.setAAD(Buffer.from(`${t}.${kid}`, "ascii"));
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(body), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(plain);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : null;
}
