/**
 * The Next.js route handlers of the hand-passport OAuth flow (stage 2;
 * candidate, 未拍板), run for real with the environment stubbed and every
 * database factory replaced by a fake: the in-memory grant store, an
 * always-allow limiter, a recorded activity write. The whole Claude-side
 * dance runs through the real handlers: consent POST → code → token → MCP.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  store: null as unknown,
  storeCalls: 0,
  limiterCalls: [] as string[],
  activity: [] as string[],
  userId: null as string | null,
  locale: "zh-TW" as "zh-TW" | "en",
  getDbCalls: 0,
  hand: null as unknown,
}));

vi.mock("../../src/server/passport-mcp/oauth/drizzle-grant-store", () => ({
  createDrizzleGrantStore: () => {
    state.storeCalls += 1;
    return state.store;
  },
}));
vi.mock("../../src/server/analysis/drizzle-rate-limiter", () => ({
  createDrizzleRateLimiter: (opts: { keyPrefix: string }) => ({
    allow: async (key: string) => {
      state.limiterCalls.push(`${opts.keyPrefix}${key}`);
      return true;
    },
  }),
}));
vi.mock("../../src/server/account/activity", () => ({
  recordAssistantActivity: async (_db: unknown, userId: string) => {
    state.activity.push(userId);
  },
}));
vi.mock("../../src/db/client", () => ({
  getDb: () => {
    state.getDbCalls += 1;
    return {};
  },
}));
vi.mock("../../src/server/passport-mcp/load", () => ({
  createLoadHand: () => async () => state.hand,
}));
vi.mock("../../src/auth", () => ({
  auth: async () => (state.userId ? { user: { id: state.userId } } : null),
  signIn: async () => {},
  signOut: async () => {},
}));
vi.mock("../../src/server/i18n/getLocale", () => ({
  getLocale: async () => state.locale,
}));

import * as mcpRoute from "../../src/app/api/mcp/route";
import * as legacyRoute from "../../src/app/api/mcp/[key]/route";
import * as authorizeRoute from "../../src/app/api/oauth/authorize/route";
import * as tokenRoute from "../../src/app/api/oauth/token/route";
import * as registerRoute from "../../src/app/api/oauth/register/route";
import * as asMetaRoute from "../../src/app/api/oauth/metadata/authorization-server/route";
import * as prmRoute from "../../src/app/api/oauth/metadata/protected-resource/route";
import { buildAuthorizePageModel } from "../../src/server/passport-mcp/oauth/authorize-page";
import {
  readOAuthConfig,
  systemRuntime,
} from "../../src/server/passport-mcp/oauth/config";
import { s256Challenge } from "../../src/server/passport-mcp/oauth/pkce";
import { mintPassportKey } from "../../src/server/passport-mcp/link";
import { en, zhTW } from "../../src/lib/copy/oauth";
import { SITE_URL } from "../../src/lib/site";
import { PASSPORT_CARD_URI } from "../../src/server/passport-mcp/card/card-html";
import type { HandRecord } from "../../src/server/passport-mcp/protocol";
import { makeEntry, makeFit, makeMeasurements } from "./analysis-fixtures";
import {
  CLAUDE_CLIENT,
  CLAUDE_REDIRECT,
  ISSUER,
  KEY_A,
  RESOURCE,
  USER,
  authorizeQuery,
  makeMemoryStore,
} from "./fixtures/passport-oauth";

const VERIFIER = "x".repeat(20) + "dBjftJeZ4CVP-mB92K27uhbUJ";
const CHALLENGE = s256Challenge(VERIFIER);

function enableOAuth(extra: Record<string, string> = {}) {
  vi.stubEnv("PASSPORT_OAUTH_ISSUER", ISSUER);
  vi.stubEnv("PASSPORT_OAUTH_KEYS", `ka:${KEY_A}`);
  for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v);
}

beforeEach(() => {
  state.store = makeMemoryStore({ now: () => Date.now() });
  state.storeCalls = 0;
  state.limiterCalls = [];
  state.activity = [];
  state.userId = USER;
  state.locale = "zh-TW";
  state.getDbCalls = 0;
  state.hand = null;
  vi.stubEnv("PASSPORT_OAUTH_ISSUER", "");
  vi.stubEnv("PASSPORT_OAUTH_KEYS", "");
  vi.stubEnv("PASSPORT_OAUTH_DCR", "");
  vi.stubEnv("PASSPORT_OAUTH_USERS", "");
});
afterEach(() => vi.unstubAllEnvs());

function mcpPost(
  body: unknown,
  token?: string,
  headers: Record<string, string> = {},
) {
  return new Request(`${ISSUER}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const rpc = (method: string, params: object = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  method,
  params,
});

/** The consent form as the page would render it, for the signed-in fake user. */
async function consentForm(
  decision: "allow" | "deny",
): Promise<URLSearchParams> {
  const config = readOAuthConfig({
    PASSPORT_OAUTH_ISSUER: ISSUER,
    PASSPORT_OAUTH_KEYS: `ka:${KEY_A}`,
  });
  const model = await buildAuthorizePageModel({
    query: authorizeQuery({ code_challenge: CHALLENGE }),
    config,
    authConfigured: true,
    getUserId: async () => USER,
    runtime: systemRuntime,
  });
  if (model.kind !== "consent") throw new Error(model.kind);
  const form = new URLSearchParams(model.fields.map(([k, v]) => [k, v]));
  form.set("decision", decision);
  return form;
}

