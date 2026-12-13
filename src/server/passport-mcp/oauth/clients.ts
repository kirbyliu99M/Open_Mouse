/**
 * OAuth clients (spec 4.3 and 3.6, candidate, 未拍板).
 *
 * Client ID Metadata Documents (CIMD) are served from a hard-coded snapshot:
 * a `https://` client_id is accepted only when it is EXACTLY a key of
 * `CIMD_CLIENTS`, and no URL is ever fetched, so there is no SSRF surface.
 *
 * Gap to the spec, recorded on purpose: the MCP authorization spec says an
 * authorization server SHOULD fetch the metadata document. We use a snapshot
 * instead, which the same spec permits ("MAY implement domain-based trust
 * policies"). Re-check the live document before each rehearsal:
 * `curl https://claude.ai/oauth/mcp-oauth-client-metadata` (spec 8.3 E-2).
 *
 * Stateless dynamic client registration (`pcl1` client ids) is built but off
 * unless `PASSPORT_OAUTH_DCR=1` (decisions 2026-12-13 #9). A self-reported
 * `client_name` is never stored or shown.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { nowSeconds, type OAuthConfig, type OAuthRuntime } from "./config";
import { open, seal } from "./seal";

export interface CimdClient {
  label: string;
  host: string;
  redirectUris: readonly string[];
  tokenEndpointAuthMethod: "none";
}

/**
 * Snapshot of https://claude.ai/oauth/mcp-oauth-client-metadata (red-team
 * curl, 2026-12-13: redirect_uris has only the claude.ai callback,
 * token_endpoint_auth_method "none").
 */
export const CIMD_CLIENTS: Readonly<Record<string, CimdClient>> = {
  "https://claude.ai/oauth/mcp-oauth-client-metadata": {
    label: "Claude",
    host: "claude.ai",
    redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
    tokenEndpointAuthMethod: "none",
  },
};

/** Redirect URIs a dynamically registered client may use (decisions #8: claude.com not added). */
export const REDIRECT_ALLOWLIST: readonly string[] = [
  "https://claude.ai/api/mcp/auth_callback",
];

const HOST_LABELS: Readonly<Record<string, string>> = { "claude.ai": "Claude" };

export interface ResolvedClient {
  clientId: string;
  kind: "cimd" | "dcr";
  /** Shown on the consent screen; derived by us, never self-reported. */
  label: string;
  /** Host of the redirect URI, shown on the consent screen. */
  host: string;
  redirectUris: readonly string[];
}

/** The label for a redirect host: a known name, or the host itself. */
export function clientLabel(host: string): string {
  return HOST_LABELS[host] ?? host;
}

/** `base64url(SHA-256(client_id))`: how tokens name their client. */
export function clientIdHash(clientId: string): string {
  return createHash("sha256").update(clientId, "utf8").digest("base64url");
}

const dcrPayload = z.strictObject({
  ru: z.array(z.string()).min(1).max(4),
  iat: z.number().int().nonnegative(),
});

/** The client a client_id names, or null. Exact match only. */
export function resolveClient(
  clientId: string | null | undefined,
  config: OAuthConfig,
): ResolvedClient | null {
  if (typeof clientId !== "string" || clientId.length === 0) return null;
  if (Object.prototype.hasOwnProperty.call(CIMD_CLIENTS, clientId)) {
    const c = CIMD_CLIENTS[clientId]!;
    return {
      clientId,
      kind: "cimd",
      label: c.label,
      host: c.host,
      redirectUris: c.redirectUris,
    };
  }
  if (clientId.startsWith("pcl1.")) {
    if (!config.dcrEnabled) return null;
    const payload = open("pcl1", clientId, config, dcrPayload);
    if (!payload) return null;
    if (!payload.ru.every((u) => REDIRECT_ALLOWLIST.includes(u))) return null;
    const host = new URL(payload.ru[0]!).host;
    return {
      clientId,
      kind: "dcr",
      label: clientLabel(host),
      host,
      redirectUris: payload.ru,
    };
  }
  return null;
}

export const MAX_REGISTRATION_BYTES = 8 * 1024;
const GRANT_TYPES = ["authorization_code", "refresh_token"] as const;

const registrationBody = z.object({
  redirect_uris: z.array(z.string()).min(1).max(4),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

export interface RegistrationResult {
  status: number;
  body: Record<string, unknown> | null;
}

/**
 * Stateless DCR (RFC 7591 subset). 404 when DCR is off. Nothing is written:
 * the client_id is a sealed `pcl1` token carrying the redirect URIs.
 */
export function validateRegistration(
  input: { contentType: string | null; body: string },
  config: OAuthConfig,
  runtime: OAuthRuntime,
): RegistrationResult {
  if (!config.dcrEnabled) return { status: 404, body: null };
  const type = (input.contentType ?? "").toLowerCase();
  if (!type.startsWith("application/json")) {
    return { status: 400, body: { error: "invalid_client_metadata" } };
  }
  if (Buffer.byteLength(input.body, "utf8") > MAX_REGISTRATION_BYTES) {
    return { status: 400, body: { error: "invalid_client_metadata" } };
  }
  let json: unknown;
  try {
    json = JSON.parse(input.body);
  } catch {
    return { status: 400, body: { error: "invalid_client_metadata" } };
  }
  const parsed = registrationBody.safeParse(json);
  if (!parsed.success) {
    const uris = (json as { redirect_uris?: unknown } | null)?.redirect_uris;
    return {
      status: 400,
      body: {
        error: Array.isArray(uris)
          ? "invalid_redirect_uri"
          : "invalid_client_metadata",
      },
    };
  }
  const reg = parsed.data;
  if (!reg.redirect_uris.every((u) => REDIRECT_ALLOWLIST.includes(u))) {
    return { status: 400, body: { error: "invalid_redirect_uri" } };
  }
  if (
    reg.token_endpoint_auth_method !== undefined &&
    reg.token_endpoint_auth_method !== "none"
  ) {
    return { status: 400, body: { error: "invalid_client_metadata" } };
  }
  const grantTypes = reg.grant_types ?? [...GRANT_TYPES];
  if (
    grantTypes.length === 0 ||
    !grantTypes.every((g) => (GRANT_TYPES as readonly string[]).includes(g))
  ) {
    return { status: 400, body: { error: "invalid_client_metadata" } };
  }
  if (
    reg.response_types !== undefined &&
    !(reg.response_types.length === 1 && reg.response_types[0] === "code")
  ) {
    return { status: 400, body: { error: "invalid_client_metadata" } };
  }
  const iat = nowSeconds(runtime);
  const redirectUris = [...new Set(reg.redirect_uris)];
  const clientId = seal("pcl1", { ru: redirectUris, iat }, config, runtime);
  return {
    status: 201,
    body: {
      client_id: clientId,
      client_id_issued_at: iat,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
  };
}
