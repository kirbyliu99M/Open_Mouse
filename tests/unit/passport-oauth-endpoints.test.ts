/**
 * Hand-passport OAuth endpoints (candidate, 未拍板), end to end on an
 * in-memory store: the consent POST, the token endpoint (both grants, replay
 * inside and outside the 60 s grace), and the bearer-protected `/api/mcp`.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  handleConsentDecision,
  isSameOriginPost,
  type ConsentDeps,
} from "../../src/server/passport-mcp/oauth/decision";
import {
  handleTokenRequest,
  type TokenDeps,
} from "../../src/server/passport-mcp/oauth/token-endpoint";
import { parseAuthorizeRequest } from "../../src/server/passport-mcp/oauth/authorize-params";
import {
  mintTicket,
  requestHash,
} from "../../src/server/passport-mcp/oauth/ticket";
import {
  FAMILY_MAX_S,
  REFRESH_TTL_S,
  codeRowExpiry,
  hashToken,
  mintAccess,
  mintCode,
  mintRefresh,
  openAccess,
  openCode,
  openRefresh,
} from "../../src/server/passport-mcp/oauth/tokens";
import type { OAuthConfig } from "../../src/server/passport-mcp/oauth/config";
import {
  UNCOUNTED_METHODS,
  handleBearerMcpRequest,
  isCountedMessage,
  parseBearer,
  type BearerHandlerDeps,
} from "../../src/server/passport-mcp/bearer-handler";
import type { PassportDeps } from "../../src/server/passport-mcp/protocol";
import { PASSPORT_CARD_URI } from "../../src/server/passport-mcp/card/card-html";
import {
  familyCanReport,
  familyIssuedAt,
} from "../../src/server/passport-mcp/oauth/grant-store";
import { s256Challenge } from "../../src/server/passport-mcp/oauth/pkce";
import {
  CLAUDE_CLIENT,
  CLAUDE_REDIRECT,
  ISSUER,
  RESOURCE,
  USER,
  VERIFIER,
  authorizeQuery,
  makeConfig,
  makeMemoryStore,
  makeRuntime,
  type MemoryStore,
  type TestRuntime,
} from "./fixtures/passport-oauth";

const DAY = 24 * 60 * 60;
const FORM = "application/x-www-form-urlencoded";

interface World {
  config: OAuthConfig;
  rt: TestRuntime;
  store: MemoryStore;
}

function world(overrides: Partial<Record<string, string>> = {}): World {
  const rt = makeRuntime();
  return { config: makeConfig(overrides), rt, store: makeMemoryStore(rt) };
}

// ---- consent ---------------------------------------------------------------

/** The hidden fields the consent page would render, plus the decision. */
function consentForm(
  w: World,
  opts: {
    uid?: string;
    decision?: string;
    query?: Record<string, string | null>;
  } = {},
): URLSearchParams {
  const q = authorizeQuery(opts.query);
  const parsed = parseAuthorizeRequest(q, w.config);
  if (parsed.kind !== "ok") throw new Error(`fixture: ${parsed.kind}`);
  const ticket = mintTicket(
    { uid: opts.uid ?? USER, rq: requestHash(parsed.req) },
    w.config,
    w.rt,
  );
  const form = new URLSearchParams(q);
  form.delete("response_type");
  form.set("ticket", ticket);
  form.set("decision", opts.decision ?? "allow");
  return form;
}

function consentRequest(
  form: URLSearchParams | string,
  headers: Record<string, string> = { origin: ISSUER },
): Request {
  return new Request(`${ISSUER}/api/oauth/authorize`, {
    method: "POST",
    headers: { "content-type": FORM, ...headers },
    body: form.toString(),
  });
}

function consentDeps(w: World, uid: string | null = USER): ConsentDeps {
  return {
    config: w.config,
    store: w.store,
    runtime: w.rt,
    auth: async () => uid,
  };
}

/** The target of the redirect page's meta refresh. */
async function redirectTarget(res: Response): Promise<URL> {
  const html = await res.text();
  const m = /content="0;url=([^"]+)"/.exec(html);
  if (!m) throw new Error("no meta refresh");
  return new URL(m[1]!.replace(/&amp;/g, "&").replace(/&quot;/g, '"'));
}