function consentPost(form: URLSearchParams, origin = ISSUER) {
  return new Request(`${ISSUER}/api/oauth/authorize`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form,
  });
}

function redirectTarget(html: string): URL {
  const m = /http-equiv="refresh" content="0;url=([^"]+)"/.exec(html);
  if (!m) throw new Error("no meta refresh");
  return new URL(m[1]!.replace(/&amp;/g, "&"));
}

function tokenPost(body: Record<string, string>) {
  return new Request(`${ISSUER}/api/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
}

async function connect(): Promise<{ at: string; rt: string }> {
  const res = await authorizeRoute.POST(
    consentPost(await consentForm("allow")),
  );
  const code = redirectTarget(await res.text()).searchParams.get("code")!;
  const tok = await tokenRoute.POST(
    tokenPost({
      grant_type: "authorization_code",
      code,
      redirect_uri: CLAUDE_REDIRECT,
      client_id: CLAUDE_CLIENT,
      code_verifier: VERIFIER,
      resource: RESOURCE,
    }),
  );
  expect(tok.status).toBe(200);
  const json = (await tok.json()) as {
    access_token: string;
    refresh_token: string;
  };
  return { at: json.access_token, rt: json.refresh_token };
}

describe("everything is off (404) while the environment is unset", () => {
  it("every new route answers 404 and builds no database client", async () => {
    expect((await mcpRoute.POST(mcpPost(rpc("initialize")))).status).toBe(404);
    expect((await prmRoute.GET()).status).toBe(404);
    expect((await asMetaRoute.GET()).status).toBe(404);
    expect((await tokenRoute.POST(tokenPost({ grant_type: "x" }))).status).toBe(
      404,
    );
    expect(
      (
        await registerRoute.POST(
          new Request(`${ISSUER}/api/oauth/register`, { method: "POST" }),
        )
      ).status,
    ).toBe(404);
    expect(
      (await authorizeRoute.POST(consentPost(new URLSearchParams()))).status,
    ).toBe(404);
    expect(state.storeCalls).toBe(0);
    expect(state.getDbCalls).toBe(0);
  });

  it("a malformed key also keeps it off (fail closed)", async () => {
    vi.stubEnv("PASSPORT_OAUTH_ISSUER", ISSUER);
    vi.stubEnv("PASSPORT_OAUTH_KEYS", "ka:short");
    expect((await prmRoute.GET()).status).toBe(404);
  });
});

describe("POST /api/mcp", () => {
  beforeEach(() => enableOAuth());

  it("without a token: 401 with WWW-Authenticate, even for initialize, and no database work", async () => {
    const res = await mcpRoute.POST(mcpPost(rpc("initialize")));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/api/mcp", scope="passport:read passport:report"`,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(state.storeCalls).toBe(0);
    expect(state.getDbCalls).toBe(0);
    expect(state.limiterCalls).toEqual([]);
  });

  it("GET and DELETE are 405 with Allow: POST", async () => {
    for (const handler of [mcpRoute.GET, mcpRoute.DELETE]) {
      const res = await handler(new Request(`${ISSUER}/api/mcp`));
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });

  it("a foreign browser Origin is 403", async () => {
    const res = await mcpRoute.POST(
      mcpPost(rpc("initialize"), undefined, { origin: "https://evil.example" }),
    );
    expect(res.status).toBe(403);
  });

  it("with a token from the dance: tools/list works uncounted; a tools/call is counted and records activity once it succeeds", async () => {
    const { at } = await connect();
    state.limiterCalls = []; // the token endpoint's own count
    const list = await mcpRoute.POST(mcpPost(rpc("tools/list"), at));
    expect(list.status).toBe(200);
    expect(state.limiterCalls).toEqual([]);
    expect(state.activity).toEqual([]);

    const call = await mcpRoute.POST(
      mcpPost(
        rpc("tools/call", { name: "get_hand_profile", arguments: {} }),
        at,
      ),
    );
    expect(call.status).toBe(200);
    const body = (await call.json()) as { result: { isError: boolean } };
    expect(body.result.isError).toBe(false);
    expect(state.limiterCalls).toEqual([`mcp:${USER}`]);
    expect(state.activity).toEqual([USER]);
  });

  it("a tools/call that fails records no activity", async () => {
    const { at } = await connect();
    const res = await mcpRoute.POST(
      mcpPost(rpc("tools/call", { name: "no_such_tool", arguments: {} }), at),
    );
    expect(res.status).toBe(200);
    expect(state.activity).toEqual([]);
  });

  it("card images and the card's CSP resourceDomains use the issuer, not SITE_URL (red-team 12)", async () => {
    // The test only means something while the two origins differ.
    expect(ISSUER).not.toBe(SITE_URL);
    const base = makeEntry();
    const hand: HandRecord = {
      fit: makeFit({
        results: [
          {
            ...base,
            rank: 1,
            mouse: {
              ...base.mouse,
              slug: "razer-deathadder-v3-pro",
              brand: "Razer",
              model: "DeathAdder V3 Pro",
            },
          },
        ],
      }),
      measurements: makeMeasurements(),
      scan: {
        scannedAt: new Date("2026-12-01T04:00:00Z"),
        calibrationMethod: "card-edge",
      },
    };
    state.hand = hand;
    const { at } = await connect();

    const read = await mcpRoute.POST(
      mcpPost(rpc("resources/read", { uri: PASSPORT_CARD_URI }), at),
    );
    expect(read.status).toBe(200);
    const readBody = (await read.json()) as {
      result: {
        contents: { _meta: { ui: { csp: { resourceDomains: string[] } } } }[];
      };
    };
    expect(readBody.result.contents[0]!._meta.ui.csp.resourceDomains).toEqual([
      ISSUER,
    ]);

    const call = await mcpRoute.POST(
      mcpPost(rpc("tools/call", { name: "recommend", arguments: {} }), at),
    );
    expect(call.status).toBe(200);
    const callBody = (await call.json()) as {
      result: {
        isError: boolean;
        structuredContent: { items: { image: string | null }[] };
      };
    };
    expect(callBody.result.isError).toBe(false);
    const image = callBody.result.structuredContent.items[0]!.image;
    expect(image).not.toBeNull();
    expect(image!.startsWith(`${ISSUER}/images/`)).toBe(true);
  });

  it("a garbage token is 401 invalid_token", async () => {
    const res = await mcpRoute.POST(mcpPost(rpc("tools/list"), "pat1.ka.AAAA"));
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      'error="invalid_token"',
    );
  });
});

