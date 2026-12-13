import {
  buildAuthorizationServerMetadata,
  metadataResponse,
} from "../../../../../server/passport-mcp/oauth/metadata";
import { oauthConfigFromEnv } from "../../../../../server/passport-mcp/oauth/env";
import { metadataPreflight } from "../preflight";

/**
 * Authorization Server Metadata (RFC 8414; spec 3.2b, candidate, 未拍板),
 * served at `/.well-known/oauth-authorization-server` through `rewrites()` in
 * `next.config.ts`. 404 while OAuth is off.
 */
export const dynamic = "force-dynamic";

export function GET(): Response {
  const config = oauthConfigFromEnv();
  if (!config) return new Response(null, { status: 404 });
  return metadataResponse(buildAuthorizationServerMetadata(config));
}

export const OPTIONS = metadataPreflight;
