/**
 * The whole hand-passport OAuth dance against a LOCAL server (spec 8.2;
 * candidate, 未拍板). It plays Claude: 401 → metadata → authorize page →
 * consent POST → token → MCP calls → replay and refresh checks → error paths.
 *
 *   OAUTH_DANCE_SESSION=<authjs.session-token of a seeded local test user> \
 *     npx tsx scripts/oauth-dance.ts http://localhost:3000
 *
 * Refuses any base URL that is not http://localhost or http://127.0.0.1: it
 * must never run against a preview or production. The server needs
 * PASSPORT_OAUTH_ISSUER set to the same origin and PASSPORT_OAUTH_KEYS set,
 * plus a local database (the local-db-docker setup) holding the test user and
 * an `auth_sessions` row whose token is OAUTH_DANCE_SESSION. Seeding and
 * cleaning that user is done separately; this script never touches a database.
 * Under `next start` (NODE_ENV=production) the server also needs
 * PASSPORT_OAUTH_ALLOW_HTTP_LOCALHOST=1, or the http issuer is refused.
 *
 * Steps that need the database (spec 8.2 steps 11 and 13: revoke-all, and no
 * `mcp-` rows left after deleting the user) are printed as manual checks.
 *
 * Per AGENTS.md: one heavy job at a time; start the server and run this only
 * with Kirby's OK.
 */
import { createHash, randomBytes } from "node:crypto";

const CLIENT_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

const base = (process.argv[2] ?? "").replace(/\/$/, "");
const session = process.env.OAUTH_DANCE_SESSION?.trim() ?? "";

function fail(message: string): never {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

function check(condition: unknown, message: string): void {
  if (!condition) fail(message);
  console.log(`ok   ${message}`);
}

function isLocalBase(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
      url.origin === value
    );
  } catch {
    return false;
  }
}

if (!isLocalBase(base)) {
  fail("usage: oauth-dance.ts http://localhost:<port>  (local servers only)");
}
if (!session) fail("set OAUTH_DANCE_SESSION to a local test session token");

const RESOURCE = `${base}/api/mcp`;
const COOKIE = `authjs.session-token=${session}`;

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

function pkcePair() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

function authorizeUrl(
  challenge: string,
  state: string,
  redirect = REDIRECT_URI,
) {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    resource: RESOURCE,
    // What Claude sends since 2026-12-15: the 401's scope plus offline_access.
    scope: "passport:read passport:report offline_access",
  });
  return `${base}/oauth/authorize?${q}`;
}

function decodeHtml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** The consent form's hidden inputs, in page order. */
function hiddenFields(html: string): URLSearchParams {
  const out = new URLSearchParams();
  for (const tag of html.match(/<input\b[^>]*>/g) ?? []) {
    if (!/type="hidden"/.test(tag)) continue;
    const name = /name="([^"]*)"/.exec(tag)?.[1];
    const value = /value="([^"]*)"/.exec(tag)?.[1];
    if (name && value !== undefined && !name.startsWith("$ACTION")) {
      out.append(decodeHtml(name), decodeHtml(value));
    }
  }
  return out;
}

/** The URL of the redirect page's meta refresh. */
function refreshTarget(html: string): URL {
  const m = /http-equiv="refresh" content="0;url=([^"]+)"/.exec(html);
  if (!m) fail("no meta refresh on the redirect page");
  return new URL(decodeHtml(m[1]!));
}

