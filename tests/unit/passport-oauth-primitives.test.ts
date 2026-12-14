/**
 * Hand-passport OAuth primitives (candidate, 未拍板): config, canonical
 * resource, sealed tokens, PKCE, clients and registration, metadata, and the
 * redirect / error pages. Pure: injected clock and randomness only.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  canonicalResource,
  readOAuthConfig,
} from "../../src/server/passport-mcp/oauth/config";
import {
  MAX_TOKEN_LENGTH,
  open,
  seal,
} from "../../src/server/passport-mcp/oauth/seal";
import {
  s256Challenge,
  verifyPkce,
} from "../../src/server/passport-mcp/oauth/pkce";
import {
  CIMD_CLIENTS,
  clientIdHash,
  resolveClient,
  validateRegistration,
} from "../../src/server/passport-mcp/oauth/clients";
import {
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  buildWwwAuthenticate,
  metadataResponse,
} from "../../src/server/passport-mcp/oauth/metadata";
import {
  errorPageResponse,
  escapeHtml,
  redirectPageResponse,
  renderErrorPage,
  renderRedirectPage,
} from "../../src/server/passport-mcp/oauth/interstitial";
import {
  CLAUDE_CLIENT,
  CLAUDE_REDIRECT,
  ISSUER,
  KEY_A,
  KEY_B,
  RESOURCE,
  makeConfig,
  makeRuntime,
} from "./fixtures/passport-oauth";

describe("readOAuthConfig", () => {
  const good = {
    PASSPORT_OAUTH_ISSUER: ISSUER,
    PASSPORT_OAUTH_KEYS: `ka:${KEY_A}`,
    NODE_ENV: "production",
  };

  it("reads a valid config: resource, keys in order, DCR off, no allow list", () => {
    const c = readOAuthConfig({
      ...good,
      PASSPORT_OAUTH_KEYS: `k2612:${KEY_A}, k2601:${KEY_B}`,
    })!;
    expect(c.issuer).toBe(ISSUER);
    expect(c.resource).toBe(`${ISSUER}/api/mcp`);
    expect(c.keys.map((k) => k.kid)).toEqual(["k2612", "k2601"]);
    expect(c.keys[0].master.length).toBe(32);
    expect(c.dcrEnabled).toBe(false);
    expect(c.allowedUserIds).toBeNull();
  });

  it("is off (null) when a value is missing", () => {
    expect(readOAuthConfig({})).toBeNull();
    expect(readOAuthConfig({ ...good, PASSPORT_OAUTH_ISSUER: "" })).toBeNull();
    expect(readOAuthConfig({ ...good, PASSPORT_OAUTH_KEYS: "" })).toBeNull();
    expect(readOAuthConfig({ ...good, PASSPORT_OAUTH_KEYS: " , " })).toBeNull();
  });

  it("rejects a bad kid, a short or long key, a duplicate kid, a missing colon", () => {
    const keys = [
      `KA:${KEY_A}`,
      `k-a:${KEY_A}`,
      `${"k".repeat(17)}:${KEY_A}`,
      `ka:${Buffer.alloc(31, 1).toString("base64url")}`,
      `ka:${Buffer.alloc(33, 1).toString("base64url")}`,
      `ka:${KEY_A},ka:${KEY_B}`,
      KEY_A,
      `ka:${KEY_A}:x`,
      `ka:${Buffer.alloc(32, 1).toString("base64")}`, // padded base64
    ];
    for (const k of keys) {
      expect(
        readOAuthConfig({ ...good, PASSPORT_OAUTH_KEYS: k }),
        k,
      ).toBeNull();
    }
  });

  it("rejects an issuer with a path, a trailing slash, a query or http in production", () => {
    for (const issuer of [
      `${ISSUER}/`,
      `${ISSUER}/app`,
      `${ISSUER}?x=1`,
      `${ISSUER}#f`,
      "https://PALMATE.example",
      "https://palmate.example:443",
      "http://palmate.example",
      "http://localhost:3000",
      "ftp://palmate.example",
      "not a url",
    ]) {
      expect(
        readOAuthConfig({ ...good, PASSPORT_OAUTH_ISSUER: issuer }),
        issuer,
      ).toBeNull();
    }
  });

  it("allows http://localhost outside production, or with the local switch off Vercel", () => {
    const local = { ...good, PASSPORT_OAUTH_ISSUER: "http://localhost:3000" };
    expect(readOAuthConfig({ ...local, NODE_ENV: "development" })?.issuer).toBe(
      "http://localhost:3000",
    );
    expect(
      readOAuthConfig({ ...local, PASSPORT_OAUTH_ALLOW_HTTP_LOCALHOST: "1" })
        ?.resource,
    ).toBe("http://localhost:3000/api/mcp");
    expect(
      readOAuthConfig({
        ...local,
        PASSPORT_OAUTH_ALLOW_HTTP_LOCALHOST: "1",
        VERCEL: "1",
      }),
    ).toBeNull();
    expect(
      readOAuthConfig({
        ...good,
        NODE_ENV: "development",
        PASSPORT_OAUTH_ISSUER: "http://evil.example",
      }),
    ).toBeNull();
  });

  it("reads the DCR switch and the emergency allow list", () => {
    const c = readOAuthConfig({
      ...good,
      PASSPORT_OAUTH_DCR: "1",
      PASSPORT_OAUTH_USERS: " u1 , u2 ,",
    })!;
    expect(c.dcrEnabled).toBe(true);
    expect([...c.allowedUserIds!]).toEqual(["u1", "u2"]);
    expect(
      readOAuthConfig({ ...good, PASSPORT_OAUTH_DCR: "true" })!.dcrEnabled,
    ).toBe(false);
  });
});

describe("canonicalResource", () => {
  it("lower-cases scheme and host, drops default port, trailing slash and fragment", () => {
    const want = "https://palmate.example/api/mcp";
    for (const v of [
      "https://palmate.example/api/mcp",
      "HTTPS://Palmate.Example/api/mcp",
      "https://palmate.example:443/api/mcp",
      "https://palmate.example/api/mcp/",
      "https://palmate.example/api/mcp#frag",
    ]) {
      expect(canonicalResource(v), v).toBe(want);
    }
    expect(canonicalResource("https://palmate.example/")).toBe(
      "https://palmate.example",
    );
  });

  it("keeps different paths, ports and cases in the path apart", () => {
    expect(canonicalResource("https://palmate.example/api/MCP")).not.toBe(
      RESOURCE,
    );
    expect(canonicalResource("https://palmate.example/api/mcp2")).not.toBe(
      RESOURCE,
    );
    expect(canonicalResource("https://palmate.example:8443/api/mcp")).not.toBe(
      RESOURCE,
    );
  });

  it("refuses non-http schemes, credentials and garbage", () => {
    expect(canonicalResource("javascript:alert(1)")).toBeNull();
    expect(canonicalResource("https://u:p@palmate.example/api/mcp")).toBeNull();
    expect(canonicalResource("")).toBeNull();
  });
});

describe("seal / open", () => {
  const schema = z.strictObject({ a: z.string(), n: z.number() });
  const rt = makeRuntime();
  const config = makeConfig();

  it("round-trips, with the <T>.<kid>.<B> shape", () => {
    const t = seal("pat1", { a: "x", n: 1 }, config, rt);
    expect(t).toMatch(/^pat1\.ka\.[A-Za-z0-9_-]+$/);
    expect(open("pat1", t, config, schema)).toEqual({ a: "x", n: 1 });
  });

  it("is randomised by the IV: same payload, different tokens", () => {
    const a = seal("pat1", { a: "x", n: 1 }, config, rt);
    const b = seal("pat1", { a: "x", n: 1 }, config, rt);
    expect(a).not.toBe(b);
  });

  it("refuses another type, even with the prefix rewritten (separate subkeys + AAD)", () => {
    const t = seal("pco1", { a: "x", n: 1 }, config, rt);
    expect(open("pat1", t, config, schema)).toBeNull();
    expect(open("pat1", t.replace(/^pco1/, "pat1"), config, schema)).toBeNull();
  });

  it("refuses any flipped byte, a changed kid, and a non-canonical encoding", () => {
    const t = seal("pat1", { a: "x", n: 1 }, config, rt);
    const [type, kid, b] = t.split(".") as [string, string, string];
    const raw = Buffer.from(b, "base64url");
    for (let i = 0; i < raw.length; i += 7) {
      const copy = Buffer.from(raw);
      copy[i] = copy[i]! ^ 0x01;
      expect(
        open(
          "pat1",
          `${type}.${kid}.${copy.toString("base64url")}`,
          config,
          schema,
        ),
      ).toBeNull();
    }
    const two = makeConfig({ PASSPORT_OAUTH_KEYS: `ka:${KEY_A},kb:${KEY_A}` });
    // Same master under another kid: AAD differs, so it still fails.
    expect(open("pat1", `${type}.kb.${b}`, two, schema)).toBeNull();
    expect(open("pat1", `${t}=`, config, schema)).toBeNull();
    expect(open("pat1", `${t}.x`, config, schema)).toBeNull();
  });

  it("refuses a kid not in the keyring and an overlong token", () => {
    const t = seal("pat1", { a: "x", n: 1 }, config, rt);
    const other = makeConfig({ PASSPORT_OAUTH_KEYS: `kb:${KEY_B}` });
    expect(open("pat1", t, other, schema)).toBeNull();
    const long = `pat1.ka.${"A".repeat(MAX_TOKEN_LENGTH)}`;
    expect(open("pat1", long, config, schema)).toBeNull();
    expect(() =>
      seal("pat1", { a: "x".repeat(MAX_TOKEN_LENGTH), n: 1 }, config, rt),
    ).toThrow();
  });

  it("supports rotation: signs with the first key, verifies with every key", () => {
    const oldCfg = makeConfig({ PASSPORT_OAUTH_KEYS: `kb:${KEY_B}` });
    const oldToken = seal("pat1", { a: "o", n: 2 }, oldCfg, rt);
    const rotated = makeConfig({
      PASSPORT_OAUTH_KEYS: `ka:${KEY_A},kb:${KEY_B}`,
    });
    expect(open("pat1", oldToken, rotated, schema)).toEqual({
      a: "o",
      n: 2,
    });
    expect(seal("pat1", { a: "n", n: 3 }, rotated, rt)).toMatch(/^pat1\.ka\./);
    // Same kid, different key material: refused.
    const swapped = makeConfig({ PASSPORT_OAUTH_KEYS: `kb:${KEY_A}` });
    expect(open("pat1", oldToken, swapped, schema)).toBeNull();
  });

  it("refuses a payload with an extra field (strict schema)", () => {
    const t = seal("pat1", { a: "x", n: 1, extra: true }, config, rt);
    expect(open("pat1", t, config, schema)).toBeNull();
  });

  it("is bound to the issuer: the same key under another issuer opens nothing (hardening)", () => {
    // Preview and Production given the same PASSPORT_OAUTH_KEYS by mistake.
    const preview = makeConfig({
      PASSPORT_OAUTH_ISSUER: "https://preview.example",
    });
    const prod = makeConfig({ PASSPORT_OAUTH_ISSUER: "https://prod.example" });
    expect(preview.keys[0].master.equals(prod.keys[0].master)).toBe(true);
    for (const type of ["pcl1", "pct1", "pco1", "pat1", "prt1"] as const) {
      const t = seal(type, { a: "x", n: 1 }, preview, rt);
      expect(open(type, t, preview, schema)).toEqual({ a: "x", n: 1 });
      expect(open(type, t, prod, schema)).toBeNull();
    }
  });
});

describe("PKCE", () => {
  it("matches the RFC 7636 appendix B vector", () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    expect(s256Challenge(verifier)).toBe(challenge);
    expect(verifyPkce(verifier, challenge)).toBe(true);
  });

  it("refuses a wrong verifier and bad lengths or characters", () => {
    const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    expect(
      verifyPkce("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXl", challenge),
    ).toBe(false);
    const v42 = "a".repeat(42);
    const v43 = "a".repeat(43);
    const v128 = "a".repeat(128);
    const v129 = "a".repeat(129);
    expect(verifyPkce(v42, s256Challenge(v42))).toBe(false);
    expect(verifyPkce(v43, s256Challenge(v43))).toBe(true);
    expect(verifyPkce(v128, s256Challenge(v128))).toBe(true);
    expect(verifyPkce(v129, s256Challenge(v129))).toBe(false);
    const bad = `${"a".repeat(42)}!`;
    expect(verifyPkce(bad, s256Challenge(bad))).toBe(false);
    expect(verifyPkce(v43, s256Challenge(v43).slice(1))).toBe(false);
    expect(verifyPkce(v43, `${s256Challenge(v43)}=`)).toBe(false);
  });
});

describe("clients", () => {
  const config = makeConfig();
  const rt = makeRuntime();

  it("accepts the Claude CIMD URL exactly and labels it from our snapshot", () => {
    const c = resolveClient(CLAUDE_CLIENT, config)!;
    expect(c).toMatchObject({
      kind: "cimd",
      label: "Claude",
      host: "claude.ai",
      redirectUris: [CLAUDE_REDIRECT],
    });
    expect(Object.keys(CIMD_CLIENTS)).toEqual([CLAUDE_CLIENT]);
  });

  it("refuses near misses: one character, trailing slash, case, query", () => {
    for (const id of [
      `${CLAUDE_CLIENT}x`,
      `${CLAUDE_CLIENT}/`,
      CLAUDE_CLIENT.replace("claude", "Claude"),
      `${CLAUDE_CLIENT}?a=1`,
      "https://evil.example/oauth/mcp-oauth-client-metadata",
      "",
      "toString",
      "__proto__",
    ]) {
      expect(resolveClient(id, config), id).toBeNull();
    }
    expect(resolveClient(null, config)).toBeNull();
  });

  it("refuses pcl1 client ids while DCR is off, accepts them when on", () => {
    const on = makeConfig({ PASSPORT_OAUTH_DCR: "1" });
    const reg = validateRegistration(
      {
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify({
          redirect_uris: [CLAUDE_REDIRECT],
          client_name: "Anything",
        }),
      },
      on,
      rt,
    );
    expect(reg.status).toBe(201);
    const id = reg.body!.client_id as string;
    expect(id).toMatch(/^pcl1\.ka\./);
    expect(reg.body).not.toHaveProperty("client_name");
    expect(resolveClient(id, on)).toMatchObject({
      kind: "dcr",
      label: "Claude",
      host: "claude.ai",
      redirectUris: [CLAUDE_REDIRECT],
    });
    expect(resolveClient(id, config)).toBeNull();
  });

  it("refuses a sealed pcl1 whose redirect URIs are outside the allow list", () => {
    const on = makeConfig({ PASSPORT_OAUTH_DCR: "1" });
    const forged = seal(
      "pcl1",
      { ru: ["https://evil.example/cb"], iat: 1 },
      on,
      rt,
    );
    expect(resolveClient(forged, on)).toBeNull();
  });

  it("hashes client ids for tokens", () => {
    expect(clientIdHash(CLAUDE_CLIENT)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("validateRegistration", () => {
  const on = makeConfig({ PASSPORT_OAUTH_DCR: "1" });
  const rt = makeRuntime();
  const reg = (body: unknown, contentType = "application/json") =>
    validateRegistration(
      {
        contentType,
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
      on,
      rt,
    );

  it("is 404 while DCR is off", () => {
    expect(
      validateRegistration(
        { contentType: "application/json", body: "{}" },
        makeConfig(),
        rt,
      ).status,
    ).toBe(404);
  });

  it("returns the RFC 7591 fields, no registration_access_token", () => {
    const r = reg({ redirect_uris: [CLAUDE_REDIRECT] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      client_id_issued_at: Math.floor(rt.now() / 1000),
      redirect_uris: [CLAUDE_REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    expect(r.body).not.toHaveProperty("registration_access_token");
  });

  it("refuses redirect URIs outside the allow list", () => {
    expect(
      reg({ redirect_uris: ["https://claude.com/api/mcp/auth_callback"] }).body,
    ).toEqual({
      error: "invalid_redirect_uri",
    });
    expect(
      reg({ redirect_uris: [CLAUDE_REDIRECT, "https://evil.example"] }).status,
    ).toBe(400);
    expect(reg({ redirect_uris: [] }).body).toEqual({
      error: "invalid_redirect_uri",
    });
    expect(reg({ redirect_uris: Array(5).fill(CLAUDE_REDIRECT) }).status).toBe(
      400,
    );
  });

  it("refuses other auth methods, grant types and response types", () => {
    const base = { redirect_uris: [CLAUDE_REDIRECT] };
    for (const extra of [
      { token_endpoint_auth_method: "client_secret_basic" },
      { grant_types: ["implicit"] },
      { grant_types: [] },
      { response_types: ["token"] },
    ]) {
      expect(reg({ ...base, ...extra }).body, JSON.stringify(extra)).toEqual({
        error: "invalid_client_metadata",
      });
    }
    expect(
      reg({
        ...base,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
      }).status,
    ).toBe(201);
  });

  it("refuses non-JSON, bad JSON and a body over 8 KB", () => {
    expect(reg({ redirect_uris: [CLAUDE_REDIRECT] }, "text/plain").status).toBe(
      400,
    );
    expect(reg("{not json").status).toBe(400);
    expect(
      reg({ redirect_uris: [CLAUDE_REDIRECT], pad: "x".repeat(9000) }).status,
    ).toBe(400);
  });
});

describe("metadata", () => {
  it("protected resource metadata names the exact resource and one AS", () => {
    expect(buildProtectedResourceMetadata(makeConfig())).toEqual({
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      scopes_supported: ["passport:read", "passport:report"],
      bearer_methods_supported: ["header"],
      resource_name: "Palmate 手型護照",
    });
  });

  it("authorization server metadata declares none, S256 and CIMD; no DCR by default", () => {
    const m = buildAuthorizationServerMetadata(makeConfig());
    expect(m).toEqual({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth/authorize`,
      token_endpoint: `${ISSUER}/api/oauth/token`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: ["passport:read", "passport:report", "offline_access"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect(m).not.toHaveProperty("registration_endpoint");
    expect(
      buildAuthorizationServerMetadata(makeConfig({ PASSPORT_OAUTH_DCR: "1" })),
    ).toHaveProperty("registration_endpoint", `${ISSUER}/api/oauth/register`);
  });

  it("builds the three WWW-Authenticate challenges", () => {
    const c = makeConfig();
    const rm = `resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/api/mcp"`;
    // Both resource scopes: Claude requests the 401's scope (2026-12-15).
    const sc = `scope="passport:read passport:report"`;
    expect(buildWwwAuthenticate(c, "missing")).toBe(`Bearer ${rm}, ${sc}`);
    expect(buildWwwAuthenticate(c, "invalid_token")).toBe(
      `Bearer error="invalid_token", ${rm}, ${sc}`,
    );
    expect(buildWwwAuthenticate(c, "insufficient_scope")).toBe(
      `Bearer error="insufficient_scope", ${sc}, ${rm}`,
    );
  });

  it("serves metadata as public, cacheable JSON with open CORS", async () => {
    const r = metadataResponse({ a: 1 });
    expect(r.headers.get("content-type")).toBe("application/json");
    expect(r.headers.get("cache-control")).toBe("public, max-age=300");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(await r.json()).toEqual({ a: 1 });
  });
});

describe("redirect and error pages", () => {
  const url = `${CLAUDE_REDIRECT}?code=a&state=%22%3E%3Cscript%3E&iss=x`;

  it("escapes &, \", <, > and '", () => {
    expect(escapeHtml(`&"<>'`)).toBe("&amp;&quot;&lt;&gt;&#39;");
  });

  it("puts the same escaped URL in the meta refresh and the link, with no script", () => {
    const evil = `https://claude.ai/cb?a=1&b="><script>x</script>`;
    const html = renderRedirectPage(evil);
    const escaped = escapeHtml(evil);
    expect(html).toContain(`content="0;url=${escaped}"`);
    expect(html).toContain(`<a href="${escaped}">`);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain(`"><script>`);
    expect(html).toContain("回到 Claude");
    expect(renderRedirectPage(url)).toContain("&amp;state=");
  });

  it("serves 200, no-store, no-referrer", () => {
    const r = redirectPageResponse(url);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(r.headers.get("location")).toBeNull();
  });

  it("error pages never redirect and never link out", () => {
    const html = renderErrorPage("invalid_link");
    expect(html).not.toMatch(/http-equiv="refresh"/);
    expect(html).not.toMatch(/<a\s/);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("這個連結無法使用");
    const r = errorPageResponse(400, "expired");
    expect(r.status).toBe(400);
    expect(r.headers.get("location")).toBeNull();
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
  });
});
