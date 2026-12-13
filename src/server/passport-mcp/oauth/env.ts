/**
 * The OAuth configuration of this deployment, read from `process.env` once per
 * request by the routes (candidate, 未拍板). Every value goes through the pure
 * `readOAuthConfig`; unset or malformed means null, and every OAuth route,
 * both metadata documents and `/api/mcp` then answer 404 (decisions
 * 2026-12-13 #17: with no env set, all new routes 404).
 */
import "server-only";
import { readOAuthConfig, type OAuthConfig } from "./config";

export function oauthConfigFromEnv(): OAuthConfig | null {
  return readOAuthConfig({
    PASSPORT_OAUTH_ISSUER: process.env.PASSPORT_OAUTH_ISSUER,
    PASSPORT_OAUTH_KEYS: process.env.PASSPORT_OAUTH_KEYS,
    PASSPORT_OAUTH_DCR: process.env.PASSPORT_OAUTH_DCR,
    PASSPORT_OAUTH_USERS: process.env.PASSPORT_OAUTH_USERS,
    PASSPORT_OAUTH_ALLOW_HTTP_LOCALHOST:
      process.env.PASSPORT_OAUTH_ALLOW_HTTP_LOCALHOST,
    NODE_ENV: process.env.NODE_ENV,
    VERCEL: process.env.VERCEL,
  });
}

/** Error class only: a message could carry a token or a parameter (spec 3.10). */
export function errorKind(error: unknown): string {
  return error instanceof Error && /^[A-Za-z0-9_]{1,60}$/.test(error.name)
    ? error.name
    : "Error";
}
