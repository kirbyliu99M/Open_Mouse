/**
 * The pages the consent POST answers with (spec 3.4, candidate, 未拍板).
 *
 * Redirect page: HTTP 200 with a 0-second meta refresh plus a link, and no
 * script. The form posts same-origin (allowed by CSP `form-action 'self'`);
 * the move to claude.ai is a new navigation that form-action does not govern.
 * This still has to be proved in a real browser (spec 8.3 E-1).
 *
 * `Referrer-Policy: no-referrer` is set here only, on these route-handler
 * pages (red-team #1): the consent page itself keeps the site-wide policy, or
 * its form POST would carry `Origin: null`.
 *
 * The words (zh-TW and en, 草稿，未拍板（candidate）) live in
 * `src/lib/copy/oauth.ts`; the route picks the table by locale, and zh-TW is
 * the default here.
 */
import {
  zhTW as OAUTH_COPY_ZH,
  type ErrorPageKind,
  type InterstitialCopy,
} from "../../../lib/copy/oauth";

export type { ErrorPageKind, InterstitialCopy };

/** 草稿，未拍板（candidate）: the zh-TW table of `src/lib/copy/oauth.ts`. */
export const INTERSTITIAL_COPY_ZH: InterstitialCopy =
  OAUTH_COPY_ZH.interstitial;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Brand page per Pencil AU-3 (decisions 2026-12-13): dark #060709, blue glow,
// white title, #B5B5BD body, blue text link #7FA8FF. Inline CSS is allowed by
// the site CSP (style-src 'unsafe-inline').
const STYLE = `
html,body{margin:0;background:#060709;color:#F5F5F7;font-family:system-ui,"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif}
body{min-height:100vh;display:flex;align-items:center;justify-content:center;background-image:radial-gradient(ellipse at 50% -10%,rgba(80,120,255,.28),transparent 60%)}
main{max-width:420px;padding:32px 24px;text-align:center}
h1{font-size:26px;font-weight:700;margin:0 0 12px}
p{color:#B5B5BD;font-size:15px;line-height:1.6;margin:0 0 24px}
a{display:inline-flex;align-items:center;justify-content:center;min-height:44px;color:#7FA8FF;font-size:16px;text-decoration:none}
`.trim();

function page(lang: string, title: string, body: string, head = ""): string {
  return [
    "<!DOCTYPE html>",
    `<html lang="${escapeHtml(lang)}"><head><meta charset="utf-8">`,
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="robots" content="noindex,nofollow">',
    head,
    `<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>`,
    `<body><main>${body}</main></body></html>`,
  ].join("");
}

/** The redirect page HTML. Meta refresh and link carry the same escaped URL. */
export function renderRedirectPage(
  url: string,
  copy: InterstitialCopy = INTERSTITIAL_COPY_ZH,
  label = "Claude",
): string {
  const href = escapeHtml(url);
  const title = copy.redirectTitle(label);
  return page(
    copy.htmlLang,
    title,
    `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(copy.redirectBody)}</p><a href="${href}">${escapeHtml(copy.backTo(label))}</a>`,
    `<meta http-equiv="refresh" content="0;url=${href}">`,
  );
}

/** An error page. It never redirects and never links to a client URL. */
export function renderErrorPage(
  kind: ErrorPageKind,
  copy: InterstitialCopy = INTERSTITIAL_COPY_ZH,
): string {
  const title = copy.errorTitles[kind];
  return page(
    copy.htmlLang,
    title,
    `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(copy.errorBodies[kind])}</p>`,
  );
}

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
} as const;

export function redirectPageResponse(
  url: string,
  copy: InterstitialCopy = INTERSTITIAL_COPY_ZH,
  label = "Claude",
): Response {
  return new Response(renderRedirectPage(url, copy, label), {
    status: 200,
    headers: PAGE_HEADERS,
  });
}

export function errorPageResponse(
  status: number,
  kind: ErrorPageKind,
  copy: InterstitialCopy = INTERSTITIAL_COPY_ZH,
): Response {
  return new Response(renderErrorPage(kind, copy), {
    status,
    headers: PAGE_HEADERS,
  });
}
