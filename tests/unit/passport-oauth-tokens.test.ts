/**
 * Hand-passport OAuth (candidate, 未拍板): authorize parameters, consent
 * ticket, and the code / access / refresh token lifetimes from decisions
 * 2026-12-13 (code 120 s + 10 s, access 1 h, refresh 15 d sliding, family
 * 90 d, ticket 10 min).
 */
import { describe, expect, it } from "vitest";
import {
  buildAuthorizeQuery,
  canReport,
  normaliseScope,
  parseAuthorizeRequest,
} from "../../src/server/passport-mcp/oauth/authorize-params";
import {
  TICKET_TTL_S,
  mintTicket,
  requestHash,
  verifyTicket,
} from "../../src/server/passport-mcp/oauth/ticket";
import {
  ACCESS_TTL_S,
  CODE_TTL_S,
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
  refreshExpiry,
} from "../../src/server/passport-mcp/oauth/tokens";
import { clientIdHash } from "../../src/server/passport-mcp/oauth/clients";
import {
  CHALLENGE,
  CLAUDE_CLIENT,
  CLAUDE_REDIRECT,
  ISSUER,
  RESOURCE,
  USER,
  authorizeQuery,
  makeConfig,
  makeRuntime,
} from "./fixtures/passport-oauth";

const config = makeConfig();
const DAY = 24 * 60 * 60;

