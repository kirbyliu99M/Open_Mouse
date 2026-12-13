import {
  buildProtectedResourceMetadata,
  metadataResponse,
} from "../../../../../server/passport-mcp/oauth/metadata";
import { oauthConfigFromEnv } from "../../../../../server/passport-mcp/oauth/env";
import { metadataPreflight } from "../preflight";

/**
 * Protected Resource Metadata (RFC 9728; spec 3.2a, candidate, 未拍板),
 * served at `/.well-known/oauth-protected-resource` and
 * `/.well-known/oauth-protected-resource/api/mcp` through `rewrites()` in
 * `next.config.ts`. 404 while OAuth is off.
 */
export const dynamic = "force-dynamic";

export function GET(): Response {
  const config = oauthConfigFromEnv();
  if (!config) return new Response(null, { status: 404 });
  return metadataResponse(buildProtectedResourceMetadata(config));
}

export const OPTIONS = metadataPreflight;
