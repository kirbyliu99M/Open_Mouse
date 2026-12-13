import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { LEGACY_HOST, SITE_URL } from "./src/lib/site";

/**
 * Security headers for every route (L1 hardening finding). Static, via
 * `headers()` — not per-request middleware — so there is no per-request
 * nonce available; the CSP below is built around that constraint rather
 * than assuming one.
 *
 * `script-src`: `'self'` for every bundled/served script (all same-origin,
 * `public/mediapipe/**` included — verified: `src/client/photo/landmarks.ts`
 * loads `/mediapipe/wasm/*` and `/mediapipe/models/*`, nothing off-origin).
 * `'wasm-unsafe-eval'` is required for `WebAssembly.instantiate` — the
 * MediaPipe WASM runtime needs it, and it is far narrower than `'unsafe-eval'`
 * (it permits only WASM compilation/instantiation, not `eval`/`new
 * Function` on arbitrary strings). `'unsafe-inline'` is required too: Next's
 * App Router server-streams RSC payloads as inline
 * `<script>(self.__next_f=...).push(...)</script>` tags with no `nonce` or
 * hash (confirmed against a real `next build && next start` response body —
 * see the PR description) — CSP has no way to allow those without either a
 * per-request nonce (needs middleware, out of scope for a static
 * `next.config.ts` header) or `'unsafe-inline'`. This is the same trade-off
 * Next's own CSP docs describe for a nonce-less setup; it does not permit
 * cross-origin script loading (still blocked by `'self'`), only inline
 * script *content*.
 *
 * `'unsafe-eval'` is added to `script-src` ONLY when `NODE_ENV !==
 * "production"` (i.e. `next dev`, which is what the e2e suite's webServer
 * runs): webpack's dev-mode Fast Refresh/HMR runtime evaluates code as a
 * string (confirmed directly — without this, Chrome logs "Evaluating a
 * string as JavaScript violates the following Content Security Policy
 * directive… 'unsafe-eval'" and the page never finishes hydrating). A
 * production build has no such runtime and was verified clean without it
 * (`next build && next start` — see the PR description), so production
 * traffic never gets the wider allowance.
 *
 * `worker-src 'self' blob:'`: the vendored MediaPipe runtime
 * (`public/mediapipe/wasm/vision_wasm_internal.js`, checked directly) does
 * not spawn a Web Worker under the CPU delegate this app uses — only
 * `connect-src`/fetch is actually exercised today — but MediaPipe is
 * documented to use a blob-URL worker under other delegates/versions, so
 * this is included defensively; a `blob:` worker still only ever runs
 * same-origin script content, so it costs nothing to allow ahead of need.
 *
 * `connect-src 'self'`: same-origin `fetch` to `/api/**`, `/ingest/**` (the
 * PostHog reverse proxy, a route handler), `/monitoring` (the Sentry tunnel,
 * also a route handler) and to the WASM/
 * model files above (loaded via `fetch`, not `<script src>`, so `script-src`
 * alone would not cover them).
 *
 * WARNING: do not widen `connect-src`. MediaPipe's bundle tries to POST usage
 * metrics to https://odml.pa.googleapis.com/v1/log every 60 seconds, and this
 * directive is the only thing that stops that request. The one exception is
 * the GA4 host list below, added only when a GA4 ID is configured: three
 * named hosts, none of them that one. Adding any other origin (or
 * `*`) would let the metrics leave the browser. The source list is pinned to
 * exactly `'self'` by `tests/unit/next-config-headers.test.ts`; changing it
 * means deciding what to do about the metrics first (see
 * `public/mediapipe/README.md`).
 *
 * `style-src 'self' 'unsafe-inline'`: Next's built-in error page
 * (`/_not-found` and friends) renders an inline `<style>` tag with no nonce
 * (also confirmed against a real build); nothing in this app's own code
 * needs it, but the framework does.
 *
 * `img-src 'self' data: blob:`: `data:`/`blob:` for canvas-derived and
 * captured-photo previews client-side. The one cross-origin image is the
 * signed-in user's own Google avatar (`https://lh3.googleusercontent.com`),
 * loaded without a referrer for the nav.
 *
 * `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`,
 * `object-src 'none'`: no legitimate reason for this app to be framed, have
 * its `<base>` retargeted, submit a form to another origin, or load a
 * plugin/object embed.
 */