describe("consent POST", () => {
  it("allow → redirect page to Claude with code, state, iss; a code row is saved", async () => {
    const w = world();
    const res = await handleConsentDecision(
      consentRequest(consentForm(w)),
      consentDeps(w),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const url = await redirectTarget(res);
    expect(`${url.origin}${url.pathname}`).toBe(CLAUDE_REDIRECT);
    expect(url.searchParams.get("code")).toMatch(/^pco1\./);
    expect(url.searchParams.get("state")).toBe("st-123");
    expect(url.searchParams.get("iss")).toBe(ISSUER);
    expect([...w.store.rows.values()].map((r) => r.identifier)).toEqual([
      expect.stringMatching(new RegExp(`^mcp-code:${USER}:`)),
    ]);
  });

  it("accepts Origin: null with Sec-Fetch-Site: same-origin (red-team 1)", async () => {
    const w = world();
    const res = await handleConsentDecision(
      consentRequest(consentForm(w), {
        origin: "null",
        "sec-fetch-site": "same-origin",
      }),
      consentDeps(w),
    );
    expect(res.status).toBe(200);
    expect((await redirectTarget(res)).searchParams.has("code")).toBe(true);
  });

  it("refuses a foreign or unproven Origin with 403", async () => {
    const w = world();
    for (const headers of [
      { origin: "https://evil.example" },
      { origin: "null" },
      { origin: "null", "sec-fetch-site": "cross-site" },
      { origin: `${ISSUER}/` },
      {},
      { "sec-fetch-site": "same-site" },
    ]) {
      const res = await handleConsentDecision(
        consentRequest(consentForm(w), headers as Record<string, string>),
        consentDeps(w),
      );
      expect(res.status, JSON.stringify(headers)).toBe(403);
    }
    expect(
      isSameOriginPost(
        new Headers({ "sec-fetch-site": "same-origin" }),
        ISSUER,
      ),
    ).toBe(true);
    expect(w.store.calls).toEqual([]);
  });

  it("deny → error=access_denied with state and iss, nothing stored", async () => {
    const w = world();
    const res = await handleConsentDecision(
      consentRequest(consentForm(w, { decision: "deny" })),
      consentDeps(w),
    );
    const url = await redirectTarget(res);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("st-123");
    expect(url.searchParams.get("iss")).toBe(ISSUER);
    expect(url.searchParams.has("code")).toBe(false);
    expect(w.store.rows.size).toBe(0);
  });

  it("another signed-in user, or a tampered field, gets the expired page and no code", async () => {
    const w = world();
    const other = await handleConsentDecision(
      consentRequest(consentForm(w)),
      consentDeps(w, "someone-else"),
    );
    expect(other.status).toBe(400);
    expect(await other.text()).toContain("頁面已過期");
    const signedOut = await handleConsentDecision(
      consentRequest(consentForm(w)),
      consentDeps(w, null),
    );
    expect(signedOut.status).toBe(400);
    const tampered = consentForm(w);
    tampered.set("state", "attacker-state");
    const t = await handleConsentDecision(
      consentRequest(tampered),
      consentDeps(w),
    );
    expect(t.status).toBe(400);
    const scope = consentForm(w, { query: { scope: "passport:read" } });
    scope.set("scope", "passport:read offline_access");
    expect(
      (await handleConsentDecision(consentRequest(scope), consentDeps(w)))
        .status,
    ).toBe(400);
    expect(w.store.rows.size).toBe(0);
  });

  it("an expired ticket (10 min) gets the expired page", async () => {
    const w = world();
    const form = consentForm(w);
    w.rt.advance(600);
    const res = await handleConsentDecision(
      consentRequest(form),
      consentDeps(w),
    );
    expect(res.status).toBe(400);
  });

  it("a bad client or redirect URI gets an error page, never a redirect", async () => {
    const w = world();
    const form = consentForm(w);
    form.set("redirect_uri", "https://evil.example/cb");
    const res = await handleConsentDecision(
      consentRequest(form),
      consentDeps(w),
    );
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("http-equiv");
  });

  it("a storage failure is a 500 page with no code", async () => {
    const w = world();
    w.store.failNext("saveCode");
    const onError = vi.fn();
    const res = await handleConsentDecision(consentRequest(consentForm(w)), {
      ...consentDeps(w),
      onError,
    });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("pco1");
    expect(onError).toHaveBeenCalledWith(
      "consent_save_code",
      expect.any(Error),
    );
  });

  it("refuses non-form bodies, oversize bodies, unknown decisions", async () => {
    const w = world();
    const json = new Request(`${ISSUER}/api/oauth/authorize`, {
      method: "POST",
      headers: { origin: ISSUER, "content-type": "application/json" },
      body: "{}",
    });
    expect((await handleConsentDecision(json, consentDeps(w))).status).toBe(
      400,
    );
    const big = consentForm(w);
    big.set("pad", "x".repeat(9000));
    expect(
      (await handleConsentDecision(consentRequest(big), consentDeps(w))).status,
    ).toBe(400);
    const odd = consentForm(w, { decision: "maybe" });
    expect(
      (await handleConsentDecision(consentRequest(odd), consentDeps(w))).status,
    ).toBe(400);
  });

  it("the longest allowed state (1024 printable ASCII, worst-case encoding) survives the form (hardening)", async () => {
    const w = world();
    const state = '"'.repeat(1024); // %22 each: 3 KiB in the body
    const form = consentForm(w, { query: { state } });
    expect(Buffer.byteLength(form.toString())).toBeLessThan(8 * 1024);
    const res = await handleConsentDecision(
      consentRequest(form),
      consentDeps(w),
    );
    expect(res.status).toBe(200);
    const back = await redirectTarget(res);
    expect(back.searchParams.get("state")).toBe(state);
    expect(back.searchParams.has("code")).toBe(true);
  });

  it("honours the emergency allow list with access_denied", async () => {
    const w = world({ PASSPORT_OAUTH_USERS: "only-this-one" });
    const res = await handleConsentDecision(
      consentRequest(consentForm(w)),
      consentDeps(w),
    );
    expect((await redirectTarget(res)).searchParams.get("error")).toBe(
      "access_denied",
    );
    expect(w.store.rows.size).toBe(0);
  });

  it("is 404 when OAuth is off and 405 for GET", async () => {
    const w = world();
    expect(
      (
        await handleConsentDecision(consentRequest(consentForm(w)), {
          ...consentDeps(w),
          config: null,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await handleConsentDecision(
          new Request(`${ISSUER}/api/oauth/authorize`),
          consentDeps(w),
        )
      ).status,
    ).toBe(405);
  });
});

// ---- token endpoint ----------------------------------------------------------

async function getCode(
  w: World,
  query: Record<string, string | null> = {},
): Promise<string> {
  const res = await handleConsentDecision(
    consentRequest(consentForm(w, { query })),
    consentDeps(w),
  );
  return (await redirectTarget(res)).searchParams.get("code")!;
}

function tokenRequest(
  fields: Record<string, string>,
  contentType = FORM,
): Request {
  return new Request(`${ISSUER}/api/oauth/token`, {
    method: "POST",
    headers: { "content-type": contentType },
    body: new URLSearchParams(fields).toString(),
  });
}

function codeFields(code: string, extra: Record<string, string> = {}) {
  return {
    grant_type: "authorization_code",
    code,
    client_id: CLAUDE_CLIENT,
    redirect_uri: CLAUDE_REDIRECT,
    code_verifier: VERIFIER,
    resource: RESOURCE,
    ...extra,
  };
}

function tokenDeps(w: World, extra: Partial<TokenDeps> = {}): TokenDeps {
  return { config: w.config, store: w.store, runtime: w.rt, ...extra };
}

async function exchange(
  w: World,
  code: string,
  extra: Record<string, string> = {},
) {
  const res = await handleTokenRequest(
    tokenRequest(codeFields(code, extra)),
    tokenDeps(w),
  );
  return { res, body: (await res.json()) as Record<string, unknown> };
}

async function refreshWith(
  w: World,
  token: string,
  extra: Record<string, string> = {},
) {
  const res = await handleTokenRequest(
    tokenRequest({
      grant_type: "refresh_token",
      refresh_token: token,
      client_id: CLAUDE_CLIENT,
      ...extra,
    }),
    tokenDeps(w),
  );
  return { res, body: (await res.json()) as Record<string, unknown> };
}

describe("token endpoint: authorization_code", () => {
  it("issues a 1-hour access token and a 15-day refresh token, no-store", async () => {
    const w = world();
    const { res, body } = await exchange(w, await getCode(w));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("pragma")).toBe("no-cache");
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(body).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "offline_access passport:read",
    });
    const at = openAccess(body.access_token as string, w.config, w.rt)!;
    expect(at.sub).toBe(USER);
    const rt = openRefresh(body.refresh_token as string, w.config, w.rt)!;
    expect(rt.exp - rt.iat).toBe(REFRESH_TTL_S);
    expect(rt.fam).toBe(at.fam);
    // The family id carries the code's issue time (account page 連接時間).
    expect(familyIssuedAt(at.fam)).toEqual(
      new Date(Math.floor(w.rt.now() / 1000) * 1000),
    );
    expect(await w.store.countActiveGrants(USER)).toBe(1);
    expect(await w.store.checkAccess(USER, at.fam)).toEqual({
      userExists: true,
      grantActive: true,
    });
  });

  it("accepts a charset on the content type (red-team 9e) and refuses JSON", async () => {
    const w = world();
    const ok = await handleTokenRequest(
      tokenRequest(codeFields(await getCode(w)), `${FORM}; charset=UTF-8`),
      tokenDeps(w),
    );
    expect(ok.status).toBe(200);
    const json = await handleTokenRequest(
      new Request(`${ISSUER}/api/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(codeFields("x")),
      }),
      tokenDeps(w),
    );
    expect(json.status).toBe(400);
    expect(await json.json()).toEqual({ error: "invalid_request" });
  });

  it("without offline_access: no refresh token, but the grant row exists", async () => {
    const w = world();
    const { body } = await exchange(
      w,
      await getCode(w, { scope: "passport:read" }),
    );
    expect(body).not.toHaveProperty("refresh_token");
    expect(body.scope).toBe("passport:read");
    const at = openAccess(body.access_token as string, w.config, w.rt)!;
    expect((await w.store.checkAccess(USER, at.fam)).grantActive).toBe(true);
    w.rt.advance(3600);
    expect((await w.store.checkAccess(USER, at.fam)).grantActive).toBe(false);
  });

  it("a wrong verifier is invalid_grant and does NOT consume the code", async () => {
    const w = world();
    const code = await getCode(w);
    const bad = await exchange(w, code, {
      code_verifier: "x".repeat(43),
    });
    expect(bad.res.status).toBe(400);
    expect(bad.body).toEqual({ error: "invalid_grant" });
    expect(w.store.calls).not.toContain("redeemCode");
    expect((await exchange(w, code)).res.status).toBe(200);
  });

  it("maps each failed check to its error code without touching the store", async () => {
    const w = world();
    const code = await getCode(w);
    const cases: [Record<string, string>, number, string][] = [
      [{ client_id: "https://evil.example/meta" }, 401, "invalid_client"],
      [{ redirect_uri: `${CLAUDE_REDIRECT}/` }, 400, "invalid_grant"],
      [
        { resource: "https://palmate.example/api/other" },
        400,
        "invalid_target",
      ],
      [{ code: `${code}x` }, 400, "invalid_grant"],
      [{ code: "" }, 400, "invalid_request"],
      [{ grant_type: "password" }, 400, "unsupported_grant_type"],
      [{ code_verifier: "short" }, 400, "invalid_grant"],
    ];
    for (const [extra, status, error] of cases) {
      const { res, body } = await exchange(w, code, extra);
      expect(res.status, JSON.stringify(extra)).toBe(status);
      expect(body).toEqual({ error });
    }
    expect(w.store.calls.filter((c) => c !== "saveCode")).toEqual([]);
    // A canonically equal resource is fine.
    expect(
      (
        await exchange(w, code, {
          resource: "HTTPS://palmate.example/api/mcp/",
        })
      ).res.status,
    ).toBe(200);
  });

  it("an expired code (past exp + 10 s) is invalid_grant", async () => {
    const w = world();
    const code = await getCode(w);
    w.rt.advance(130);
    expect((await exchange(w, code)).body).toEqual({ error: "invalid_grant" });
  });

  it("a replayed code is invalid_grant and revokes what it issued", async () => {
    const w = world();
    const code = await getCode(w);
    const first = await exchange(w, code);
    const at = first.body.access_token as string;
    const fam = openAccess(at, w.config, w.rt)!.fam;
    const second = await exchange(w, code);
    expect(second.body).toEqual({ error: "invalid_grant" });
    expect(w.store.calls).toContain("revokeFamily");
    expect((await w.store.checkAccess(USER, fam)).grantActive).toBe(false);
  });

  it("a deleted account gets invalid_grant", async () => {
    const w = world();
    const code = await getCode(w);
    w.store.users.clear();
    expect((await exchange(w, code)).body).toEqual({ error: "invalid_grant" });
    expect(await w.store.countActiveGrants(USER)).toBe(0);
  });

  it("a store failure is 500 server_error, no token", async () => {
    const w = world();
    const code = await getCode(w);
    w.store.failNext("redeemCode");
    const { res, body } = await exchange(w, code);
    expect(res.status).toBe(500);
    expect(body).toEqual({ error: "server_error" });
  });

  it("uses the per-user limiter after decryption, never before", async () => {
    const w = world();
    const allow = vi.fn(async () => false);
    const garbage = await handleTokenRequest(
      tokenRequest(codeFields("pco1.ka.AAAA")),
      tokenDeps(w, { limiter: { allow } }),
    );
    expect(garbage.status).toBe(400);
    expect(allow).not.toHaveBeenCalled();
    const limited = await handleTokenRequest(
      tokenRequest(codeFields(await getCode(w))),
      tokenDeps(w, { limiter: { allow } }),
    );
    expect(limited.status).toBe(429);
    expect(allow).toHaveBeenCalledWith(USER);
  });

  it("refuses duplicated parameters and is 404 when off", async () => {
    const w = world();
    const code = await getCode(w);
    const body = new URLSearchParams(codeFields(code));
    body.append("code", code);
    const res = await handleTokenRequest(
      new Request(`${ISSUER}/api/oauth/token`, {
        method: "POST",
        headers: { "content-type": FORM },
        body: body.toString(),
      }),
      tokenDeps(w),
    );
    expect(await res.json()).toEqual({ error: "invalid_request" });
    expect(
      (
        await handleTokenRequest(tokenRequest(codeFields(code)), {
          ...tokenDeps(w),
          config: null,
        })
      ).status,
    ).toBe(404);
  });
});

describe("token endpoint: refresh_token", () => {
  async function connected(w: World) {
    const { body } = await exchange(w, await getCode(w));
    return body as { access_token: string; refresh_token: string };
  }

  it("rotates: new access and refresh tokens, the old one stops working", async () => {
    const w = world();
    const first = await connected(w);
    w.rt.advance(60);
    const { res, body } = await refreshWith(w, first.refresh_token);
    expect(res.status).toBe(200);
    expect(body.refresh_token).not.toBe(first.refresh_token);
    expect(body.scope).toBe("offline_access passport:read");
    const rt = openRefresh(body.refresh_token as string, w.config, w.rt)!;
    expect(rt.exp).toBe(Math.floor(w.rt.now() / 1000) + REFRESH_TTL_S);
    expect(rt.fam).toBe(openRefresh(first.refresh_token, w.config, w.rt)!.fam);
    // The new token works again.
    expect(
      (await refreshWith(w, body.refresh_token as string)).res.status,
    ).toBe(200);
  });

  it("a replay inside the 60 s grace is refused WITHOUT revoking the family", async () => {
    const w = world();
    const first = await connected(w);
    const fresh = await refreshWith(w, first.refresh_token);
    w.rt.advance(30);
    const replay = await refreshWith(w, first.refresh_token);
    expect(replay.body).toEqual({ error: "invalid_grant" });
    expect(w.store.calls).not.toContain("revokeFamily");
    expect(
      (await refreshWith(w, fresh.body.refresh_token as string)).res.status,
    ).toBe(200);
  });

  it("a replay after the grace revokes the whole family", async () => {
    const w = world();
    const first = await connected(w);
    const fresh = await refreshWith(w, first.refresh_token);
    const fam = openRefresh(first.refresh_token, w.config, w.rt)!.fam;
    w.rt.advance(61);
    const replay = await refreshWith(w, first.refresh_token);
    expect(replay.body).toEqual({ error: "invalid_grant" });
    expect(w.store.calls).toContain("revokeFamily");
    expect((await w.store.checkAccess(USER, fam)).grantActive).toBe(false);
    expect(
      (await refreshWith(w, fresh.body.refresh_token as string)).body,
    ).toEqual({
      error: "invalid_grant",
    });
  });

  it("slides 15 days per refresh up to the 90-day family cap, then invalid_grant without rotating", async () => {
    const w = world();
    let token = (await connected(w)).refresh_token;
    const fiat = openRefresh(token, w.config, w.rt)!.fiat;
    for (let day = 14; day <= 84; day += 14) {
      w.rt.advance(14 * DAY);
      const { res, body } = await refreshWith(w, token);
      expect(res.status, `day ${day}`).toBe(200);
      token = body.refresh_token as string;
      const p = openRefresh(token, w.config, w.rt)!;
      expect(p.exp).toBe(
        Math.min(fiat + day * DAY + REFRESH_TTL_S, fiat + FAMILY_MAX_S),
      );
    }
    // One second before the cap a refresh still works; the new token ends at the cap.
    w.rt.set((fiat + FAMILY_MAX_S - 1) * 1000);
    const last = await refreshWith(w, token);
    expect(last.res.status).toBe(200);
    token = last.body.refresh_token as string;
    expect(openRefresh(token, w.config, w.rt)!.exp).toBe(fiat + FAMILY_MAX_S);
    // At the cap: refused, and the store is never asked to rotate.
    w.rt.set((fiat + FAMILY_MAX_S) * 1000);
    const rotations = w.store.calls.filter((c) => c === "rotateRefresh").length;
    expect((await refreshWith(w, token)).body).toEqual({
      error: "invalid_grant",
    });
    expect(w.store.calls.filter((c) => c === "rotateRefresh").length).toBe(
      rotations,
    );
  });

  it("checks client, scope subset and canonical resource", async () => {
    const w = world();
    const first = await connected(w);
    const cases: [Record<string, string>, number, string][] = [
      [{ client_id: "https://evil.example/meta" }, 401, "invalid_client"],
      [{ scope: "passport:read admin" }, 400, "invalid_scope"],
      [{ scope: "offline_access" }, 400, "invalid_scope"],
      [{ resource: "https://palmate.example/other" }, 400, "invalid_target"],
    ];
    for (const [extra, status, error] of cases) {
      const { res, body } = await refreshWith(w, first.refresh_token, extra);
      expect(res.status, JSON.stringify(extra)).toBe(status);
      expect(body).toEqual({ error });
    }
    expect(w.store.calls).not.toContain("rotateRefresh");
    const narrowed = await refreshWith(w, first.refresh_token, {
      scope: "passport:read",
      resource: "https://PALMATE.example/api/mcp/",
    });
    expect(narrowed.res.status).toBe(200);
    expect(narrowed.body.scope).toBe("passport:read");
    expect(
      openRefresh(narrowed.body.refresh_token as string, w.config, w.rt)!.sc,
    ).toBe("offline_access passport:read");
  });

  it("an expired refresh token or an access token in its place is invalid_grant", async () => {
    const w = world();
    const first = await connected(w);
    expect((await refreshWith(w, first.access_token)).body).toEqual({
      error: "invalid_grant",
    });
    w.rt.advance(REFRESH_TTL_S);
    expect((await refreshWith(w, first.refresh_token)).body).toEqual({
      error: "invalid_grant",
    });
    expect(w.store.calls).not.toContain("rotateRefresh");
  });

  it("disconnect (revokeAllForUser) ends refresh and access", async () => {
    const w = world();
    const first = await connected(w);
    await w.store.revokeAllForUser(USER);
    expect(await w.store.countActiveGrants(USER)).toBe(0);
    expect(w.store.rows.size).toBe(0);
    expect((await refreshWith(w, first.refresh_token)).body).toEqual({
      error: "invalid_grant",
    });
  });
});

describe("token endpoint: bound to this environment (hardening 2026-12-13)", () => {
  const PREVIEW = "https://preview.example";
  const PROD = "https://prod.example";

  it("same keys on Preview and Production: a Preview code or refresh token is invalid_grant on Production, before any store work", async () => {
    // Worst case: the same PASSPORT_OAUTH_KEYS AND the same database.
    const preview = world({ PASSPORT_OAUTH_ISSUER: PREVIEW });
    const prod: World = {
      config: makeConfig({ PASSPORT_OAUTH_ISSUER: PROD }),
      rt: preview.rt,
      store: preview.store,
    };
    const consent = await handleConsentDecision(
      consentRequest(
        consentForm(preview, { query: { resource: `${PREVIEW}/api/mcp` } }),
        { origin: PREVIEW },
      ),
      consentDeps(preview),
    );
    const code = (await redirectTarget(consent)).searchParams.get("code")!;
    expect(openCode(code, prod.config, prod.rt)).toBeNull();
    const cross = await exchange(prod, code, { resource: `${PROD}/api/mcp` });
    expect(cross.body).toEqual({ error: "invalid_grant" });
    const noResource = await handleTokenRequest(
      tokenRequest(
        Object.fromEntries(
          Object.entries(codeFields(code)).filter(([k]) => k !== "resource"),
        ),
      ),
      tokenDeps(prod),
    );
    expect(await noResource.json()).toEqual({ error: "invalid_grant" });
    expect(preview.store.calls).not.toContain("redeemCode");

    const ok = await exchange(preview, code, {
      resource: `${PREVIEW}/api/mcp`,
    });
    expect(ok.res.status).toBe(200);
    const rt = ok.body.refresh_token as string;
    expect(openRefresh(rt, prod.config, prod.rt)).toBeNull();
    expect((await refreshWith(prod, rt)).body).toEqual({
      error: "invalid_grant",
    });
    expect(preview.store.calls).not.toContain("rotateRefresh");
    expect(preview.store.calls).not.toContain("revokeFamily");
  });

  it("a code or refresh token for another resource is invalid_grant even when the request names none", async () => {
    const w = world();
    const other = "https://palmate.example/api/other";
    const minted = mintCode(
      {
        uid: USER,
        clientId: CLAUDE_CLIENT,
        redirectUri: CLAUDE_REDIRECT,
        codeChallenge: s256Challenge(VERIFIER),
        resource: other,
        scope: "offline_access passport:read",
      },
      w.config,
      w.rt,
    );
    await w.store.saveCode({
      uid: USER,
      jti: minted.payload.jti,
      codeHash: hashToken(minted.code),
      expires: codeRowExpiry(minted.payload),
    });
    const fields = Object.fromEntries(
      Object.entries(codeFields(minted.code)).filter(([k]) => k !== "resource"),
    );
    const res = await handleTokenRequest(tokenRequest(fields), tokenDeps(w));
    expect(await res.json()).toEqual({ error: "invalid_grant" });
    expect(w.store.calls).not.toContain("redeemCode");

    const rt = mintRefresh(
      {
        sub: USER,
        cid: minted.payload.cid,
        sc: "offline_access passport:read",
        res: other,
        fam: "f".repeat(22),
        fiat: Math.floor(w.rt.now() / 1000),
      },
      w.config,
      w.rt,
    )!;
    expect((await refreshWith(w, rt.token)).body).toEqual({
      error: "invalid_grant",
    });
    expect(w.store.calls).not.toContain("rotateRefresh");
  });
});

// ---- bearer /api/mcp ------------------------------------------------------------

function mcpRequest(
  body: unknown,
  headers: Record<string, string> = {},
  method = "POST",
): Request {
  return new Request(`${ISSUER}/api/mcp`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
}

const rpc = (method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id: 1,
  method,
  ...(params ? { params } : {}),
});

function bearerDeps(w: World, extra: Partial<BearerHandlerDeps> = {}) {
  const allow = vi.fn(async () => true);
  const recordActivity = vi.fn(async () => {});
  const seenUsers: string[] = [];
  const deps: BearerHandlerDeps = {
    config: w.config,
    store: w.store,
    limiter: { allow },
    runtime: w.rt,
    recordActivity,
    buildDeps: (userId): PassportDeps => {
      seenUsers.push(userId);
      return { loadHand: async () => null, siteOrigin: w.config.issuer };
    },
    ...extra,
  };
  return { deps, allow, recordActivity, seenUsers };
}

async function accessToken(w: World): Promise<string> {
  const { body } = await exchange(w, await getCode(w));
  return body.access_token as string;
}

describe("parseBearer", () => {
  it("reads the token, case-insensitive scheme, extra spaces", () => {
    expect(parseBearer("Bearer abc.def")).toEqual({
      kind: "token",
      token: "abc.def",
    });
    expect(parseBearer("bearer   abc")).toEqual({
      kind: "token",
      token: "abc",
    });
    expect(parseBearer("  BEARER abc  ")).toEqual({
      kind: "token",
      token: "abc",
    });
  });

  it("treats no header or another scheme as missing, junk as malformed", () => {
    expect(parseBearer(null)).toEqual({ kind: "missing" });
    expect(parseBearer("")).toEqual({ kind: "missing" });
    expect(parseBearer("Basic dXNlcjpwYXNz")).toEqual({ kind: "missing" });
    expect(parseBearer("Bearerabc")).toEqual({ kind: "missing" });
    expect(parseBearer("Bearer")).toEqual({ kind: "malformed" });
    expect(parseBearer("Bearer a b")).toEqual({ kind: "malformed" });
    expect(parseBearer(`Bearer ${"a".repeat(3000)}`)).toEqual({
      kind: "malformed",
    });
  });
});

describe("bearer /api/mcp", () => {
  it("answers initialize without a token with 401 and the resource metadata pointer", async () => {
    const w = world();
    const res = await handleBearerMcpRequest(
      mcpRequest(rpc("initialize")),
      bearerDeps(w).deps,
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/api/mcp", scope="passport:read passport:report"`,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("");
  });

  it("an invalid, expired or revoked token is 401 invalid_token", async () => {
    const w = world();
    const { deps } = bearerDeps(w);
    const bad = await handleBearerMcpRequest(
      mcpRequest(rpc("tools/list"), { authorization: "Bearer pat1.ka.AAAA" }),
      deps,
    );
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toMatch(
      /^Bearer error="invalid_token"/,
    );

    const at = await accessToken(w);
    w.rt.advance(3600);
    const expired = await handleBearerMcpRequest(
      mcpRequest(rpc("tools/list"), { authorization: `Bearer ${at}` }),
      deps,
    );
    expect(expired.status).toBe(401);

    const at2 = await accessToken(w);
    await w.store.revokeAllForUser(USER);
    const revoked = await handleBearerMcpRequest(
      mcpRequest(rpc("tools/list"), { authorization: `Bearer ${at2}` }),
      deps,
    );
    expect(revoked.status).toBe(401);
    expect(revoked.headers.get("www-authenticate")).toMatch(/invalid_token/);
  });

  it("a deleted user is 401; a database error is 503, not 401", async () => {
    const w = world();
    const at = await accessToken(w);
    const { deps } = bearerDeps(w);
    w.store.failNext("checkAccess");
    const down = await handleBearerMcpRequest(
      mcpRequest(rpc("tools/list"), { authorization: `Bearer ${at}` }),
      deps,
    );
    expect(down.status).toBe(503);
    expect(down.headers.get("www-authenticate")).toBeNull();
    w.store.users.clear();
    const gone = await handleBearerMcpRequest(
      mcpRequest(rpc("tools/list"), { authorization: `Bearer ${at}` }),
      deps,
    );
    expect(gone.status).toBe(401);
  });

  it("a token without passport:read is 403 insufficient_scope", async () => {
    const w = world();
    const { token } = mintAccess(
      {
        sub: USER,
        cid: "c",
        sc: "offline_access",
        fam: "f".repeat(22),
        notAfter: Number.MAX_SAFE_INTEGER,
      },
      w.config,
      w.rt,
    );
    const res = await handleBearerMcpRequest(
      mcpRequest(rpc("tools/list"), { authorization: `Bearer ${token}` }),
      bearerDeps(w).deps,
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toMatch(
      /^Bearer error="insufficient_scope"/,
    );
  });

  it("refuses a foreign Origin (403), GET (405), and is 404 when off", async () => {
    const w = world();
    const { deps } = bearerDeps(w);
    expect(
      (
        await handleBearerMcpRequest(
          mcpRequest(rpc("ping"), { origin: "https://evil.example" }),
          deps,
        )
      ).status,
    ).toBe(403);
    const get = await handleBearerMcpRequest(mcpRequest(null, {}, "GET"), deps);
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
    expect(
      (
        await handleBearerMcpRequest(mcpRequest(rpc("ping")), {
          ...deps,
          config: null,
        })
      ).status,
    ).toBe(404);
  });

  it("serves the token's own user; tools/call is counted and records activity", async () => {
    const w = world();
    const at = await accessToken(w);
    const { deps, allow, recordActivity, seenUsers } = bearerDeps(w);
    const res = await handleBearerMcpRequest(
      mcpRequest(
        rpc("tools/call", { name: "get_hand_profile", arguments: {} }),
        {
          authorization: `Bearer ${at}`,
          origin: "https://claude.ai",
        },
      ),
      deps,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { structuredContent: { hasProfile: boolean } };
    };
    expect(body.result.structuredContent.hasProfile).toBe(false);
    expect(seenUsers).toEqual([USER]);
    expect(allow).toHaveBeenCalledWith(USER);
    expect(recordActivity).toHaveBeenCalledWith(USER);
  });

  it("a failed tool call is counted but records no activity", async () => {
    const w = world();
    const at = await accessToken(w);
    const { deps, allow, recordActivity } = bearerDeps(w);
    const res = await handleBearerMcpRequest(
      mcpRequest(
        rpc("tools/call", { name: "recommend", arguments: { limit: 99 } }),
        {
          authorization: `Bearer ${at}`,
        },
      ),
      deps,
    );
    expect(res.status).toBe(200);
    expect(allow).toHaveBeenCalledTimes(1);
    expect(recordActivity).not.toHaveBeenCalled();
  });

  it("resources/read, initialize, tools/list are not counted and answer normally (red-team 2)", async () => {
    const w = world();
    const at = await accessToken(w);
    const { deps, allow, recordActivity } = bearerDeps(w);
    const results: Record<string, Record<string, unknown>> = {};
    for (const method of [
      "resources/read",
      "initialize",
      "tools/list",
      "ping",
      "resources/list",
    ]) {
      const res = await handleBearerMcpRequest(
        mcpRequest(
          rpc(
            method,
            method === "resources/read"
              ? { uri: PASSPORT_CARD_URI }
              : undefined,
          ),
          {
            authorization: `Bearer ${at}`,
          },
        ),
        deps,
      );
      expect(res.status, method).toBe(200);
      const body = (await res.json()) as {
        jsonrpc: string;
        id: number;
        result?: Record<string, unknown>;
        error?: unknown;
      };
      expect(body, method).toMatchObject({ jsonrpc: "2.0", id: 1 });
      expect(body.error, method).toBeUndefined();
      expect(body.result, method).toBeDefined();
      results[method] = body.result!;
    }
    // Real answers, not just well-formed envelopes.
    const contents = results["resources/read"]!.contents as {
      uri: string;
      mimeType: string;
      text: string;
    }[];
    expect(contents[0]).toMatchObject({
      uri: PASSPORT_CARD_URI,
      mimeType: "text/html;profile=mcp-app",
    });
    expect(contents[0]!.text.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(results.initialize).toHaveProperty("protocolVersion");
    expect(results.initialize).toHaveProperty("serverInfo");
    const tools = results["tools/list"]!.tools as { name: string }[];
    expect(tools.map((t) => t.name)).toContain("recommend");
    expect(results.ping).toEqual({});
    const listed = results["resources/list"]!.resources as { uri: string }[];
    expect(listed.map((r) => r.uri)).toContain(PASSPORT_CARD_URI);
    expect(allow).not.toHaveBeenCalled();
    expect(recordActivity).not.toHaveBeenCalled();
  });

  it("is rate limited per user (429) and fails closed on a limiter error (503)", async () => {
    const w = world();
    const at = await accessToken(w);
    const call = () =>
      mcpRequest(rpc("tools/call", { name: "start_scan", arguments: {} }), {
        authorization: `Bearer ${at}`,
      });
    const denied = bearerDeps(w, { limiter: { allow: async () => false } });
    expect((await handleBearerMcpRequest(call(), denied.deps)).status).toBe(
      429,
    );
    const broken = bearerDeps(w, {
      limiter: {
        allow: async () => {
          throw new Error("db");
        },
      },
    });
    expect((await handleBearerMcpRequest(call(), broken.deps)).status).toBe(
      503,
    );
  });

  it("reads the body once: batches stay 400, bad JSON 400, notifications 202", async () => {
    const w = world();
    const at = await accessToken(w);
    const { deps, allow } = bearerDeps(w);
    const auth = { authorization: `Bearer ${at}` };
    const batch = await handleBearerMcpRequest(
      mcpRequest([rpc("ping")], auth),
      deps,
    );
    expect(batch.status).toBe(400);
    const badJson = await handleBearerMcpRequest(
      new Request(`${ISSUER}/api/mcp`, {
        method: "POST",
        headers: auth,
        body: "{nope",
      }),
      deps,
    );
    expect(badJson.status).toBe(400);
    const note = await handleBearerMcpRequest(
      mcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" }, auth),
      deps,
    );
    expect(note.status).toBe(202);
    expect(allow).not.toHaveBeenCalled();
  });

  it("classifies counted messages", () => {
    expect(isCountedMessage(rpc("tools/call"))).toBe(true);
    expect(isCountedMessage(rpc("something/new"))).toBe(true);
    for (const m of UNCOUNTED_METHODS)
      expect(isCountedMessage(rpc(m)), m).toBe(false);
    expect(
      isCountedMessage({ jsonrpc: "2.0", method: "notifications/x" }),
    ).toBe(false);
    expect(isCountedMessage({ jsonrpc: "2.0", id: 1, result: {} })).toBe(false);
    expect(isCountedMessage([rpc("tools/call")])).toBe(false);
    expect(isCountedMessage(null)).toBe(false);
  });

  it("the emergency allow list turns a valid token away with 401", async () => {
    const w = world();
    const at = await accessToken(w);
    const narrowed = {
      ...w,
      config: makeConfig({ PASSPORT_OAUTH_USERS: "someone-else" }),
    };
    const res = await handleBearerMcpRequest(
      mcpRequest(rpc("tools/list"), { authorization: `Bearer ${at}` }),
      bearerDeps(narrowed).deps,
    );
    expect(res.status).toBe(401);
  });
});

// ---- passport:report (2026-12-15, Kirby's option B; candidate) -------------

describe("passport:report scope", () => {
  /** What claude.ai sends now: the 401's scope plus offline_access. */
  const CLAUDE_SCOPE = "passport:read passport:report offline_access";
  const FULL = "offline_access passport:read passport:report";
  const READ_ONLY = "offline_access passport:read";

  async function connect(w: World, scope: string | null) {
    const { res, body } = await exchange(w, await getCode(w, { scope }));
    expect(res.status).toBe(200);
    return body as {
      access_token: string;
      refresh_token: string;
      scope: string;
    };
  }

  function reportDeps(w: World) {
    const saveOutcome = vi.fn(async () => ({
      status: "saved" as const,
      calibration: "saved" as const,
    }));
    const loadHand = vi.fn(async () => null);
    const { deps } = bearerDeps(w, {
      buildDeps: (): PassportDeps => ({
        loadHand,
        siteOrigin: w.config.issuer,
        saveOutcome,
      }),
    });
    return { deps, saveOutcome, loadHand };
  }

  async function report(w: World, token: string) {
    const r = reportDeps(w);
    const res = await handleBearerMcpRequest(
      mcpRequest(
        rpc("tools/call", {
          name: "report_outcome",
          arguments: { mouse: "G703", outcome: "kept", comfort: 4 },
        }),
        { authorization: `Bearer ${token}` },
      ),
      r.deps,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: {
        isError: boolean;
        structuredContent: { stored: boolean; message: string };
      };
    };
    return { ...r, result: body.result };
  }

  it("a fresh consent from claude.ai (its 401 scope) grants passport:report; the family is marked", async () => {
    for (const scope of [CLAUDE_SCOPE, null, "offline_access"]) {
      const w = world();
      const body = await connect(w, scope);
      expect(body.scope, String(scope)).toBe(
        scope === null ? "passport:read passport:report" : FULL,
      );
      const at = openAccess(body.access_token, w.config, w.rt)!;
      expect(at.sc).toBe(body.scope);
      expect(familyCanReport(at.fam)).toBe(true);
      expect(familyIssuedAt(at.fam)).not.toBeNull();
      expect((await w.store.checkAccess(USER, at.fam)).grantActive).toBe(true);
    }
  });

  it("an explicit read-only request stays read-only, and its family is unmarked", async () => {
    const w = world();
    const body = await connect(w, "passport:read offline_access");
    expect(body.scope).toBe(READ_ONLY);
    const at = openAccess(body.access_token, w.config, w.rt)!;
    expect(familyCanReport(at.fam)).toBe(false);
  });

  it("a refresh keeps passport:report, and can narrow it away for one access token only", async () => {
    const w = world();
    const first = await connect(w, CLAUDE_SCOPE);
    w.rt.advance(60);
    const plain = await refreshWith(w, first.refresh_token);
    expect(plain.body.scope).toBe(FULL);
    const rt = openRefresh(plain.body.refresh_token as string, w.config, w.rt)!;
    expect(rt.sc).toBe(FULL);
    expect(familyCanReport(rt.fam)).toBe(true);
    const narrowed = await refreshWith(w, plain.body.refresh_token as string, {
      scope: "passport:read",
    });
    expect(narrowed.body.scope).toBe("passport:read");
    expect(
      openRefresh(narrowed.body.refresh_token as string, w.config, w.rt)!.sc,
    ).toBe(FULL);
  });

  it("a refresh never widens: an old (read-only) family cannot ask for passport:report", async () => {
    const w = world();
    const old = await connect(w, "passport:read offline_access");
    for (const scope of ["passport:read passport:report", "passport:report"]) {
      const { res, body } = await refreshWith(w, old.refresh_token, { scope });
      expect(res.status, scope).toBe(400);
      expect(body).toEqual({ error: "invalid_scope" });
    }
    expect(w.store.calls).not.toContain("rotateRefresh");
    const plain = await refreshWith(w, old.refresh_token);
    expect(plain.body.scope).toBe(READ_ONLY);
    const at = openAccess(plain.body.access_token as string, w.config, w.rt)!;
    expect(at.sc).toBe(READ_ONLY);
  });

  it("report_outcome with an old (read-only) token stores nothing and says to reconnect; reads still work", async () => {
    const w = world();
    const old = await connect(w, "passport:read offline_access");
    const { result, saveOutcome, loadHand } = await report(w, old.access_token);
    expect(result.isError).toBe(false);
    expect(result.structuredContent.stored).toBe(false);
    expect(result.structuredContent.message).toContain("沒有存下來");
    expect(result.structuredContent.message).toContain("中斷");
    expect(result.structuredContent.message).toContain("重新連接");
    expect(saveOutcome).not.toHaveBeenCalled();
    expect(loadHand).not.toHaveBeenCalled();

    // The same token still reads the passport and still lists report_outcome.
    const { deps } = bearerDeps(w);
    const list = await handleBearerMcpRequest(
      mcpRequest(rpc("tools/list"), {
        authorization: `Bearer ${old.access_token}`,
      }),
      deps,
    );
    expect(list.status).toBe(200);
    const tools = (
      (await list.json()) as { result: { tools: { name: string }[] } }
    ).result.tools.map((t) => t.name);
    expect(tools).toContain("report_outcome");
  });

  it("an access token minted before passport:report (sc without it) is read-only for report_outcome", async () => {
    const w = world();
    const old = await connect(w, "passport:read");
    const { result, saveOutcome } = await report(w, old.access_token);
    expect(result.structuredContent.stored).toBe(false);
    expect(result.structuredContent.message).toContain("重新連接");
    expect(saveOutcome).not.toHaveBeenCalled();
  });

  it("report_outcome with passport:report reaches the store path", async () => {
    const w = world();
    const fresh = await connect(w, CLAUDE_SCOPE);
    const { result, loadHand } = await report(w, fresh.access_token);
    // No scan in this fixture, so it stops at 「還沒有手型掃描紀錄」, past the scope gate.
    expect(loadHand).toHaveBeenCalled();
    expect(result.structuredContent.stored).toBe(false);
    expect(result.structuredContent.message).toContain("掃描");
    expect(result.structuredContent.message).not.toContain("中斷");
  });
});
