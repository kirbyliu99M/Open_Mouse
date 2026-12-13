import { systemRuntime } from "../../../../server/passport-mcp/oauth/config";
import {
  MAX_REGISTRATION_BYTES,
  validateRegistration,
} from "../../../../server/passport-mcp/oauth/clients";
import { oauthConfigFromEnv } from "../../../../server/passport-mcp/oauth/env";

/**
 * `POST /api/oauth/register`: stateless dynamic client registration (spec
 * 3.6; candidate, 未拍板). Off (404) unless `PASSPORT_OAUTH_DCR=1`
 * (decisions #9: built, kept off; the fallback if CIMD fails in rehearsal).
 * Nothing is written anywhere: the client id is a sealed token carrying the
 * allowed redirect URIs, and a self-reported `client_name` is ignored.
 */
export const dynamic = "force-dynamic";

const HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
} as const;

export async function POST(request: Request): Promise<Response> {
  const config = oauthConfigFromEnv();
  if (!config?.dcrEnabled) return new Response(null, { status: 404 });
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_REGISTRATION_BYTES) {
    return new Response(JSON.stringify({ error: "invalid_client_metadata" }), {
      status: 400,
      headers: HEADERS,
    });
  }
  const result = validateRegistration(
    {
      contentType: request.headers.get("content-type"),
      body: await request.text(),
    },
    config,
    systemRuntime,
  );
  return new Response(
    result.body === null ? null : JSON.stringify(result.body),
    { status: result.status, headers: HEADERS },
  );
}
