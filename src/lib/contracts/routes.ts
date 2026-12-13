/**
 * Route contract — the HTTP seam between the browser and the route handlers.
 * Paths and bodies live here so a path or a body shape changes in one place,
 * and the frontend and backend builders cannot drift apart.
 *
 * Ownership rule for every scan-scoped route below. A scan is served when
 * EITHER of these holds, checked independently:
 *   - its session has a `user_id` equal to the signed-in caller's user id —
 *     from any browser; once a session is claimed (`claimSession`),
 *     ownership follows the user, not the cookie that created it; or
 *   - the caller's anonymous session cookie names its session, and that
 *     session has not expired.
 * Anyone else gets 404, never 403, so a scan ID is not an oracle for whether
 * a scan exists. An expired anonymous scan is also 404 — expired means gone.
 * Change this file only in a PR of its own.
 */
import { z } from "zod";

/** One field-level validation problem, as returned on a 400. */
export const validationIssueSchema = z.strictObject({
  /** Dotted path into the request body, e.g. `measurements.palmWidthMm`. */
  path: z.string(),
  message: z.string().min(1),
});

/**
 * Body of every non-2xx response. `error` is a user-facing sentence, never
 * internals. `issues` appears only on a 400 caused by body validation, and
 * matches what `POST /api/scans` already returns.
 */
export const errorResponseSchema = z.strictObject({
  error: z.string().min(1),
  issues: z.array(validationIssueSchema).optional(),
});

export type ErrorResponse = z.infer<typeof errorResponseSchema>;

/**
 * `POST` — body: `scanSubmissionSchema` (measurement.ts).
 * 201 → `scanSubmitResponseSchema`; 400 invalid body; 413 body too large;
 * 429 rate limited per client IP (`errorResponseSchema`; no session, scan or
 * fit result is written — only the limiter's own counter).
 */
export const SCAN_SUBMIT_PATH = "/api/scans";

export const scanSubmitResponseSchema = z.strictObject({
  scanId: z.string().uuid(),
});

export type ScanSubmitResponse = z.infer<typeof scanSubmitResponseSchema>;

/**
 * V3.2 (candidate, 未拍板): request header on the analysis POST and the result
 * feedback POST carrying the `resultFingerprint` of the fit response the page
 * is showing (fit.ts, `resultFingerprintSchema`). The server recomputes the
 * fit; when the header is present and differs, it answers 412 (precondition
 * failed, `errorResponseSchema`), writes and caches nothing, and the page
 * fetches the fit again before retrying. A request without the header behaves
 * as before (older pages). 412 is used rather than 409 because the feedback
 * path already uses 409 for "this scan was already rated".
 */
export const RESULT_FINGERPRINT_HEADER = "x-result-fingerprint";

/**
 * `POST` — body: `fitPreferencesSchema` (fit.ts); `{}` means no preferences.
 * 200 → `fitResponseSchema` (fit.ts); 400 invalid body; 404 unknown scan;
 * 429 rate limited per client IP (`errorResponseSchema`; no session, scan or
 * fit result is written — only the limiter's own counter).
 */
export const fitPath = (scanId: string): string =>
  `/api/scans/${encodeURIComponent(scanId)}/fit`;

/**
 * `POST` — body: `fitPreferencesSchema`, the SAME preferences the fit request
 * used, so the server analyses exactly the ranking the user is looking at.
 * 200 → `analysisResponseSchema` (analysis.ts); 400; 404; 412 (V3.2
 * candidate) when `RESULT_FINGERPRINT_HEADER` is sent and the recomputed fit
 * differs — checked after 404 and before any rate limit, cache or model call,
 * so it spends no model budget; 429 rate limited per client IP. At the
 * site-wide daily model cap the response is still 200, with
 * `source: "fallback"` — never a 429.
 */
export const analysisPath = (scanId: string): string =>
  `/api/scans/${encodeURIComponent(scanId)}/analysis`;

/**
 * `DELETE` — deletes **this one scan**: its `scans` row, which cascades to
 * its `scan_measurements`, `fit_results` (older rows only: none are written
 * since 2026-10-20) and `analysis_cache` rows (the
 * cached model prose, bound to this scan since migration 0005). Nothing else. Other scans
 * in the same session, and the session itself (even if now empty), are
 * untouched: a person who made scans A and B and deletes B still has A.
 * Ownership rule above; anyone else gets 404.
 * 204 → no body; 404 unknown, foreign or already-deleted scan.
 *
 * Throws on anything but a UUID, unlike the other path builders, so a caller
 * holding an unvalidated id (e.g. a `/results/[scanId]` route parameter) must
 * validate it or catch the error first. The static
 * sibling route `/api/scans/session` deletes EVERY scan in a session and
 * takes precedence over a dynamic `[scanId]` segment, so a non-UUID here could
 * turn "delete this scan" into "delete all of them". Refusing to build the
 * path fails safe: nothing is deleted.
 */
export const scanPath = (scanId: string): string => {
  if (!scanSubmitResponseSchema.shape.scanId.safeParse(scanId).success) {
    throw new Error("scanPath requires a scan UUID");
  }
  return `/api/scans/${scanId}`;
};

/**
 * `GET` — the millimetres this scan stored, for the 3D viewer to scale the
 * hand model. 200 → `scanMeasurementsResponseSchema` (measurement.ts); 404
 * unknown, foreign or expired scan (ownership rule above); 429 rate limited
 * per client IP. These are the person's own derived values as the scan stored
 * them (millimetres to 0.1 mm, so they can differ from what was POSTed by up to
 * 0.05 mm): no image and nothing the scan did not already hold. The answer
 * depends on the caller, so it carries `Cache-Control: no-store`.
 */