const IS_DEV = process.env.NODE_ENV !== "production";

/**
 * Google Analytics 4 (GA4), consent-gated in the client. Its hosts are added to
 * the CSP ONLY when `NEXT_PUBLIC_GA_ID` is a valid measurement ID at build
 * time; without it (previews, e2e, local) every directive below is exactly as
 * before, including `connect-src 'self'` and a script-src with no third party.
 * With it, three host lists and nothing wider: gtag.js comes from
 * www.googletagmanager.com; hits go to *.google-analytics.com (the regional
 * collectors, e.g. region1) and *.analytics.google.com; both also appear as
 * `img-src` because gtag falls back to an image beacon. None of these is
 * odml.pa.googleapis.com, so MediaPipe's usage metrics (WARNING above) stay
 * blocked. The script is requested only after the visitor accepts cookies
 * (src/client/analytics/ga4.ts), but the CSP cannot know that, so it allows
 * the hosts for the whole site.
 */
const GA4_ENABLED = /^G-[A-Z0-9]{4,20}$/.test(
  process.env.NEXT_PUBLIC_GA_ID ?? "",
);
const GA4_SCRIPT_SRC = GA4_ENABLED ? ["https://www.googletagmanager.com"] : [];
const GA4_CONNECT_SRC = GA4_ENABLED
  ? [
      "https://*.google-analytics.com",
      "https://*.analytics.google.com",
      "https://*.googletagmanager.com",
    ]
  : [];
const GA4_IMG_SRC = GA4_ENABLED
  ? ["https://*.google-analytics.com", "https://*.googletagmanager.com"]
  : [];

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  [
    `script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline'${IS_DEV ? " 'unsafe-eval'" : ""}`,
    ...GA4_SCRIPT_SRC,
  ].join(" "),
  "worker-src 'self' blob:",
  ["connect-src 'self'", ...GA4_CONNECT_SRC].join(" "),
  [
    "img-src 'self' data: blob: https://lh3.googleusercontent.com",
    ...GA4_IMG_SRC,
  ].join(" "),
  "style-src 'self' 'unsafe-inline'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

/**
 * `public/mediapipe/**` (the ~11 MB WASM runtime, its JS glue and the 7.8 MB
 * hand model) is served with Vercel's default for static files,
 * `public, max-age=0, must-revalidate`: every page load sends a conditional
 * request per file even though the bytes almost never change.
 *
 * The file names carry no hash, so `immutable` would be wrong: it would pin a
 * replaced file in browsers for as long as the header says. A bounded
 * `max-age` plus `stale-while-revalidate` is the safe middle: repeat visits
 * within a day use the cached copy with no request; after that the stale copy
 * is used once while the browser refreshes it in the background.
 *
 * The one hazard is replacing these files in place (a MediaPipe upgrade): the
 * JS glue and the WASM binary must come from the same version, and caches
 * expire per file. `public/mediapipe/README.md` says an upgrade goes in a new,
 * versioned directory (with the two paths in
 * `src/client/photo/landmarks.ts` updated) — which also makes `immutable`
 * safe — rather than over the existing names.
 */
const MEDIAPIPE_CACHE_CONTROL =
  "public, max-age=86400, stale-while-revalidate=604800";

/**
 * `public/images/mice/*.webp` (the product photos, ~30 KB each, up to 172 on a
 * results page): the same bounded cache as MediaPipe, for the same reason, the
 * names carry no hash, so never `immutable`. A photo replaced in place reaches
 * a returning visitor within a day.
 */
