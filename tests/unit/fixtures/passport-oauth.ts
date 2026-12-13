/**
 * Shared fixtures for the hand-passport OAuth tests: a fixed config, a
 * controllable clock with deterministic randomness, and an in-memory
 * `GrantStore` with the same semantics as the `verification_tokens` one
 * (its SQL is checked against a real Postgres in
 * passport-oauth-grant-store.test.ts). Not a test file itself.
 */
import { createHash } from "node:crypto";
import type {
  OAuthConfig,
  OAuthRuntime,
} from "../../../src/server/passport-mcp/oauth/config";
import { readOAuthConfig } from "../../../src/server/passport-mcp/oauth/config";
import {
  REPLAY_GRACE_S,
  codeIdentifier,
  grantIdentifier,
  usedIdentifier,
  userRowPrefixes,
  type GrantStore,
} from "../../../src/server/passport-mcp/oauth/grant-store";
import { s256Challenge } from "../../../src/server/passport-mcp/oauth/pkce";

export const ISSUER = "https://palmate.example";
export const RESOURCE = `${ISSUER}/api/mcp`;
export const CLAUDE_CLIENT =
  "https://claude.ai/oauth/mcp-oauth-client-metadata";
export const CLAUDE_REDIRECT = "https://claude.ai/api/mcp/auth_callback";
export const USER = "3f1c9a52-7d1e-4c0b-9a51-2f0d6c1b8e77";

export const KEY_A = Buffer.alloc(32, 1).toString("base64url");
export const KEY_B = Buffer.alloc(32, 2).toString("base64url");

export function makeConfig(
  overrides: Partial<Record<string, string>> = {},
): OAuthConfig {
  const config = readOAuthConfig({
    PASSPORT_OAUTH_ISSUER: ISSUER,
    PASSPORT_OAUTH_KEYS: `ka:${KEY_A}`,
    NODE_ENV: "production",
    ...overrides,
  });
  if (!config) throw new Error("fixture config is invalid");
  return config;
}

export interface TestRuntime extends OAuthRuntime {
  /** Moves the clock, in seconds. */
  advance(seconds: number): void;
  set(ms: number): void;
}

/** Clock starts at 2026-12-13T00:00:00Z; randomness is a counter hashed. */
export function makeRuntime(startMs = Date.UTC(2026, 11, 13)): TestRuntime {
  let t = startMs;
  let n = 0;
  return {
    now: () => t,
    randomBytes: (size: number) => {
      const out = Buffer.alloc(size);
      let filled = 0;
      while (filled < size) {
        const block = createHash("sha256").update(`rnd-${n++}`).digest();
        filled += block.copy(out, filled);
      }
      return out;
    },
    advance(seconds: number) {
      t += seconds * 1000;
    },
    set(ms: number) {
      t = ms;
    },
  };
}

export const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
export const CHALLENGE = s256Challenge(VERIFIER);

/** The query Claude sends to /oauth/authorize. */
export function authorizeQuery(
  overrides: Record<string, string | null> = {},
): URLSearchParams {
  const base: Record<string, string | null> = {
    response_type: "code",
    client_id: CLAUDE_CLIENT,
    redirect_uri: CLAUDE_REDIRECT,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    state: "st-123",
    resource: RESOURCE,
    scope: "passport:read offline_access",
    ...overrides,
  };
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(base)) if (v !== null) q.set(k, v);
  return q;
}

interface Row {
  identifier: string;
  token: string;
  expiresMs: number;
}

export interface MemoryStore extends GrantStore {
  rows: Map<string, Row>;
  users: Set<string>;
  calls: string[];
  /** Makes the next call of `method` throw. */
  failNext(method: keyof GrantStore): void;
}

/** In-memory `GrantStore` on the test clock, same outcomes as the SQL one. */
export function makeMemoryStore(
  runtime: Pick<OAuthRuntime, "now">,
  users: Iterable<string> = [USER],
): MemoryStore {
  const rows = new Map<string, Row>();
  const userSet = new Set(users);
  const calls: string[] = [];
  const failing = new Set<string>();
  const key = (id: string, token: string) => `${id}\u0000${token}`;
  const live = (r: Row | undefined) => !!r && r.expiresMs > runtime.now();
  const guard = (method: string) => {
    calls.push(method);
    if (failing.delete(method)) throw new Error("db down");
  };
  const deleteWhere = (pred: (r: Row) => boolean) => {
    for (const [k, r] of rows) if (pred(r)) rows.delete(k);
  };
  const store: MemoryStore = {
    rows,
    users: userSet,
    calls,
    failNext(method) {
      failing.add(method);
    },
    async saveCode({ uid, jti, codeHash, expires }) {
      guard("saveCode");
      const id = codeIdentifier(uid, jti);
      rows.set(key(id, codeHash), {
        identifier: id,
        token: codeHash,
        expiresMs: expires.getTime(),
      });
    },
    async redeemCode(input) {
      guard("redeemCode");
      const id = codeIdentifier(input.uid, input.jti);
      const k = key(id, input.codeHash);
      const row = rows.get(k);
      if (!live(row)) return "replayed";
      rows.delete(k);
      if (!userSet.has(input.uid)) return "no_user";
      const gid = grantIdentifier(input.uid, input.fam);
      rows.set(key(gid, input.grantHash), {
        identifier: gid,
        token: input.grantHash,
        expiresMs: input.grantExpires.getTime(),
      });
      return "ok";
    },
    async rotateRefresh(input) {
      guard("rotateRefresh");
      const gid = grantIdentifier(input.uid, input.fam);
      const uidUsed = usedIdentifier(input.uid, input.fam);
      const k = key(gid, input.oldHash);
      // Like the SQL: no user, no rotation (the row is updated in place).
      if (!userSet.has(input.uid)) return "no_user";
      if (!live(rows.get(k))) {
        return live(rows.get(key(uidUsed, input.oldHash)))
          ? "grace_replay"
          : "replay";
      }
      rows.delete(k);
      rows.set(key(uidUsed, input.oldHash), {
        identifier: uidUsed,
        token: input.oldHash,
        expiresMs: runtime.now() + REPLAY_GRACE_S * 1000,
      });
      rows.set(key(gid, input.newHash), {
        identifier: gid,
        token: input.newHash,
        expiresMs: input.newExpires.getTime(),
      });
      return "ok";
    },
    async revokeFamily(uid, fam) {
      guard("revokeFamily");
      const ids = new Set([
        grantIdentifier(uid, fam),
        usedIdentifier(uid, fam),
      ]);
      deleteWhere((r) => ids.has(r.identifier));
    },
    async revokeAllForUser(uid) {
      guard("revokeAllForUser");
      const prefixes = userRowPrefixes(uid);
      deleteWhere((r) => prefixes.some((p) => r.identifier.startsWith(p)));
    },
    async countActiveGrants(uid) {
      guard("countActiveGrants");
      const [, gp] = userRowPrefixes(uid);
      return [...rows.values()].filter(
        (r) => r.identifier.startsWith(gp) && live(r),
      ).length;
    },
    async checkAccess(sub, fam) {
      guard("checkAccess");
      const gid = grantIdentifier(sub, fam);
      return {
        userExists: userSet.has(sub),
        grantActive: [...rows.values()].some(
          (r) => r.identifier === gid && live(r),
        ),
      };
    },
  };
  return store;
}
