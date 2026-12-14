/**
 * `GET /oauth/authorize` decided by one pure, injected function (spec 3.3 with
 * decisions 2026-12-13; candidate, 未拍板), so `page.tsx` only renders.
 *
 * Order (no session or database read before the request is known to be
 * well-formed):
 *  1. OAuth off → not-found.
 *  2. `parseAuthorizeRequest`: an untrusted client or redirect URI → an error
 *     view, NEVER a redirect; other parameter errors → back to the client with
 *     `error`, `state`, `iss`.
 *  3. Google sign-in not configured on this deployment → unavailable view.
 *  4. Not signed in → sign-in view; the return path is rebuilt from the
 *     validated fields only, so stray parameters never ride along.
 *  5. Emergency allow list set and the user not on it → `access_denied`.
 *  6. Otherwise → the consent view with a fresh ticket (`pct1`, 10 minutes)
 *     bound to this user and these exact parameters. Shown every time: there
 *     is no auto-approval.
 *
 * HTTP status, stated as it is (red-team 1): a page component cannot set
 * one, so the error view is a 200 page, and the redirect goes through Next's
 * `redirect()`, which answers a page render with 307 (not the spec's 303).
 */
import { isUserAllowed, type OAuthConfig, type OAuthRuntime } from "./config";
import {
  buildAuthorizeQuery,
  buildRedirectUrl,
  canReport,
  parseAuthorizeRequest,
  type AuthorizeRequest,
  type ParamSource,
} from "./authorize-params";
import { mintTicket, requestHash } from "./ticket";

export const AUTHORIZE_PAGE_PATH = "/oauth/authorize";

/** A hidden field of the consent form, in order. */
export type ConsentField = readonly [name: string, value: string];

export type AuthorizePageModel =
  | { kind: "not-found" }
  | { kind: "invalid-link" }
  | { kind: "redirect"; url: string }
  | { kind: "unavailable" }
  | {
      kind: "sign-in";
      returnPath: string;
      label: string;
      host: string;
      backUrl: string;
    }
  | {
      kind: "consent";
      userId: string;
      returnPath: string;
      label: string;
      host: string;
      backUrl: string;
      fields: readonly ConsentField[];
      /**
       * The request's scope includes `passport:report` (2026-12-15,
       * candidate): only then does the screen show 「可以存到你的帳號」.
       */
      canSave: boolean;
    };

export interface AuthorizePageInput {
  query: ParamSource;
  config: OAuthConfig | null;
  /** Whether Google sign-in is configured (`isAuthConfigured`). */
  authConfigured: boolean;
  /** The signed-in user's id, or null. Called only for a well-formed request. */
  getUserId: () => Promise<string | null>;
  runtime: OAuthRuntime;
}

/** `/oauth/authorize?<validated fields>`, the sign-in and switch-account target. */
export function authorizeReturnPath(req: AuthorizeRequest): string {
  return `${AUTHORIZE_PAGE_PATH}?${buildAuthorizeQuery(req)}`;
}

/**
 * The 「‹ 返回 Claude」 link of the sign-in and consent views (Pencil AU-2 /
 * AU-3; candidate): the validated redirect URI with `error=access_denied`,
 * `state` and `iss`, which is exactly what 「不允許」 sends
 * (`handleConsentDecision`) and what this page already sends on a bad
 * parameter. Built only from a request whose client and redirect URI passed
 * `parseAuthorizeRequest`, so it can only point at a registered callback; it
 * carries no code and nothing the page URL does not already hold.
 */
export function backToClientUrl(
  req: AuthorizeRequest,
  config: OAuthConfig,
): string {
  return buildRedirectUrl(req.redirectUri, {
    error: "access_denied",
    state: req.state,
    iss: config.issuer,
  });
}

/** The consent form's hidden fields: everything the POST re-validates, plus the ticket. */
export function consentFields(
  req: AuthorizeRequest,
  ticket: string,
): ConsentField[] {
  const fields: ConsentField[] = [
    ["client_id", req.clientId],
    ["redirect_uri", req.redirectUri],
  ];
  if (req.state !== null) fields.push(["state", req.state]);
  fields.push(
    ["code_challenge", req.codeChallenge],
    ["code_challenge_method", req.codeChallengeMethod],
    ["resource", req.resource],
    ["scope", req.scope],
    ["ticket", ticket],
  );
  return fields;
}

export async function buildAuthorizePageModel(
  input: AuthorizePageInput,
): Promise<AuthorizePageModel> {
  const { config } = input;
  if (!config) return { kind: "not-found" };
  const parsed = parseAuthorizeRequest(input.query, config);
  if (parsed.kind === "error-page") return { kind: "invalid-link" };
  if (parsed.kind === "redirect-error") {
    return { kind: "redirect", url: parsed.url };
  }
  const req = parsed.req;
  if (!input.authConfigured) return { kind: "unavailable" };
  const returnPath = authorizeReturnPath(req);
  const { label, host } = req.client;
  const backUrl = backToClientUrl(req, config);
  const userId = await input.getUserId();
  if (!userId) return { kind: "sign-in", returnPath, label, host, backUrl };
  if (!isUserAllowed(config, userId)) return { kind: "redirect", url: backUrl };
  const ticket = mintTicket(
    { uid: userId, rq: requestHash(req) },
    config,
    input.runtime,
  );
  return {
    kind: "consent",
    userId,
    returnPath,
    label,
    host,
    backUrl,
    fields: consentFields(req, ticket),
    canSave: canReport(req.scope),
  };
}

/**
 * The server actions' target, re-validated (defence in depth: the value is a
 * bound argument, which Next encrypts, but it is still parsed again). Only a
 * well-formed authorize path comes back, rebuilt from its validated fields;
 * anything else is null and the action falls back to the home page.
 */
export function safeAuthorizeReturnPath(
  value: unknown,
  config: OAuthConfig | null,
): string | null {
  if (!config || typeof value !== "string") return null;
  const prefix = `${AUTHORIZE_PAGE_PATH}?`;
  if (!value.startsWith(prefix)) return null;
  const parsed = parseAuthorizeRequest(
    new URLSearchParams(value.slice(prefix.length)),
    config,
  );
  return parsed.kind === "ok" ? authorizeReturnPath(parsed.req) : null;
}
