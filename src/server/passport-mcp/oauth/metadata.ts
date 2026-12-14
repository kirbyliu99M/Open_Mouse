/**
 * OAuth metadata (spec 3.2, candidate, 未拍板): Protected Resource Metadata
 * (RFC 9728), Authorization Server Metadata (RFC 8414) and the
 * `WWW-Authenticate` challenge of `/api/mcp` (RFC 6750 / MCP authorization).
 */
import { OFFLINE_SCOPE, RESOURCE_SCOPES, type OAuthConfig } from "./config";

/** Shown as the connector's name where a client displays it (decisions #18, candidate). */
export const RESOURCE_NAME = "Palmate 手型護照";

export const PRM_PATH = "/.well-known/oauth-protected-resource/api/mcp";

export function protectedResourceMetadataUrl(config: OAuthConfig): string {
  return `${config.issuer}${PRM_PATH}`;
}

export function buildProtectedResourceMetadata(config: OAuthConfig) {
  return {
    resource: config.resource,
    authorization_servers: [config.issuer],
    // Both resource scopes (2026-12-15, candidate): without a 401 scope,
    // Claude asks for exactly this list (`normaliseScope`).
    scopes_supported: [...RESOURCE_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: RESOURCE_NAME,
  };
}

export function buildAuthorizationServerMetadata(config: OAuthConfig) {
  return {
    issuer: config.issuer,
    authorization_endpoint: `${config.issuer}/oauth/authorize`,
    token_endpoint: `${config.issuer}/api/oauth/token`,
    ...(config.dcrEnabled
      ? { registration_endpoint: `${config.issuer}/api/oauth/register` }
      : {}),
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    // Must be explicit: RFC 8414's default is client_secret_basic, and Claude
    // picks CIMD only when it sees "none" together with the CIMD flag.
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: [...RESOURCE_SCOPES, OFFLINE_SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

export type BearerChallenge =
  "missing" | "invalid_token" | "insufficient_scope";

/** The `WWW-Authenticate` value for a 401 (missing, invalid_token) or 403 (insufficient_scope). */
export function buildWwwAuthenticate(
  config: OAuthConfig,
  kind: BearerChallenge,
): string {
  const rm = `resource_metadata="${protectedResourceMetadataUrl(config)}"`;
  // Claude requests the scope named here first (its docs, checked
  // 2026-12-15), so it names BOTH resource scopes: a fresh connect then
  // grants `passport:report` (candidate, 未拍板).
  const scope = `scope="${RESOURCE_SCOPES.join(" ")}"`;
  switch (kind) {
    case "missing":
      return `Bearer ${rm}, ${scope}`;
    case "invalid_token":
      return `Bearer error="invalid_token", ${rm}, ${scope}`;
    case "insufficient_scope":
      return `Bearer error="insufficient_scope", ${scope}, ${rm}`;
  }
}

/** A metadata document as served: public, cacheable for 5 minutes, any origin. */
export function metadataResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
