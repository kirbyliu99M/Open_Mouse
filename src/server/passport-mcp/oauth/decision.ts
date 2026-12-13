/**
 * `POST /api/oauth/authorize`: the consent decision (spec 3.4 with red-team
 * fixes 1 and 9; candidate, 未拍板). Clock, randomness, store and session are
 * injected, so every branch is unit-tested without a database.
 *
 * Order: config → method → Origin → body → request parameters (client and
 * redirect first, never redirecting on those) → session + ticket → allow list
 * → decision.
 */
import { isUserAllowed, type OAuthConfig, type OAuthRuntime } from "./config";
import { buildRedirectUrl, parseAuthorizeRequest } from "./authorize-params";
import type { GrantStore } from "./grant-store";
import {
  INTERSTITIAL_COPY_ZH,
  errorPageResponse,
  redirectPageResponse,
  type InterstitialCopy,
} from "./interstitial";
import { requestHash, verifyTicket } from "./ticket";
import { codeRowExpiry, hashToken, mintCode } from "./tokens";

export const MAX_FORM_BYTES = 8 * 1024;

export interface ConsentDeps {
  config: OAuthConfig | null;
  store: Pick<GrantStore, "saveCode">;
  /** The signed-in user's id, or null. */
  auth: () => Promise<string | null>;
  runtime: OAuthRuntime;
  copy?: InterstitialCopy;
  /** Stage and error class only (spec 3.10). */
  onError?: (stage: string, error: unknown) => void;
}

function bare(status: number, headers?: Record<string, string>): Response {
  return new Response(null, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

/**
 * Same-origin check for the consent form (red-team 1): the Origin is the
 * issuer, or a privacy-mode `null` Origin backed by `Sec-Fetch-Site:
 * same-origin`. A missing Origin also needs Sec-Fetch-Site.
 */
export function isSameOriginPost(headers: Headers, issuer: string): boolean {
  const origin = headers.get("origin");
  if (origin === issuer) return true;
  if (origin === null || origin === "null") {
    return headers.get("sec-fetch-site") === "same-origin";
  }
  return false;
}

/** The form body, or null when it is not a small urlencoded form. */
export async function readForm(
  request: Request,
  maxBytes: number,
): Promise<URLSearchParams | null> {
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!type.startsWith("application/x-www-form-urlencoded")) return null;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) return null;
  return new URLSearchParams(text);
}

export async function handleConsentDecision(
  request: Request,
  deps: ConsentDeps,
): Promise<Response> {
  const { config, runtime } = deps;
  const copy = deps.copy ?? INTERSTITIAL_COPY_ZH;
  if (!config) return bare(404);
  if (request.method !== "POST") return bare(405, { allow: "POST" });
  if (!isSameOriginPost(request.headers, config.issuer)) return bare(403);

  const form = await readForm(request, MAX_FORM_BYTES);
  if (!form) return errorPageResponse(400, "invalid_link", copy);
  // The consent form does not repeat response_type; the GET page checked it.
  if (!form.has("response_type")) form.set("response_type", "code");

  const parsed = parseAuthorizeRequest(form, config);
  if (parsed.kind === "error-page") {
    return errorPageResponse(400, "invalid_link", copy);
  }
  if (parsed.kind === "redirect-error") {
    return redirectPageResponse(parsed.url, copy);
  }
  const req = parsed.req;
  const label = req.client.label;
  const back = (params: Record<string, string | null>) =>
    redirectPageResponse(
      buildRedirectUrl(req.redirectUri, {
        ...params,
        state: req.state,
        iss: config.issuer,
      }),
      copy,
      label,
    );

  let uid: string | null;
  try {
    uid = await deps.auth();
  } catch (error) {
    deps.onError?.("consent_auth", error);
    return errorPageResponse(500, "server_error", copy);
  }
  const ticketOk =
    uid !== null &&
    form.getAll("ticket").length === 1 &&
    verifyTicket(
      form.get("ticket"),
      { uid, rq: requestHash(req) },
      config,
      runtime,
    );
  if (!ticketOk || uid === null) {
    return errorPageResponse(400, "expired", copy);
  }

  const decision = form.getAll("decision");
  if (decision.length !== 1)
    return errorPageResponse(400, "invalid_link", copy);
  if (decision[0] === "deny") return back({ error: "access_denied" });
  if (decision[0] !== "allow") {
    return errorPageResponse(400, "invalid_link", copy);
  }
  if (!isUserAllowed(config, uid)) return back({ error: "access_denied" });

  const { code, payload } = mintCode(
    {
      uid,
      clientId: req.clientId,
      redirectUri: req.redirectUri,
      codeChallenge: req.codeChallenge,
      resource: req.resource,
      scope: req.scope,
    },
    config,
    runtime,
  );
  try {
    await deps.store.saveCode({
      uid,
      jti: payload.jti,
      codeHash: hashToken(code),
      expires: codeRowExpiry(payload),
    });
  } catch (error) {
    deps.onError?.("consent_save_code", error);
    return errorPageResponse(500, "server_error", copy);
  }
  return back({ code });
}