describe("the legacy /api/mcp/[key] route still works as before", () => {
  it("stays off (empty 404) without its own secret, whatever the OAuth settings", async () => {
    enableOAuth();
    const res = await legacyRoute.POST(mcpPost(rpc("initialize")), {
      params: Promise.resolve({ key: "anything" }),
    });
    expect(res.status).toBe(404);
  });

  it("counts on its own budget (mcp-legacy:), never the OAuth route's mcp: (hardening 2026-12-13)", async () => {
    const secret = "s".repeat(40);
    vi.stubEnv("PASSPORT_MCP_SECRET", secret);
    vi.stubEnv("PASSPORT_MCP_USERS", USER);
    const key = mintPassportKey(secret, USER);
    const res = await legacyRoute.POST(mcpPost(rpc("initialize")), {
      params: Promise.resolve({ key }),
    });
    expect(res.status).toBe(200);
    expect(state.limiterCalls).toEqual([`mcp-legacy:${USER}`]);

    // The OAuth route, same member: its tools/call lands on mcp:.
    enableOAuth();
    const { at } = await connect();
    state.limiterCalls = [];
    await mcpRoute.POST(
      mcpPost(
        rpc("tools/call", { name: "get_hand_profile", arguments: {} }),
        at,
      ),
    );
    expect(state.limiterCalls).toEqual([`mcp:${USER}`]);
  });
});

