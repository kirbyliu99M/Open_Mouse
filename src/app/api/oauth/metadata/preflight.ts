/**
 * CORS preflight for the two metadata documents: they are public JSON that a
 * browser-based MCP client may read with extra headers (e.g.
 * `MCP-Protocol-Version`). GET only; no credentials.
 */
export function metadataPreflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET",
      "access-control-allow-headers": "*",
      "access-control-max-age": "86400",
    },
  });
}