const MOUSE_PHOTO_CACHE_CONTROL =
  "public, max-age=86400, stale-while-revalidate=604800";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Error photos (candidate 未拍板, src/lib/flags.ts): always defined, as "1"
  // or "0", so `process.env.NEXT_PUBLIC_ERROR_PHOTO_ENABLED === "1"` is a
  // constant in every bundle and an off build drops the error-photo code and
  // its `import()` entirely (an unset NEXT_PUBLIC_ variable is not inlined).
  env: {
    NEXT_PUBLIC_ERROR_PHOTO_ENABLED:
      process.env.NEXT_PUBLIC_ERROR_PHOTO_ENABLED === "1" ? "1" : "0",
  },
  // The dev-mode indicator badge has no place in a design screenshot — off
  // in every environment, not just for captures (item 7).
  devIndicators: false,
  // Events go through the same-origin route handler at /ingest (issue #138;
  // src/app/ingest/[...path]/route.ts), so the CSP's `connect-src 'self'` is
  // unchanged and needs no PostHog origin. It is a handler and not a
  // `rewrites()` rule because a rewrite to an external host forwards the
  // browser's Cookie header (scan_session, the Auth.js session) and its
  // X-Forwarded-For to PostHog.
  //
  // posthog-js posts to `/ingest/e/` with a trailing slash. Next's canonical
  // 308 from `/x/` to `/x` would redirect that POST, which `sendBeacon` does
  // not follow reliably, so the redirect is skipped globally and `redirects()`
  // below restores it for every path except /ingest.
  skipTrailingSlashRedirect: true,
  async redirects() {
    return [
      // The first address, open-mouse.vercel.app, moves to SITE_URL for good
      // (2026-10-26; one address for search engines). `/api` is left out so a
      // cron call or an old API client on that host does not get a redirect;
      // only this exact host matches, so Vercel previews are unaffected.
      {
        source: "/:path((?!api(?:/|$)).*)",
        has: [{ type: "host", value: LEGACY_HOST }],
        destination: `${SITE_URL}/:path`,
        permanent: true,
      },
      {
        source: "/:path((?!ingest(?:/|$)).+)/",
        destination: "/:path",
        permanent: true,
      },
    ];
  },
  // Hand-passport OAuth metadata (spec 3.2, candidate 未拍板): the
  // `.well-known` addresses MCP clients look up are served by route handlers
  // under /api/oauth/metadata. Same-origin rewrites only (nothing is proxied
  // to another host, so no cookie leaves); with OAuth off both handlers
  // answer 404. The path form of the protected-resource address (RFC 9728
  // section 3.1) is the one the 401 from /api/mcp points at; the root form
  // is what a client tries without that pointer. The CSP is not changed for
  // any of this.
  async rewrites() {
    return [
      {
        source: "/.well-known/oauth-authorization-server",
        destination: "/api/oauth/metadata/authorization-server",
      },
      {
        source: "/.well-known/oauth-protected-resource",
        destination: "/api/oauth/metadata/protected-resource",
      },
      {
        source: "/.well-known/oauth-protected-resource/api/mcp",
        destination: "/api/oauth/metadata/protected-resource",
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(), geolocation=()",
          },
        ],
      },
      // After the catch-all rule on purpose: it sets no Cache-Control, but if
      // two matching rules ever set the same header, the later one wins.
      {
        source: "/mediapipe/:path*",
        headers: [{ key: "Cache-Control", value: MEDIAPIPE_CACHE_CONTROL }],
      },
      {
        source: "/images/mice/:path*",
        headers: [{ key: "Cache-Control", value: MOUSE_PHOTO_CACHE_CONTROL }],
      },
    ];
  },
};

/**
 * Sentry's build wrapper. Runtime options are in
 * src/lib/observability/sentry.ts.
 *
 * No `tunnelRoute`: it is a `rewrites()` rule to Sentry's ingest host, which
 * would forward the browser's cookies and address. The browser sends events
 * to the /monitoring route handler instead (src/app/monitoring/route.ts),
 * which keeps the CSP's `connect-src 'self'` as it is (see the WARNING above).
 *
 * Source maps upload only when SENTRY_AUTH_TOKEN is set (the Vercel build);
 * without it the build still succeeds and stack traces stay minified.
 */
export default withSentryConfig(nextConfig, {
  org: "bowen-zo",
  project: "javascript-nextjs",
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  widenClientFileUpload: true,
  // Pre-launch audit 2026-10-28: no .map file is served, said outright
  // rather than left to the plugin's default.
  sourcemaps: { deleteSourcemapsAfterUpload: true },
  webpack: {
    treeshake: { removeDebugLogging: true },
  },
});