describe("metadata routes", () => {
  beforeEach(() => enableOAuth());

  it("serve both documents as public JSON", async () => {
    const prm = await prmRoute.GET();
    expect(prm.status).toBe(200);
    expect(prm.headers.get("access-control-allow-origin")).toBe("*");
    expect(((await prm.json()) as { resource: string }).resource).toBe(
      RESOURCE,
    );
    const as = (await (await asMetaRoute.GET()).json()) as Record<
      string,
      unknown
    >;
    expect(as.issuer).toBe(ISSUER);
    expect(as.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(as.client_id_metadata_document_supported).toBe(true);
    expect(as).not.toHaveProperty("registration_endpoint");
  });

  it("answer a CORS preflight", async () => {
    const res = prmRoute.OPTIONS();
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-methods")).toBe("GET");
  });
});

describe("POST /api/oauth/authorize", () => {
  beforeEach(() => enableOAuth());

  it("allow: a 200 redirect page with no-referrer, carrying code, state and iss", async () => {
    const res = await authorizeRoute.POST(
      consentPost(await consentForm("allow")),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("location")).toBeNull();
    const html = await res.text();
    const target = redirectTarget(html);
    expect(target.origin + target.pathname).toBe(CLAUDE_REDIRECT);
    expect(target.searchParams.get("code")).toMatch(/^pco1\./);
    expect(target.searchParams.get("state")).toBe("st-123");
    expect(target.searchParams.get("iss")).toBe(ISSUER);
    expect(html).toContain(zhTW.interstitial.backTo("Claude"));
  });

  it("deny: access_denied and nothing stored", async () => {
    const res = await authorizeRoute.POST(
      consentPost(await consentForm("deny")),
    );
    expect(redirectTarget(await res.text()).searchParams.get("error")).toBe(
      "access_denied",
    );
    expect(state.storeCalls).toBe(0);
  });

  it("Origin null with Sec-Fetch-Site same-origin passes; a foreign Origin is 403", async () => {
    const form = await consentForm("allow");
    const nullOrigin = new Request(`${ISSUER}/api/oauth/authorize`, {
      method: "POST",
      headers: {
        origin: "null",
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form,
    });
    expect((await authorizeRoute.POST(nullOrigin)).status).toBe(200);
    expect(
      (await authorizeRoute.POST(consentPost(form, "https://evil.example")))
        .status,
    ).toBe(403);
  });

  it("another signed-in user cannot use the ticket", async () => {
    const form = await consentForm("allow");
    state.userId = "someone-else";
    const res = await authorizeRoute.POST(consentPost(form));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("code=");
  });

  it("speaks the visitor's language", async () => {
    state.locale = "en";
    const res = await authorizeRoute.POST(
      consentPost(await consentForm("allow")),
    );
    const html = await res.text();
    expect(html).toContain(en.interstitial.backTo("Claude"));
    expect(html).toContain('lang="en"');
  });
});

describe("POST /api/oauth/token", () => {
  beforeEach(() => enableOAuth());

  it("code → tokens, rate-limited per user (oauth-token:), then refresh rotates", async () => {
    const { rt } = await connect();
    expect(state.limiterCalls).toEqual([`oauth-token:${USER}`]);
    const res = await tokenRoute.POST(
      tokenPost({
        grant_type: "refresh_token",
        refresh_token: rt,
        client_id: CLAUDE_CLIENT,
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const json = (await res.json()) as { refresh_token: string };
    expect(json.refresh_token).not.toBe(rt);
    // The token endpoint never counts as activity (decisions #6).
    expect(state.activity).toEqual([]);
  });

  it("a JSON body is 400 invalid_request", async () => {
    const res = await tokenRoute.POST(
      new Request(`${ISSUER}/api/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
  });
});

describe("POST /api/oauth/register", () => {
  const register = (body: string, type = "application/json") =>
    registerRoute.POST(
      new Request(`${ISSUER}/api/oauth/register`, {
        method: "POST",
        headers: { "content-type": type },
        body,
      }),
    );

  it("is 404 while DCR is off (the default)", async () => {
    enableOAuth();
    expect((await register("{}")).status).toBe(404);
  });

  it("registers statelessly when DCR is on, and refuses a foreign redirect", async () => {
    enableOAuth({ PASSPORT_OAUTH_DCR: "1" });
    const ok = await register(
      JSON.stringify({ redirect_uris: [CLAUDE_REDIRECT] }),
    );
    expect(ok.status).toBe(201);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(((await ok.json()) as { client_id: string }).client_id).toMatch(
      /^pcl1\./,
    );
    const bad = await register(
      JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }),
    );
    expect(bad.status).toBe(400);
    expect(state.storeCalls).toBe(0);
  });

  it("refuses an oversized body by its declared length", async () => {
    enableOAuth({ PASSPORT_OAUTH_DCR: "1" });
    const res = await registerRoute.POST(
      new Request(`${ISSUER}/api/oauth/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": "9000",
        },
        body: "{}",
      }),
    );
    expect(res.status).toBe(400);
  });
});