export const scanMeasurementsPath = (scanId: string): string =>
  `/api/scans/${encodeURIComponent(scanId)}/measurements`;

/** The results page for a submitted scan. */
export const resultsPagePath = (scanId: string): string =>
  `/results/${encodeURIComponent(scanId)}`;

/**
 * `POST` — body: `surveySubmissionSchema` (survey.ts). Needs the consent tick
 * in the body; the scan named by `scanId` follows the ownership rule above
 * (anyone else: 404). The hand profile is read from that scan on the server.
 * 201 → `surveySubmitResponseSchema`; 400 invalid body (including a body that
 * names no mouse, marks two as current, or has free text with control
 * characters, an email address or a phone number, or a `scanId` that is not a
 * well-formed id: it is a field of the body, so it is 400 and never looks the
 * scan up) or unknown mouse slug;
 * 404 a well-formed id that names an unknown, foreign or expired scan; 409 this scan has already contributed, or its numbers were typed in (calibration method manual-entry, Kirby 2026-10-12: typed hand width is a skin width, scan width is a joint-centre width, so typed scans stay out of the similar-hand pool); the 409 body is `surveyRefusedResponseSchema` (survey.ts), whose `reason` says which
 * (one contribution per scan; nothing is stored or replaced); 413 body too
 * large; 429 rate limited per client IP (`errorResponseSchema`; nothing is
 * stored). A signed-in person's later submission replaces their earlier rating
 * of the same mouse (the current marker aside, it is replaced by the new
 * answer) and is still 201. The full repeat rules are in
 * survey.ts.
 *
 * `DELETE` — signed-in callers only: withdraws everything the caller has
 * contributed (ratings, other mice, main use, free text, consent record and
 * hand profile). 204 → no body, also
 * when there was nothing to withdraw; 401 when not signed in; 429 rate limited
 * per client IP. An anonymous contribution cannot be withdrawn: it is tied to
 * no account. The account's "Delete everything" must withdraw it too (survey.ts).
 *
 * `GET` (candidate) — signed-in callers only: the caller's own answers.
 * 200 → `surveyMineResponseSchema` (survey.ts; the comment and other mice go
 * to their owner only), with empty lists and `null`s when the caller has
 * contributed nothing; 401 when not signed in; 429 rate limited per client IP.
 *
 * `PUT` (candidate) — signed-in callers only: replaces the caller's answers as
 * a whole. Body: `surveyEditSchema`; no `scanId`, no consent tick (survey.ts
 * says why). 200 → `surveyEditResponseSchema`; 400 invalid body, a body that
 * names no mouse, or an unknown mouse slug; 401 when not signed in; 404 the
 * caller has no contribution yet (the first answers are given on the results
 * page); 413 body too large; 429 rate limited per client IP. It never changes a
 * hand profile or a grip.
 *
 * Every response from this path carries `Cache-Control: no-store`.
 */
export const SURVEY_PATH = "/api/survey";

/**
 * `GET` — 200 → `similarResponseSchema` (recommend.ts), which says
 * `available: false` until enough people stand behind the answer; 404 unknown,
 * foreign or expired scan (ownership rule above); 429 rate limited per client
 * IP. `Cache-Control: no-store`: the answer depends on this person's hand, so a
 * shared cache must never replay it to someone else.
 */
export const similarPath = (scanId: string): string =>
  `/api/scans/${encodeURIComponent(scanId)}/similar`;

/**
 * Result feedback (candidate; result-feedback.ts). The scan follows the
 * ownership rule above for both methods. A scan id in the path that is not a
 * UUID is 404 (the scan repo is never asked), as on the other scan-scoped
 * paths, so a body is never validated for a scan the caller cannot see.
 *
 * `POST` — body: `resultFeedbackSubmissionSchema`. The snapshot is computed
 * on the server (result-feedback.ts says how). Order: 429 rate limited per
 * client IP → 413 body too large → 404 malformed id, or unknown, foreign or
 * expired scan → 400 body that is not JSON or fails the schema (stars outside
 * 1 to 5, an unknown notice version, a comment with control characters, an
 * email address or a phone number) → 412 (V3.2 candidate) the
 * `RESULT_FINGERPRINT_HEADER` differs from the recomputed fit → 409 this scan
 * was already rated →
 * 201 → `resultFeedbackSubmitResponseSchema`. Every non-2xx is
 * `errorResponseSchema` and stores nothing. One rating per scan holds under
 * concurrent POSTs: the mark on the scan is set by one conditional update
 * (only where it is still null) in the same atomic request as the insert, and
 * only the request that set it gets 201.
 *
 * `GET` — 200 → `resultFeedbackStatusResponseSchema`. Order: 429, then 404 as
 * above.
 *
 * Every response from this path carries `Cache-Control: no-store`.
 */
export const resultFeedbackPath = (scanId: string): string =>
  `/api/scans/${encodeURIComponent(scanId)}/feedback`;

/**
 * `GET` — the home page's own best matches, from the caller's live scan.
 * 200 → `homeTopMiceResponseSchema` (home.ts); 404 when the caller has no live
 * scan; 429 rate limited per client IP. The caller is identified the same two
 * ways as the ownership rule above (a signed-in user's latest scan, else the
 * session cookie's latest scan). Names only; see home.ts. The URL is the same
 * for every visitor while the answer is not, so the response carries
 * `Cache-Control: no-store` and no shared cache may keep it.
 */
export const HOME_TOP_MICE_PATH = "/api/home/top-mice";
