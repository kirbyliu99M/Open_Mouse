/**
 * Data-tester contract (candidate, 未拍板; Kirby 2026-11-09).
 *
 * A hidden page, `/scan/tester`, for people Kirby invites to build the
 * accuracy ground truth: they type their tape-measure values, run the normal
 * scan, and the page stores the tape values, what the app measured, how the
 * attempt went, and a prepared photo, in one record (Kirby 2026-11-10: the
 * consent screen's single agreement covers taking part AND photos; each
 * shot's photo box then starts ticked and the tester can untick it; an
 * untick carries over to the next shot), so nothing is copied by hand
 * between the scan and a spreadsheet.
 *
 * Access (Kirby 2026-11-10: open to anyone, no code needed):
 *   - The page and both routes answer 404 unless the server env
 *     `TESTER_OPEN=1` or `TESTER_CODES` (comma-separated tester codes) is set.
 *     No build flag: the page is a server component that checks the env at
 *     request time.
 *   - Open mode (`TESTER_OPEN=1`): no code. The browser makes a random
 *     anonymous id (`W` + 8 chars of TESTER_CODE_ALPHABET, e.g. `WK7Q2M9XA`),
 *     keeps it in localStorage so later shots group together, shows it so the
 *     person can ask for deletion, and sends it in place of a code. The server
 *     accepts any well-formed anonymous id and stores it as the participant.
 *     The server still accepts invited codes (below) beside it, but the open
 *     page has no code step: with `TESTER_OPEN=1` everyone, invited or not,
 *     takes part under an anonymous id. Unset `TESTER_OPEN` to use codes.
 *   - A tester code is `P<2–3 digits>-<6 chars of TESTER_CODE_ALPHABET>`, e.g.
 *     `P07-K7Q2M9`. Kirby hands one code to each person. The server stores ONLY
 *     the participant id (`P07`), never the secret part, and compares codes in
 *     constant time.
 *   - `noindex, nofollow`, not in the sitemap, not named in robots.txt (naming
 *     it would advertise it), no link from any public page. Always zh-TW.
 *
 * What is stored per shot (`tester_shots`):
 *   - participant id, consent version, the DAY (Asia/Taipei date) — no time;
 *   - tape values exactly as typed (mm, one decimal), hand, measurer count;
 *     since flow v2 (Kirby 2026-12-08: "改成量一次") each value is read once,
 *     so the second reading is optional;
 *   - phone model (≤ 40 chars, filtered like survey comments: no e-mail,
 *     phone numbers or URLs; flow v2 fills it from the browser, never asks),
 *     the reference the camera actually used; surface, lighting and card type
 *     only from flow v1 (flow v2 drops the conditions page, Kirby 2026-12-08:
 *     the photo keeps what they described);
 *   - outcome: first-try success, attempts, failure codes seen, gave-up flag;
 *   - what the app measured + model version + calibration method + capture mode;
 *   - optional photo: the SAME on-device preparation as error photos (crop to
 *     hand + reference, card quadrilateral filled black, canvas re-encode, no
 *     EXIF, ≤ `ERROR_PHOTO_MAX_SIDE_PX`, ≤ `ERROR_PHOTO_MAX_BYTES`), stored in
 *     the private Blob store under `tester/<random>.jpg`.
 *   Never: name, e-mail, IP, user agent, account id, scan id, session id.
 *
 * Retention: photos are deleted after `TESTER_PHOTO_RETENTION_DAYS` by the
 * existing daily expire cron; the numeric rows stay until Kirby deletes them
 * or the participant asks (then every row of that participant id goes, with
 * its photos — `scripts/tester-delete.ts P07`).
 *
 * Testers' scans do NOT go through `/api/scans` and create no hand-sample
 * copy, no fit results and no analytics events with values.
 *
 * Change this file only in a PR of its own.
 */
import { z } from "zod";

/** Flow v1's consent text (seven points; photos included, Kirby 2026-11-10). */
export const TESTER_CONSENT_V2 = "tester-consent-v2-draft";
/**
 * Flow v2's consent text (Kirby 2026-12-08: three short points, the rest
 * behind 完整說明; same promises, photos included).
 */
export const TESTER_CONSENT_V3 = "tester-consent-v3-draft";
/**
 * The version flow v1 sends. Flow v2 sends `TESTER_CONSENT_V3`; the page
 * names the version of the text it actually showed.
 */
export const TESTER_CONSENT_VERSION = TESTER_CONSENT_V2;
/**
 * Versions the server takes: a page opened before a deploy keeps sending the
 * version it showed, and its record is still valid.
 */
export const TESTER_CONSENT_VERSIONS = [
  TESTER_CONSENT_V2,
  TESTER_CONSENT_V3,
] as const;
export const TESTER_PHOTO_RETENTION_DAYS = 180;

export const TESTER_PAGE_PATH = "/scan/tester";
/** `POST` JSON `{ code }` → 200 `{ participant }`; bad/unknown code → 404. */
export const TESTER_CHECK_PATH = "/api/tester/check";
/**
 * `POST` multipart/form-data: `code` (tester code), `record` (JSON string,
 * `testerRecordSchema`), optional `photo` (image/jpeg, same checks as
 * `/api/error-photos`). `record.shotId` is browser-generated and is the
 * idempotency key: a repeat answers 200 and stores nothing new. 201 new.
 */
export const TESTER_SHOT_PATH = "/api/tester/shots";

