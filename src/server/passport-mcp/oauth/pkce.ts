/**
 * PKCE, S256 only (RFC 7636; OAuth 2.1). Candidate, 未拍板.
 */
import { createHash, timingSafeEqual } from "node:crypto";

/** RFC 7636 §4.1: 43–128 unreserved characters. */
export const VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
/** base64url(SHA-256) without padding: exactly 43 characters. */
export const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function isValidChallenge(challenge: string): boolean {
  return CHALLENGE_PATTERN.test(challenge);
}

/** `base64url(SHA-256(ascii(verifier)))`. */
export function s256Challenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

/** Whether `verifier` matches the S256 `challenge`, compared in constant time. */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (typeof verifier !== "string" || typeof challenge !== "string") {
    return false;
  }
  if (!VERIFIER_PATTERN.test(verifier) || !isValidChallenge(challenge)) {
    return false;
  }
  const expected = Buffer.from(challenge, "base64url");
  if (expected.length !== 32) return false;
  const actual = createHash("sha256").update(verifier, "ascii").digest();
  return timingSafeEqual(actual, expected);
}