describe("parseAuthorizeRequest", () => {
  it("accepts Claude's request and normalises scope and resource", () => {
    const r = parseAuthorizeRequest(
      authorizeQuery({ resource: "HTTPS://Palmate.Example/api/mcp/" }),
      config,
    );
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.req).toMatchObject({
      clientId: CLAUDE_CLIENT,
      redirectUri: CLAUDE_REDIRECT,
      state: "st-123",
      codeChallenge: CHALLENGE,
      codeChallengeMethod: "S256",
      resource: RESOURCE,
      scope: "offline_access passport:read",
    });
    expect(r.req.client.label).toBe("Claude");
  });

  it("also reads a page's searchParams record (string or array values)", () => {
    const record = Object.fromEntries(authorizeQuery());
    expect(parseAuthorizeRequest(record, config).kind).toBe("ok");
    expect(
      parseAuthorizeRequest(
        { ...record, redirect_uri: [CLAUDE_REDIRECT, CLAUDE_REDIRECT] },
        config,
      ),
    ).toEqual({ kind: "error-page", reason: "duplicate_param" });
  });

  it("shows an error page, never a redirect, for a bad client or redirect URI", () => {
    const cases: [Record<string, string | null>, string][] = [
      [{ client_id: null }, "unknown_client"],
      [{ client_id: "https://evil.example/meta" }, "unknown_client"],
      [{ client_id: `${CLAUDE_CLIENT}/` }, "unknown_client"],
      [{ redirect_uri: null }, "bad_redirect_uri"],
      [{ redirect_uri: `${CLAUDE_REDIRECT}/` }, "bad_redirect_uri"],
      [
        { redirect_uri: "https://claude.ai/api/mcp/auth_callbacK" },
        "bad_redirect_uri",
      ],
      [{ redirect_uri: "https://evil.example/cb" }, "bad_redirect_uri"],
      // Even with every other parameter wrong too: no URL is built.
      [
        {
          redirect_uri: "https://evil.example/cb",
          response_type: "token",
          resource: null,
        },
        "bad_redirect_uri",
      ],
    ];
    for (const [overrides, reason] of cases) {
      const r = parseAuthorizeRequest(authorizeQuery(overrides), config);
      expect(r, JSON.stringify(overrides)).toEqual({
        kind: "error-page",
        reason,
      });
      expect(JSON.stringify(r)).not.toContain("http");
    }
    const dup = authorizeQuery();
    dup.append("client_id", CLAUDE_CLIENT);
    expect(parseAuthorizeRequest(dup, config).kind).toBe("error-page");
  });

  it("redirects other errors back with error, the original state and iss", () => {
    const cases: [Record<string, string | null>, string][] = [
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ response_type: null }, "unsupported_response_type"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge_method: null }, "invalid_request"],
      [{ code_challenge: null }, "invalid_request"],
      [{ code_challenge: CHALLENGE.slice(1) }, "invalid_request"],
      [{ code_challenge: `${CHALLENGE.slice(1)}+` }, "invalid_request"],
      [{ resource: null }, "invalid_target"],
      [{ resource: "https://palmate.example/api/other" }, "invalid_target"],
      [{ resource: "https://evil.example/api/mcp" }, "invalid_target"],
      [{ scope: "passport:read admin" }, "invalid_scope"],
      [{ scope: "openid" }, "invalid_scope"],
    ];
    for (const [overrides, error] of cases) {
      const r = parseAuthorizeRequest(
        authorizeQuery({ state: "a b&c=d", ...overrides }),
        config,
      );
      expect(r.kind, JSON.stringify(overrides)).toBe("redirect-error");
      if (r.kind !== "redirect-error") continue;
      expect(r.error).toBe(error);
      const u = new URL(r.url);
      expect(`${u.origin}${u.pathname}`).toBe(CLAUDE_REDIRECT);
      expect(u.searchParams.get("error")).toBe(error);
      expect(u.searchParams.get("state")).toBe("a b&c=d");
      expect(u.searchParams.get("iss")).toBe(ISSUER);
      expect(u.searchParams.has("code")).toBe(false);
    }
  });

  it("refuses a state over 1024 characters without echoing it", () => {
    const ok = parseAuthorizeRequest(
      authorizeQuery({ state: "s".repeat(1024) }),
      config,
    );
    expect(ok.kind).toBe("ok");
    const r = parseAuthorizeRequest(
      authorizeQuery({ state: "s".repeat(1025) }),
      config,
    );
    expect(r.kind).toBe("redirect-error");
    if (r.kind !== "redirect-error") return;
    expect(r.error).toBe("invalid_request");
    expect(new URL(r.url).searchParams.has("state")).toBe(false);
  });

  it("refuses a state outside printable ASCII (RFC 6749 VSCHAR) without echoing it", () => {
    // Each would pass the GET but change in the consent form: CR/LF are
    // normalised, a lone surrogate becomes U+FFFD, 1024 CJK characters make a
    // body over MAX_FORM_BYTES. Refused up front (hardening 2026-12-13).
    for (const state of [
      "a\nb",
      "a\rb",
      "a\tb",
      "x\u0000",
      "a\uD800b",
      "手",
      "手".repeat(1024),
      "\u007F",
    ]) {
      const r = parseAuthorizeRequest(authorizeQuery({ state }), config);
      expect(r.kind, JSON.stringify(state)).toBe("redirect-error");
      if (r.kind !== "redirect-error") continue;
      expect(r.error).toBe("invalid_request");
      expect(new URL(r.url).searchParams.has("state")).toBe(false);
    }
    for (const state of [" ~!\"#%&'()*+,-./:;<=>?@[\\]^_`{|}", ""]) {
      const r = parseAuthorizeRequest(authorizeQuery({ state }), config);
      expect(r.kind, JSON.stringify(state)).toBe("ok");
      if (r.kind === "ok") expect(r.req.state).toBe(state);
    }
  });

  it("keeps state absent when the client sent none, and defaults the scope", () => {
    const r = parseAuthorizeRequest(
      authorizeQuery({ state: null, scope: null }),
      config,
    );
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.req.state).toBeNull();
    // No scope asked: every resource scope (2026-12-15, option B).
    expect(r.req.scope).toBe("passport:read passport:report");
  });

  it("refuses duplicated non-client parameters with invalid_request", () => {
    const q = authorizeQuery();
    q.append("scope", "passport:read");
    const r = parseAuthorizeRequest(q, config);
    expect(r).toMatchObject({
      kind: "redirect-error",
      error: "invalid_request",
    });
  });

  it("normalises scope: sorted, deduplicated, passport:read always granted", () => {
    expect(normaliseScope("passport:read  passport:read offline_access")).toBe(
      "offline_access passport:read",
    );
    expect(normaliseScope("passport:write")).toBeNull();
    expect(normaliseScope("passport:read admin")).toBeNull();
  });

  it("passport:report (option B): granted when no resource scope is named, or when asked; never when only read is asked", () => {
    // Nothing, or only offline_access: every resource scope.
    expect(normaliseScope(null)).toBe("passport:read passport:report");
    expect(normaliseScope("")).toBe("passport:read passport:report");
    expect(normaliseScope("offline_access")).toBe(
      "offline_access passport:read passport:report",
    );
    // What claude.ai sends now: the 401's scope plus offline_access.
    expect(normaliseScope("passport:read passport:report offline_access")).toBe(
      "offline_access passport:read passport:report",
    );
    // Report alone still reads: every tool needs passport:read.
    expect(normaliseScope("passport:report")).toBe(
      "passport:read passport:report",
    );
    // Read only, as every client asked before 2026-12-15: no report.
    expect(normaliseScope("passport:read")).toBe("passport:read");
    expect(normaliseScope("passport:read offline_access")).toBe(
      "offline_access passport:read",
    );
    expect(canReport("offline_access passport:read")).toBe(false);
    expect(canReport("offline_access passport:read passport:report")).toBe(
      true,
    );
  });

  it("rebuilds the authorize query from validated fields only", () => {
    const q = authorizeQuery();
    q.set("prompt", "none");
    q.set("junk", "x".repeat(500));
    const r = parseAuthorizeRequest(q, config);
    if (r.kind !== "ok") throw new Error("expected ok");
    const rebuilt = new URLSearchParams(buildAuthorizeQuery(r.req));
    expect([...rebuilt.keys()].sort()).toEqual(
      [
        "client_id",
        "code_challenge",
        "code_challenge_method",
        "redirect_uri",
        "resource",
        "response_type",
        "scope",
        "state",
      ].sort(),
    );
    expect(parseAuthorizeRequest(rebuilt, config)).toEqual(r);
  });
});