async function consent(
  decision: "allow" | "deny",
  challenge: string,
  state: string,
) {
  const page = await fetch(authorizeUrl(challenge, state), {
    headers: { cookie: COOKIE },
    redirect: "manual",
  });
  check(page.status === 200, `consent page 200 (${decision})`);
  const form = hiddenFields(await page.text());
  check(form.get("ticket"), "consent page carries a ticket");
  form.set("decision", decision);
  const res = await fetch(`${base}/api/oauth/authorize`, {
    method: "POST",
    headers: {
      cookie: COOKIE,
      origin: base,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form,
    redirect: "manual",
  });
  check(res.status === 200, `consent POST 200 (${decision})`);
  check(
    res.headers.get("referrer-policy") === "no-referrer",
    "redirect page has Referrer-Policy: no-referrer",
  );
  return { target: refreshTarget(await res.text()), form };
}

async function token(body: Record<string, string>) {
  const res = await fetch(`${base}/api/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  check(
    res.headers.get("cache-control")?.includes("no-store"),
    "token response is no-store",
  );
  return {
    status: res.status,
    json: (await res.json()) as Record<string, string>,
  };
}

async function mcp(
  accessToken: string | null,
  method: string,
  params: object = {},
) {
  return fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

async function connect(): Promise<{
  at: string;
  rt: string;
  code: string;
  verifier: string;
}> {
  const { verifier, challenge } = pkcePair();
  const state = b64url(randomBytes(12));
  const { target } = await consent("allow", challenge, state);
  check(
    target.origin + target.pathname === REDIRECT_URI,
    "redirects to the Claude callback",
  );
  check(
    target.searchParams.get("state") === state,
    "state comes back unchanged",
  );
  check(target.searchParams.get("iss") === base, "iss is the issuer");
  const code = target.searchParams.get("code");
  if (!code) fail("no code in the callback URL");
  const t = await token({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID,
    code_verifier: verifier,
    resource: RESOURCE,
  });
  check(
    t.status === 200 && t.json.access_token && t.json.refresh_token,
    "code → AT + RT",
  );
  return {
    at: t.json.access_token!,
    rt: t.json.refresh_token!,
    code,
    verifier,
  };
}

async function main() {
  // 1. No token → 401 with the PRM pointer, even for initialize.
  const first = await mcp(null, "initialize", {
    protocolVersion: "2025-06-18",
  });
  check(first.status === 401, "initialize without a token is 401");
  const challengeHeader = first.headers.get("www-authenticate") ?? "";
  const prmUrl = /resource_metadata="([^"]+)"/.exec(challengeHeader)?.[1];
  check(
    prmUrl === `${base}/.well-known/oauth-protected-resource/api/mcp`,
    "WWW-Authenticate points at the PRM",
  );

  // 2. Metadata.
  const prm = (await (await fetch(prmUrl!)).json()) as Record<string, unknown>;
  check(prm.resource === RESOURCE, "PRM resource is the connector URL");
  const as = (await (
    await fetch(`${base}/.well-known/oauth-authorization-server`)
  ).json()) as Record<string, unknown>;
  check(
    JSON.stringify(as.token_endpoint_auth_methods_supported) === '["none"]',
    "AS metadata: auth method none",
  );
  check(
    JSON.stringify(as.code_challenge_methods_supported) === '["S256"]',
    "AS metadata: S256",
  );
  check(as.client_id_metadata_document_supported === true, "AS metadata: CIMD");

  // 4. Without a cookie the page is the sign-in step.
  const { challenge: c0 } = pkcePair();
  const anon = await fetch(authorizeUrl(c0, "s0"), { redirect: "manual" });
  check(
    anon.status === 200 && !(await anon.text()).includes('name="ticket"'),
    "signed out: sign-in page, no ticket",
  );

  // 5–8. Connect, then use the token.
  const one = await connect();
  for (const method of ["initialize", "tools/list", "resources/list"]) {
    const res = await mcp(
      one.at,
      method,
      method === "initialize" ? { protocolVersion: "2025-06-18" } : {},
    );
    check(res.status === 200, `${method} with the AT is 200`);
  }
  const call = await mcp(one.at, "tools/call", {
    name: "get_hand_profile",
    arguments: {},
  });
  check(call.status === 200, "tools/call get_hand_profile is 200");

  // 9. Replaying the code revokes the family.
  const replay = await token({
    grant_type: "authorization_code",
    code: one.code,
    redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID,
    code_verifier: one.verifier,
  });
  check(
    replay.status === 400 && replay.json.error === "invalid_grant",
    "code replay → invalid_grant",
  );
  check(
    (await mcp(one.at, "tools/list")).status === 401,
    "AT of the replayed family → 401",
  );

  // 10. Refresh rotates; the old RT inside the 60 s grace is refused without revoking.
  const two = await connect();
  const r1 = await token({
    grant_type: "refresh_token",
    refresh_token: two.rt,
    client_id: CLIENT_ID,
  });
  check(
    r1.status === 200 && r1.json.refresh_token !== two.rt,
    "refresh → new RT",
  );
  const r2 = await token({
    grant_type: "refresh_token",
    refresh_token: two.rt,
    client_id: CLIENT_ID,
  });
  check(
    r2.status === 400 && r2.json.error === "invalid_grant",
    "old RT → invalid_grant",
  );
  check(
    (await mcp(r1.json.access_token!, "tools/list")).status === 200,
    "grace replay keeps the new AT working",
  );

  // 12. Error paths.
  const { challenge: c1 } = pkcePair();
  const bad = await fetch(authorizeUrl(c1, "s1", `${REDIRECT_URI}x`), {
    headers: { cookie: COOKIE },
    redirect: "manual",
  });
  check(
    bad.status === 200 && bad.headers.get("location") === null,
    "bad redirect_uri: error page, no Location",
  );
  const { target: denied } = await consent("deny", pkcePair().challenge, "s2");
  check(
    denied.searchParams.get("error") === "access_denied",
    "deny → access_denied",
  );

  const { verifier: v3, challenge: c3 } = pkcePair();
  const { target: t3 } = await consent("allow", c3, "s3");
  const code3 = t3.searchParams.get("code")!;
  const wrong = await token({
    grant_type: "authorization_code",
    code: code3,
    redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID,
    code_verifier: pkcePair().verifier,
  });
  check(
    wrong.status === 400 && wrong.json.error === "invalid_grant",
    "wrong verifier → invalid_grant",
  );
  const right = await token({
    grant_type: "authorization_code",
    code: code3,
    redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID,
    code_verifier: v3,
  });
  check(
    right.status === 200,
    "the code still works after a failed PKCE (not burnt)",
  );

  const { form: evilForm } = await consent("allow", pkcePair().challenge, "s4");
  const evil = await fetch(`${base}/api/oauth/authorize`, {
    method: "POST",
    headers: {
      cookie: COOKIE,
      origin: "https://evil.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: evilForm,
    redirect: "manual",
  });
  check(evil.status === 403, "foreign Origin → 403");

  console.log("\nManual checks (need the database, spec 8.2 steps 11 and 13):");
  console.log("  - revokeAllForUser(<test user>) → the last AT gets 401");
  console.log(
    "  - delete the test user → no verification_tokens row with an mcp- identifier is left",
  );
  console.log("\nall automated steps passed");
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.name : "error");
});