/** Same alphabet as deletion codes: no 0/O/1/I. */
export const TESTER_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const testerCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.string().regex(/^P\d{2,3}-[A-HJ-NP-Z2-9]{6}$/));
/** Open mode's browser-made anonymous id: `W` + 8 alphabet chars. */
export const testerAnonIdSchema = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.string().regex(/^W[A-HJ-NP-Z2-9]{8}$/));
export const testerParticipantSchema = z
  .string()
  .regex(/^(P\d{2,3}|W[A-HJ-NP-Z2-9]{8})$/);

/**
 * `P07-K7Q2M9` → `P07`; an anonymous id is its own participant. Call only on
 * a value that passed `testerCodeSchema` or `testerAnonIdSchema`.
 */
export function participantOf(code: string): string {
  const dash = code.indexOf("-");
  return dash === -1 ? code : code.slice(0, dash);
}

export const TESTER_SURFACES = [
  "white",
  "wood",
  "dark",
  "patterned",
  "other",
] as const;
export const TESTER_LIGHTING = ["daylight", "indoor-warm", "dim"] as const;
export const TESTER_REFERENCES = ["a4", "letter", "card"] as const;
export const TESTER_CARD_TYPES = [
  "transit",
  "bank-back-covered",
  "id-size-other",
] as const;
export const TESTER_CAPTURE_MODES = ["camera", "upload"] as const;

/** Tape value as typed, millimetres, one decimal. */
const tapeMm = z
  .number()
  .finite()
  .min(50)
  .max(300)
  .refine(
    (v) => Math.abs(Math.round(v * 10) - v * 10) < 1e-6,
    "one decimal at most",
  );

/**
 * One measurer's readings. Flow v1 asked for two; flow v2 asks for one
 * (Kirby 2026-12-08), so `second` is optional.
 */
const tapePair = z.strictObject({ first: tapeMm, second: tapeMm.optional() });

export const testerTapeSchema = z.strictObject({
  hand: z.enum(["left", "right"]),
  /** Wrist crease (nearest the palm) to middle fingertip. */
  handLength: z.strictObject({ a: tapePair, b: tapePair.optional() }),
  /** Index knuckle base to little-finger knuckle base (the app's definition). */
  palmWidth: z.strictObject({ a: tapePair, b: tapePair.optional() }),
  /** Optional: widest edge-to-edge palm width, measurer A once. */
  palmWidthEdge: tapeMm.optional(),
});

const appMm = z.number().finite().min(0).max(400);

export const testerRecordSchema = z
  .strictObject({
    consent: z.enum(TESTER_CONSENT_VERSIONS),
    /** Browser-generated UUID v4, the idempotency key. */
    shotId: z.string().uuid(),
    tape: testerTapeSchema,
    phoneModel: z.string().trim().min(1).max(40),
    /** Flow v1 only: flow v2 no longer asks (Kirby 2026-12-08). */
    surface: z.enum(TESTER_SURFACES).optional(),
    /** Flow v1 only: flow v2 no longer asks (Kirby 2026-12-08). */
    lighting: z.enum(TESTER_LIGHTING).optional(),
    /** The reference the scan used (flow v2: chosen in the camera). */
    reference: z.enum(TESTER_REFERENCES),
    /** Flow v1 only, and only with the card. */
    cardType: z.enum(TESTER_CARD_TYPES).optional(),
    /** Deliberately non-ideal shot (dark, tilted) asked for by the protocol. */
    deliberatelyPoor: z.boolean(),
    captureMode: z.enum(TESTER_CAPTURE_MODES),
    /**
     * Analyses run. 1 = the first attempt produced a measurement; 0 = the
     * tester gave up before any analysis (camera error, never shot).
     */
    attempts: z.number().int().min(0).max(50),
    firstTryOk: z.boolean(),
    /** Failure codes the scan screens showed, in order, at most 50. */
    failureCodes: z.array(z.string().regex(/^[A-Z0-9_]{2,40}$/)).max(50),
    /** The tester stopped without a measurement. */
    gaveUp: z.boolean(),
    /** Absent only when `gaveUp`. */
    measured: z
      .strictObject({
        handLengthMm: appMm,
        palmWidthMm: appMm,
        measurementModelVersion: z.string().max(40),
        calibrationMethod: z.string().max(40),
      })
      .optional(),
    /** Present when a photo part is sent; crop size actually sent. */
    photo: z
      .strictObject({
        widthPx: z.number().int().min(64).max(2048),
        heightPx: z.number().int().min(64).max(2048),
      })
      .optional(),
  })
  .refine((r) => r.gaveUp === (r.measured === undefined), {
    message: "measured is required unless gaveUp, and absent when gaveUp",
  })
  .refine((r) => r.cardType === undefined || r.reference === "card", {
    message: "cardType is only for card",
  })
  .refine((r) => r.firstTryOk === (r.attempts === 1 && !r.gaveUp), {
    message: "firstTryOk means one attempt that measured",
  })
  .refine((r) => r.attempts > 0 || r.gaveUp, {
    message: "zero attempts is only a give-up",
  });

export type TesterRecord = z.infer<typeof testerRecordSchema>;

export const testerCheckSchema = z.strictObject({ code: testerCodeSchema });
export const testerCheckResponseSchema = z.strictObject({
  participant: testerParticipantSchema,
});
export const testerShotResponseSchema = z.strictObject({
  shotId: z.string().uuid(),
});