describe("consent ticket", () => {
  const parsed = parseAuthorizeRequest(authorizeQuery(), config);
  if (parsed.kind !== "ok") throw new Error("fixture");
  const req = parsed.req;

  it("requestHash changes when any parameter changes", () => {
    const base = requestHash(req);
    const variants = [
      { ...req, clientId: "x" },
      { ...req, redirectUri: "x" },
      { ...req, state: "other" },
      { ...req, state: null },
      { ...req, codeChallenge: "x" },
      { ...req, resource: "x" },
      { ...req, scope: "passport:read" },
    ];
    for (const v of variants) expect(requestHash(v)).not.toBe(base);
  });

  it("verifies for the same user and request until 10 minutes have passed", () => {
    const rt = makeRuntime();
    const rq = requestHash(req);
    const t = mintTicket({ uid: USER, rq }, config, rt);
    expect(t).toMatch(/^pct1\./);
    expect(verifyTicket(t, { uid: USER, rq }, config, rt)).toBe(true);
    rt.advance(TICKET_TTL_S - 1);
    expect(verifyTicket(t, { uid: USER, rq }, config, rt)).toBe(true);
    rt.advance(1);
    expect(verifyTicket(t, { uid: USER, rq }, config, rt)).toBe(false);
  });

  it("refuses another user, another request, garbage and other token types", () => {
    const rt = makeRuntime();
    const rq = requestHash(req);
    const t = mintTicket({ uid: USER, rq }, config, rt);
    expect(verifyTicket(t, { uid: "someone-else", rq }, config, rt)).toBe(
      false,
    );
    expect(
      verifyTicket(
        t,
        { uid: USER, rq: requestHash({ ...req, state: "x" }) },
        config,
        rt,
      ),
    ).toBe(false);
    expect(verifyTicket(undefined, { uid: USER, rq }, config, rt)).toBe(false);
    expect(verifyTicket("pct1.ka.AAAA", { uid: USER, rq }, config, rt)).toBe(
      false,
    );
  });

  it("refuses a ticket issued more than 30 s in the future", () => {
    const issuer = makeRuntime();
    issuer.advance(31);
    const rq = requestHash(req);
    const t = mintTicket({ uid: USER, rq }, config, issuer);
    const verifier = makeRuntime();
    expect(verifyTicket(t, { uid: USER, rq }, config, verifier)).toBe(false);
    verifier.advance(1);
    expect(verifyTicket(t, { uid: USER, rq }, config, verifier)).toBe(true);
  });
});

describe("authorization code", () => {
  const input = {
    uid: USER,
    clientId: CLAUDE_CLIENT,
    redirectUri: CLAUDE_REDIRECT,
    codeChallenge: CHALLENGE,
    resource: RESOURCE,
    scope: "offline_access passport:read",
  };

  it("carries every field the token endpoint needs, client id hashed", () => {
    const rt = makeRuntime();
    const { code, payload } = mintCode(input, config, rt);
    expect(code).toMatch(/^pco1\.ka\./);
    expect(payload).toMatchObject({
      cid: clientIdHash(CLAUDE_CLIENT),
      ru: CLAUDE_REDIRECT,
      cc: CHALLENGE,
      res: RESOURCE,
      sc: "offline_access passport:read",
      uid: USER,
    });
    expect(payload.jti).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(payload.exp - payload.iat).toBe(CODE_TTL_S);
    expect(code).not.toContain(USER);
    expect(openCode(code, config, rt)).toEqual(payload);
  });

  it("opens until exp + 10 s, and its store row expires at exp + 10 s too", () => {
    const rt = makeRuntime();
    const { code, payload } = mintCode(input, config, rt);
    rt.advance(CODE_TTL_S + 9);
    expect(openCode(code, config, rt)).not.toBeNull();
    rt.advance(1);
    expect(openCode(code, config, rt)).toBeNull();
    expect(codeRowExpiry(payload).getTime()).toBe((payload.exp + 10) * 1000);
  });

  it("refuses a code issued more than 30 s ahead of our clock", () => {
    const ahead = makeRuntime();
    ahead.advance(31);
    const { code } = mintCode(input, config, ahead);
    expect(openCode(code, config, makeRuntime())).toBeNull();
    const slightly = makeRuntime();
    slightly.advance(30);
    expect(
      openCode(mintCode(input, config, slightly).code, config, makeRuntime()),
    ).not.toBeNull();
  });

  it("hashes tokens to 43-char base64url", () => {
    expect(hashToken("abc")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashToken("abc")).not.toBe(hashToken("abd"));
  });
});

