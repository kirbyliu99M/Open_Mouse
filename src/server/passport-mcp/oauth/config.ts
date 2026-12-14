/**
 * Hand-passport MCP OAuth (2026-12-13, candidate, 未拍板): the configuration,
 * read once per request from the environment by a pure function, and the
 * runtime (clock, randomness) every other module takes by injection.
 *
 * Off by default: when `PASSPORT_OAUTH_ISSUER` or `PASSPORT_OAUTH_KEYS` is
 * missing or malformed, `readOAuthConfig` returns null and every OAuth route,
 * the metadata and `/api/mcp` answer 404 (fail closed, like
 * `readPassportMcpConfig` in `../link.ts`).
 */
import { randomBytes as nodeRandomBytes } from "node:crypto";

/**
 * Resource scopes (2026-12-15, Kirby's option B; candidate, 未拍板):
 *  - `passport:read`: read the hand passport. Every token has it.
 *  - `passport:report`: `report_outcome` may store a report (and replace that
 *    mouse's questionnaire answers). A token without it stores nothing.
 * `offline_access` only asks for a refresh token.
 */
export const PASSPORT_SCOPE = "passport:read";
export const REPORT_SCOPE = "passport:report";
export const OFFLINE_SCOPE = "offline_access";
/** Every resource scope, in the order the metadata and the 401 name them. */
export const RESOURCE_SCOPES = [PASSPORT_SCOPE, REPORT_SCOPE] as const;
export const SUPPORTED_SCOPES = [
  PASSPORT_SCOPE,
  REPORT_SCOPE,
  OFFLINE_SCOPE,
] as const;

/** Path of the MCP endpoint under the issuer. No trailing slash. */
export const MCP_PATH = "/api/mcp";

export const KID_PATTERN = /^[a-z0-9]{1,16}$/;
/** 32 bytes in base64url without padding is exactly 43 characters. */
const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface OAuthKey {
  kid: string;
  /** 32 bytes. Never logged, never reused for another secret. */
  master: Buffer;
}

export interface OAuthConfig {
  /** The site origin, e.g. https://palmate.example. No path, no trailing slash. */
  issuer: string;
  /** `issuer + MCP_PATH`: the value of `aud`, PRM `resource` and the connector URL. */
  resource: string;
  /** The first key signs; every key verifies (rotation, section 4.9). */
  keys: readonly [OAuthKey, ...OAuthKey[]];
  /** `PASSPORT_OAUTH_DCR=1`: the stateless registration endpoint is on. */
  dcrEnabled: boolean;
  /**
   * `PASSPORT_OAUTH_USERS`, the emergency switch (decisions 2026-12-13: not set
   * by default). null = every member may connect.
   */
  allowedUserIds: ReadonlySet<string> | null;
}

export interface OAuthEnv {
  readonly PASSPORT_OAUTH_ISSUER?: string;
  readonly PASSPORT_OAUTH_KEYS?: string;
  readonly PASSPORT_OAUTH_DCR?: string;
  readonly PASSPORT_OAUTH_USERS?: string;
  readonly PASSPORT_OAUTH_ALLOW_HTTP_LOCALHOST?: string;
  readonly NODE_ENV?: string;
  readonly VERCEL?: string;
}

/** Clock in epoch milliseconds and a source of random bytes, injected everywhere. */
export interface OAuthRuntime {
  now: () => number;
  randomBytes: (size: number) => Buffer;
}

export const systemRuntime: OAuthRuntime = {
  now: () => Date.now(),
  randomBytes: (size) => nodeRandomBytes(size),
};

/** Epoch seconds: every time inside a token is an integer number of seconds. */
export function nowSeconds(runtime: Pick<OAuthRuntime, "now">): number {
  return Math.floor(runtime.now() / 1000);
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

function readIssuer(raw: string | undefined, env: OAuthEnv): string | null {
  const value = raw?.trim() ?? "";
  if (value.length === 0) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  // Exactly an origin: no path, no trailing slash, no query, no fragment, no
  // credentials. `URL.origin` lower-cases and drops a default port, so a
  // value that differs from its origin is rejected rather than rewritten.
  if (url.origin !== value) return null;
  if (url.protocol === "https:") return value;
  if (url.protocol !== "http:" || !LOCAL_HOSTS.has(url.hostname)) return null;
  // http only for a local run: any non-production NODE_ENV, or the explicit
  // local switch (spec 8.2 option b), which is ignored on Vercel.
  if (env.NODE_ENV !== "production") return value;
  if (env.PASSPORT_OAUTH_ALLOW_HTTP_LOCALHOST === "1" && env.VERCEL !== "1") {
    return value;
  }
  return null;
}

function readKeys(raw: string | undefined): OAuthConfig["keys"] | null {
  const entries = (raw ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter((e) => e.length > 0);
  if (entries.length === 0) return null;
  const keys: OAuthKey[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const parts = entry.split(":");
    if (parts.length !== 2) return null;
    const [kid, secret] = parts as [string, string];
    if (!KID_PATTERN.test(kid) || seen.has(kid)) return null;
    if (!KEY_PATTERN.test(secret)) return null;
    const master = Buffer.from(secret, "base64url");
    if (master.length !== 32) return null;
    seen.add(kid);
    keys.push({ kid, master });
  }
  return keys as unknown as OAuthConfig["keys"];
}

/**
 * The configuration, or null when OAuth is off or any value is malformed.
 * A malformed value never half-enables the feature.
 */
export function readOAuthConfig(env: OAuthEnv): OAuthConfig | null {
  const issuer = readIssuer(env.PASSPORT_OAUTH_ISSUER, env);
  if (!issuer) return null;
  const keys = readKeys(env.PASSPORT_OAUTH_KEYS);
  if (!keys) return null;
  const users = (env.PASSPORT_OAUTH_USERS ?? "")
    .split(",")
    .map((u) => u.trim())
    .filter((u) => u.length > 0);
  return {
    issuer,
    resource: `${issuer}${MCP_PATH}`,
    keys,
    dcrEnabled: env.PASSPORT_OAUTH_DCR?.trim() === "1",
    allowedUserIds: users.length > 0 ? new Set(users) : null,
  };
}

/** Whether the emergency allow list (if any) lets this user in. */
export function isUserAllowed(config: OAuthConfig, userId: string): boolean {
  return config.allowedUserIds === null || config.allowedUserIds.has(userId);
}

/**
 * A resource indicator in canonical form, for comparison: lower-case scheme
 * and host (URL does that), no default port, no fragment, no trailing slash
 * on the path. Claude sends this canonical form, and its docs ask servers to
 * compare canonically rather than byte for byte. null when it is not an
 * http(s) URL or carries credentials.
 */
export function canonicalResource(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username !== "" || url.password !== "") return null;
  let path = url.pathname;
  while (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (path === "/") path = "";
  return `${url.protocol}//${url.host}${path}${url.search}`;
}