describe("access token", () => {
  const fam = "f".repeat(22);
  const base = { sub: USER, cid: "cid", sc: "passport:read", fam };

  it("lives one hour, bound to our audience and issuer", () => {
    const rt = makeRuntime();
    const { token, payload, expiresIn } = mintAccess(
      { ...base, notAfter: Number.MAX_SAFE_INTEGER },
      config,
      rt,
    );
    expect(token).toMatch(/^pat1\.ka\./);
    expect(payload.aud).toBe(RESOURCE);
    expect(payload.iss).toBe(ISSUER);
    expect(expiresIn).toBe(ACCESS_TTL_S);
    rt.advance(ACCESS_TTL_S - 1);
    expect(openAccess(token, config, rt)).toEqual(payload);
    rt.advance(1);
    expect(openAccess(token, config, rt)).toBeNull();
  });

  it("never outlives its grant", () => {
    const rt = makeRuntime();
    const now = Math.floor(rt.now() / 1000);
    const { payload, expiresIn } = mintAccess(
      { ...base, notAfter: now + 600 },
      config,
      rt,
    );
    expect(payload.exp).toBe(now + 600);
    expect(expiresIn).toBe(600);
  });

  it("is refused by a deployment with another issuer or resource", () => {
    const rt = makeRuntime();
    const { token } = mintAccess(
      { ...base, notAfter: Number.MAX_SAFE_INTEGER },
      config,
      rt,
    );
    const other = makeConfig({
      PASSPORT_OAUTH_ISSUER: "https://preview.example",
    });
    expect(openAccess(token, other, rt)).toBeNull();
  });

  it("is refused when issued more than 30 s ahead", () => {
    const ahead = makeRuntime();
    ahead.advance(31);
    const { token } = mintAccess(
      { ...base, notAfter: Number.MAX_SAFE_INTEGER },
      config,
      ahead,
    );
    expect(openAccess(token, config, makeRuntime())).toBeNull();
  });
});

describe("refresh token", () => {
  const fam = "f".repeat(22);
  const base = {
    sub: USER,
    cid: "cid",
    sc: "offline_access passport:read",
    res: RESOURCE,
    fam,
  };

  it("exp = min(now + 15 d, fiat + 90 d)", () => {
    expect(refreshExpiry(1000, 1000)).toBe(1000 + REFRESH_TTL_S);
    expect(refreshExpiry(1000 + 80 * DAY, 1000)).toBe(1000 + FAMILY_MAX_S);
    expect(REFRESH_TTL_S).toBe(15 * DAY);
    expect(FAMILY_MAX_S).toBe(90 * DAY);
  });

  it("slides 15 days from each refresh, and opens until then", () => {
    const rt = makeRuntime();
    const fiat = Math.floor(rt.now() / 1000);
    const first = mintRefresh({ ...base, fiat }, config, rt)!;
    expect(first.payload.exp).toBe(fiat + 15 * DAY);
    rt.advance(10 * DAY);
    const second = mintRefresh({ ...base, fiat }, config, rt)!;
    expect(second.payload.exp).toBe(fiat + 25 * DAY);
    expect(second.payload.jti).not.toBe(first.payload.jti);
    expect(second.payload.fam).toBe(fam);
    rt.advance(15 * DAY - 1);
    expect(openRefresh(second.token, config, rt)).not.toBeNull();
    rt.advance(1);
    expect(openRefresh(second.token, config, rt)).toBeNull();
  });

  it("caps the family at 90 days, and refuses to mint at or past the cap", () => {
    const rt = makeRuntime();
    const fiat = Math.floor(rt.now() / 1000);
    rt.advance(85 * DAY);
    expect(mintRefresh({ ...base, fiat }, config, rt)!.payload.exp).toBe(
      fiat + 90 * DAY,
    );
    rt.advance(5 * DAY);
    expect(mintRefresh({ ...base, fiat }, config, rt)).toBeNull();
  });

  it("is not accepted as an access token or a code", () => {
    const rt = makeRuntime();
    const { token } = mintRefresh(
      { ...base, fiat: Math.floor(rt.now() / 1000) },
      config,
      rt,
    )!;
    expect(openAccess(token, config, rt)).toBeNull();
    expect(openCode(token, config, rt)).toBeNull();
  });
});
