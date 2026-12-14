import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  ANALYSIS_SOURCES,
  type AnalysisOutput,
} from "../lib/contracts/analysis";
import {
  CATALOGUE_CATEGORIES,
  CONNECTIVITY,
  DATA_SOURCES,
  FORM_FACTORS,
  FRONT_FLARES,
  HAND_COMPATIBILITY,
  HUMP_PLACEMENTS,
  SHAPES,
  SIDE_CURVATURES,
  SIZES,
} from "../lib/contracts/descriptors";
import {
  CALIBRATION_METHODS,
  PALM_THICKNESS_LEVELS,
} from "../lib/contracts/measurement";
import {
  CONTRIBUTION_BIN_MM,
  MAX_FEEDBACK_CHARS,
  type PainPoint,
} from "../lib/contracts/survey";

// Infrastructure only, from M0. Proves the migration pipeline end to end.
export const scaffoldChecks = pgTable("scaffold_checks", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const sizeEnum = pgEnum("mouse_size", SIZES);
export const shapeEnum = pgEnum("mouse_shape", SHAPES);
export const handCompatibilityEnum = pgEnum(
  "hand_compatibility",
  HAND_COMPATIBILITY,
);
export const humpPlacementEnum = pgEnum("hump_placement", HUMP_PLACEMENTS);
export const frontFlareEnum = pgEnum("front_flare", FRONT_FLARES);
export const sideCurvatureEnum = pgEnum("side_curvature", SIDE_CURVATURES);
export const connectivityEnum = pgEnum("connectivity", CONNECTIVITY);
export const catalogueCategoryEnum = pgEnum(
  "catalogue_category",
  CATALOGUE_CATEGORIES,
);
export const formFactorEnum = pgEnum("form_factor", FORM_FACTORS);
export const dataSourceEnum = pgEnum("data_source", DATA_SOURCES);
export const descriptorMethodEnum = pgEnum("descriptor_method", [
  "rubric_vision",
  "manual",
]);
export const calibrationMethodEnum = pgEnum(
  "calibration_method",
  CALIBRATION_METHODS,
);
export const gripStyleEnum = pgEnum("grip_style", [
  "palm",
  "claw",
  "fingertip",
]);
export const handSideEnum = pgEnum("hand_side", ["left", "right"]);

const mm = (name: string) =>
  numeric(name, { precision: 5, scale: 1, mode: "number" });
const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/**
 * The catalogue. Dimensions come from first-party spec pages only; `size` is
 * computed (see computeSize); visual descriptors stay null until classified.
 */
export const mice = pgTable(
  "mice",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    brand: text("brand").notNull(),
    model: text("model").notNull(),
    lengthMm: mm("length_mm").notNull(),
    widthMm: mm("width_mm").notNull(),
    heightMm: mm("height_mm").notNull(),
    weightG: mm("weight_g"),
    connectivity: connectivityEnum("connectivity"),
    size: sizeEnum("size").notNull(),
    shape: shapeEnum("shape"),
    handCompatibility: handCompatibilityEnum("hand_compatibility"),
    humpPlacement: humpPlacementEnum("hump_placement"),
    frontFlare: frontFlareEnum("front_flare"),
    sideCurvature: sideCurvatureEnum("side_curvature"),
    thumbRest: boolean("thumb_rest"),
    ringFingerRest: boolean("ring_finger_rest"),
    sourceUrl: text("source_url").notNull(),
    specRetrievedAt: timestamp("spec_retrieved_at", {
      withTimezone: true,
    }).notNull(),
    descriptorMethod: descriptorMethodEnum("descriptor_method"),
    descriptorModel: text("descriptor_model"),
    descriptorSourceUrls: jsonb("descriptor_source_urls").$type<string[]>(),
    classifiedAt: timestamp("classified_at", { withTimezone: true }),
    /** 2026-10-09 (CAT-1). The seed decides all five; see src/server/catalogue/catalogue-rows.ts. */
    category: catalogueCategoryEnum("category").notNull().default("gaming"),
    /** False hides the row everywhere: the fit service drops it before scoring. */
    listed: boolean("listed").notNull().default(true),
    formFactor: formFactorEnum("form_factor").notNull().default("standard"),
    /** Site-relative path of the product photo, null until one exists in public/images/mice. */
    imagePath: text("image_path"),
    dataSource: dataSourceEnum("data_source").notNull().default("first_party"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("mice_brand_model_unique").on(t.brand, t.model),
    check(
      "mice_dimensions_positive",
      sql`${t.lengthMm} > 0 AND ${t.widthMm} > 0 AND ${t.heightMm} > 0`,
    ),
    check(
      "mice_weight_positive",
      sql`${t.weightG} IS NULL OR ${t.weightG} > 0`,
    ),
    check("mice_source_url_https", sql`${t.sourceUrl} LIKE 'https://%'`),
    // Rubric §2 consistency rules — also enforced in code, this is the backstop.
    check(
      "mice_ambidextrous_is_symmetrical",
      sql`${t.handCompatibility} <> 'ambidextrous' OR ${t.shape} = 'symmetrical'`,
    ),
    check(
      "mice_thumb_rest_is_ergonomic",
      sql`${t.thumbRest} IS NOT TRUE OR ${t.shape} = 'ergonomic'`,
    ),
    check(
      "mice_ring_rest_is_ergonomic",
      sql`${t.ringFingerRest} IS NOT TRUE OR ${t.shape} = 'ergonomic'`,
    ),
  ],
);

/** Shaped for the Auth.js Drizzle adapter so M6 can adopt it unchanged. */
export const users = pgTable(
  "users",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    name: text("name"),
    email: text("email").unique(),
    emailVerified: timestamp("emailVerified", {
      mode: "date",
      withTimezone: true,
    }),
    image: text("image"),
    /**
     * When this account was last used (candidate, inactive-retention spec
     * 2026-10-11): written by the database clock (`DEFAULT now()` and
     * `SET last_active_at = now()`) on sign-in and, at most once per 24 h, on
     * a signed-in request. The 90-day purge (`server/account/purge.ts`) reads
     * it. NOT NULL with a default, so an insert that does not name it (the
     * Auth.js adapter's `createUser`) still works.
     *
     * Migrate BEFORE deploying code that has this column: the adapter's
     * `getSessionAndUser` selects every column of `users`, so new code on an
     * unmigrated database fails every session read and signs everyone out.
     */
    lastActiveAt: timestamp("last_active_at", {
      mode: "date",
      withTimezone: true,
    })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("users_last_active_at_idx").on(t.lastActiveAt)],
);

/**
 * Auth.js (v5) Drizzle adapter tables (M6, issue #17). Table names are
 * chosen freely — `DrizzleAdapter(db, { usersTable, accountsTable,
 * sessionsTable, verificationTokensTable })` is given this exact mapping in
 * `src/auth.ts`, so nothing here needs Auth.js's default `user`/`account`/
 * `session` table names. `users` above already has the shape the adapter
 * needs. Column *property* names on `accounts` below do have to match
 * `@auth/drizzle-adapter`'s `DefaultPostgresAccountsTable` type exactly
 * (`refresh_token`, not `refreshToken`) — the adapter's internal code reads
 * these as JS object keys, not through the SQL column name.
 *
 * Named `authSessions` (table `auth_sessions`) to keep this fully distinct
 * from `scanSessions` (table `scan_sessions`) below, which is this app's own
 * concept and predates Auth.js.
 */
export const accounts = pgTable(
  "accounts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.providerAccountId] }),
    index("accounts_user_id_idx").on(t.userId),
  ],
);

export const authSessions = pgTable(
  "auth_sessions",
  {
    sessionToken: text("session_token").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
  },
  (t) => [index("auth_sessions_user_id_idx").on(t.userId)],
);

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

/**
 * Anonymous sessions must expire; signed-in ones need not. Everything below
 * cascades from here, so the M6 cleanup sweep is one DELETE on this table.
 */
export const scanSessions = pgTable(
  "scan_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "scan_sessions_anonymous_expire",
      sql`${t.userId} IS NOT NULL OR ${t.expiresAt} IS NOT NULL`,
    ),
    index("scan_sessions_expires_at_idx").on(t.expiresAt),
    index("scan_sessions_user_id_idx").on(t.userId),
  ],
);

export const scans = pgTable(
  "scans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => scanSessions.id, { onDelete: "cascade" }),
    hand: handSideEnum("hand").notNull(),
    gripStyleStated: gripStyleEnum("grip_style_stated"),
    gripStylePredicted: gripStyleEnum("grip_style_predicted"),
    /**
     * What the user said when asked "how thick is your palm" after the scan
     * (candidate, 2026-10-08; contract: `palmThicknessStated`). NULL means they
     * skipped the question: there is no default, and NULL is never read as
     * "medium". A rough self-report with no millimetre value, unrelated to the
     * measured `scan_measurements.palm_thickness_mm`.
     *
     * Plain text rather than a pg enum so the migration is the single
     * `ADD COLUMN` statement (a `CREATE TYPE` would be a second statement, and
     * the neon-http migrator runs each statement as its own request). The API
     * boundary (`scanSubmissionSchema`) is what limits the values, and the type
     * here limits what the repo can write.
     *
     * Like `survey_contributed_at` below, migrate BEFORE deploying code that has
     * this column: `insertScanWithMeasurements` names every column of `scans`.
     */
    palmThicknessStated: text("palm_thickness_stated", {
      enum: PALM_THICKNESS_LEVELS,
    }),
    /**
     * Migration 0007: set once, when this scan's hand profile was contributed to
     * the survey (`POST /api/survey`), which is what makes a second submission
     * for the same scan a 409. It lives on the scan and goes with it. The
     * contribution itself never points back here (see `surveyContributions`).
     *
     * Migrate BEFORE deploying code that has this column. Drizzle's
     * `db.insert(scans).values(...)` names EVERY column of this table in the
     * INSERT (the ones not given are written as `default`), so with this code
     * live and 0007 not yet applied, `POST /api/scans` (`insertScanWithMeasurements`)
     * fails with `column "survey_contributed_at" of relation "scans" does not
     * exist`, not only the survey routes and the account's "Delete everything".
     * The other way round is safe: code that predates 0007 never names the
     * column, and the migration only adds it (nullable, no default). Only a
     * select with an explicit column list, which is what every existing scans
     * read uses, leaves it out.
     */
    surveyContributedAt: timestamp("survey_contributed_at", {
      withTimezone: true,
    }),
    /**
     * Migration 0013: set once, when this scan's results were rated
     * (`POST /api/scans/{id}/feedback`), which is what makes a second rating
     * of the same scan a 409. It lives on the scan and goes with it; the
     * feedback row never points back here (see `resultFeedback`).
     *
     * Migrate BEFORE deploying code that has this column, for the same reason
     * as `survey_contributed_at` above: `db.insert(scans).values(...)` names
     * EVERY column of this table in the INSERT, so with this code live and
     * 0013 not yet applied, `POST /api/scans` (`insertScanWithMeasurements`)
     * fails with `column "result_feedback_at" of relation "scans" does not
     * exist`, not only the feedback route. The other way round is safe: code
     * that predates 0013 never names the column, and the migration only adds
     * it (nullable, no default).
     */
    resultFeedbackAt: timestamp("result_feedback_at", {
      withTimezone: true,
    }),
    createdAt: createdAt(),
  },
  (t) => [index("scans_session_id_idx").on(t.sessionId)],
);

/** Derived millimetres only — images never reach the server. */
export const scanMeasurements = pgTable(
  "scan_measurements",
  {
    scanId: uuid("scan_id")
      .primaryKey()
      .references(() => scans.id, { onDelete: "cascade" }),
    handLengthMm: mm("hand_length_mm").notNull(),
    palmLengthMm: mm("palm_length_mm").notNull(),
    palmWidthMm: mm("palm_width_mm").notNull(),
    thumbLengthMm: mm("thumb_length_mm"),
    indexLengthMm: mm("index_length_mm"),
    middleLengthMm: mm("middle_length_mm"),
    ringLengthMm: mm("ring_length_mm"),
    pinkyLengthMm: mm("pinky_length_mm"),
    palmThicknessMm: mm("palm_thickness_mm"),
    knuckleHeightMm: mm("knuckle_height_mm"),
    gripApertureMm: mm("grip_aperture_mm"),
    thumbAngleDeg: mm("thumb_angle_deg"),
    scaleCheckRatio: numeric("scale_check_ratio", {
      precision: 6,
      scale: 4,
      mode: "number",
    }),
    // #63 — the measurement model and calibration evidence the client sent,
    // kept with the scan (and deleted with it). Nullable: rows written before
    // migration 0006 have neither.
    measurementModelVersion: text("measurement_model_version"),
    calibrationMethod: calibrationMethodEnum("calibration_method"),
    calibrationEvidence: jsonb("calibration_evidence"),
  },
  (t) => [
    check(
      "scan_measurements_plausible",
      sql`${t.handLengthMm} BETWEEN 100 AND 280 AND ${t.palmWidthMm} BETWEEN 50 AND 150 AND ${t.palmLengthMm} < ${t.handLengthMm}`,
    ),
  ],
);

const score = (name: string) => smallint(name).notNull();

export const fitResults = pgTable(
  "fit_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scanId: uuid("scan_id")
      .notNull()
      .references(() => scans.id, { onDelete: "cascade" }),
    mouseId: uuid("mouse_id")
      .notNull()
      .references(() => mice.id, { onDelete: "cascade" }),
    engineVersion: text("engine_version").notNull(),
    rank: smallint("rank").notNull(),
    totalScore: score("total_score"),
    lengthScore: score("length_score"),
    gripWidthScore: score("grip_width_score"),
    heightHumpScore: score("height_hump_score"),
    frontFlareScore: score("front_flare_score"),
    thumbScore: score("thumb_score"),
    weightScore: score("weight_score"),
    reasons: jsonb("reasons").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("fit_results_scan_mouse_version").on(
      t.scanId,
      t.mouseId,
      t.engineVersion,
    ),
    check(
      "fit_results_scores_bounded",
      sql`${t.totalScore} BETWEEN 0 AND 100 AND ${t.lengthScore} BETWEEN 0 AND 100 AND ${t.gripWidthScore} BETWEEN 0 AND 100 AND ${t.heightHumpScore} BETWEEN 0 AND 100 AND ${t.frontFlareScore} BETWEEN 0 AND 100 AND ${t.thumbScore} BETWEEN 0 AND 100 AND ${t.weightScore} BETWEEN 0 AND 100`,
    ),
  ],
);

export const analysisSourceEnum = pgEnum("analysis_source", ANALYSIS_SOURCES);

/**
 * Persists Gemini analysis answers across serverless instances/deploys,
 * keyed by scan and `computeCacheKey`'s sha256 hash
 * (`src/server/analysis/cache.ts`). Rows live exactly as long as their scan:
 * the 24-hour sweep, user deletion, and account deletion cascade to the prose
 * in the same deletion bound. Cross-scan reuse is deliberately given up;
 * identical 1 mm-rounded measurements were required for a hit anyway.
 * `DrizzleAnalysisCache` (`src/server/analysis/drizzle-cache.ts`) is the only
 * writer, and only ever inserts `source: 'model'` (issue #28 acceptance
 * criterion 2: the fallback is deterministic and free to recompute, so
 * caching it saves nothing and would keep serving stale template text after
 * a transient model failure clears). `analysisSourceEnum` still carries both
 * contract values so a row's provenance is self-describing, but the CHECK
 * below is the DB-level half of the guarantee — same "code explains a
 * violation; the DB guarantees none is stored" pattern as the rubric
 * consistency checks on `mice` above.
 */
export const analysisCache = pgTable(
  "analysis_cache",
  {
    scanId: uuid("scan_id")
      .notNull()
      .references(() => scans.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    output: jsonb("output").notNull().$type<AnalysisOutput>(),
    source: analysisSourceEnum("source").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.scanId, t.key] }),
    check("analysis_cache_source_is_model", sql`${t.source} = 'model'`),
  ],
);

/**
 * DB-backed fixed-window rate limiting (`src/server/analysis/rate-limit.ts`
 * has the pure window decision; `drizzle-rate-limiter.ts` the atomic
 * upsert-increment this table backs). One row per limited key; `windowStart`
 * is an epoch-ms fixed-window boundary, not a timestamp column, so the
 * atomic upsert can compare it with plain numeric equality instead of
 * dealing with timestamp/timezone round-tripping through the HTTP driver.
 */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  windowStart: bigint("window_start", { mode: "number" }).notNull(),
  count: integer("count").notNull(),
});

// --- Survey (migration 0007, contract: src/lib/contracts/survey.ts) -------
//
// Everything about names, lists, wording and thresholds here is a candidate
// (未拍板) until Kirby confirms it.
//
// What these tables hold, and what they deliberately do not:
//   - no `scan_id`, no `session_id`, no foreign key to `scans` or
//     `scan_sessions`: a contribution survives the 24 h anonymous expiry and
//     must not point back to the scan it came from. The only link in either
//     direction is `scans.survey_contributed_at`, a mark on the scan that goes
//     with it.
//   - no timestamp finer than a day. The mark on the scan carries the exact
//     instant, so an exact instant here would let anyone with database access
//     match the contribution to the scan by time. `consented_at` is therefore
//     the start of the UTC day (a CHECK enforces it) and there is no
//     `created_at`.
//   - `feedback` (the one free-text field) and `survey_other_mice.brand` (a
//     slug picked from the contract's `OTHER_MOUSE_BRANDS`, contract v3) are
//     read by the maintainers only; the one response schema that carries
//     either is the owner-only `GET /api/survey` (`surveyMineResponseSchema`),
//     which gives a signed-in person back their own answers.
//   - the answer lists (duration, pain points, main use, size feel) are plain
//     text, not enums or CHECKs: the lists are candidates, and the contract's
//     schema is what refuses a value outside them, so a list change is not a
//     migration. The bin sizes, ranges and text lengths are stable shape and
//     are CHECKed here. The comment length imports the contract's constant, so
//     a contract change shows up as drift in `db:check`; the brand and the
//     other short text columns have a sane length bound of their own that does
//     not follow the contract (a brand is a short slug, so 32 characters is
//     room for any list the contract is likely to grow into; the list itself
//     is the schema's to enforce, not a CHECK, so adding a brand is not a
//     migration).
const BIN = sql.raw(String(CONTRIBUTION_BIN_MM));
const BRAND_SLUG_MAX_CHARS = 32;

export const surveyContributions = pgTable(
  "survey_contributions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Set for a signed-in contributor only; null is an anonymous contribution. */
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    consentVersion: text("consent_version").notNull(),
    /** Start of the UTC day on which the person ticked the consent. */
    consentedAt: timestamp("consented_at", { withTimezone: true }).notNull(),
    /** Hand length rounded DOWN to `CONTRIBUTION_BIN_MM`. */
    handLengthBinMm: smallint("hand_length_bin_mm").notNull(),
    /** Palm width rounded DOWN to `CONTRIBUTION_BIN_MM`. */
    palmWidthBinMm: smallint("palm_width_bin_mm").notNull(),
    gripStyle: gripStyleEnum("grip_style").notNull(),
    mainUse: text("main_use"),
    feedback: text("feedback"),
  },
  (t) => [
    index("survey_contributions_user_id_idx").on(t.userId),
    check(
      "survey_contributions_bins",
      // The ranges are the scan's own plausibility ranges
      // (`scan_measurements_plausible`) rounded down to the bin.
      sql`${t.handLengthBinMm} BETWEEN 100 AND 280 AND ${t.handLengthBinMm} % ${BIN} = 0 AND ${t.palmWidthBinMm} BETWEEN 50 AND 150 AND ${t.palmWidthBinMm} % ${BIN} = 0`,
    ),
    check(
      "survey_contributions_consented_on_a_day",
      sql`(${t.consentedAt} AT TIME ZONE 'UTC') = date_trunc('day', ${t.consentedAt} AT TIME ZONE 'UTC')`,
    ),
    check(
      "survey_contributions_consent_version_set",
      sql`char_length(${t.consentVersion}) BETWEEN 1 AND 100`,
    ),
    check(
      "survey_contributions_main_use_length",
      sql`${t.mainUse} IS NULL OR char_length(${t.mainUse}) BETWEEN 1 AND 40`,
    ),
    check(
      "survey_contributions_feedback_length",
      sql`${t.feedback} IS NULL OR char_length(${t.feedback}) BETWEEN 1 AND ${sql.raw(String(MAX_FEEDBACK_CHARS))}`,
    ),
  ],
);

/**
 * One person's rating of one catalogue mouse. `user_id` repeats the
 * contribution's, so a signed-in person has at most one rating per mouse across
 * every contribution (partial unique index) and a later one replaces it.
 */
export const surveyRatings = pgTable(
  "survey_ratings",
  {
    contributionId: uuid("contribution_id")
      .notNull()
      .references(() => surveyContributions.id, { onDelete: "cascade" }),
    mouseId: uuid("mouse_id")
      .notNull()
      .references(() => mice.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    satisfaction: smallint("satisfaction").notNull(),
    duration: text("duration"),
    // jsonb rather than text[]: the same HTTP-driver path `calibration_evidence`
    // already uses, and the list is a candidate.
    painPoints: jsonb("pain_points")
      .$type<PainPoint[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    isCurrent: boolean("is_current").notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.contributionId, t.mouseId] }),
    uniqueIndex("survey_ratings_user_mouse_unique")
      .on(t.userId, t.mouseId)
      .where(sql`${t.userId} IS NOT NULL`),
    index("survey_ratings_mouse_id_idx").on(t.mouseId),
    check(
      "survey_ratings_satisfaction_range",
      sql`${t.satisfaction} BETWEEN 1 AND 5`,
    ),
    check(
      "survey_ratings_pain_points_array",
      sql`jsonb_typeof(${t.painPoints}) = 'array'`,
    ),
  ],
);

/**
 * A mouse that is not in the catalogue: the brand slug the person picked from
 * the contract's `OTHER_MOUSE_BRANDS`, and how its size felt. A signed-in person
 * has one row per brand slug (partial unique index), so every brand that is not
 * listed, being the one slug `other`, is one row.
 */
export const surveyOtherMice = pgTable(
  "survey_other_mice",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contributionId: uuid("contribution_id")
      .notNull()
      .references(() => surveyContributions.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    brand: text("brand").notNull(),
    sizeFeel: text("size_feel").notNull(),
    isCurrent: boolean("is_current").notNull().default(false),
  },
  (t) => [
    index("survey_other_mice_contribution_id_idx").on(t.contributionId),
    uniqueIndex("survey_other_mice_user_brand_unique")
      .on(t.userId, t.brand)
      .where(sql`${t.userId} IS NOT NULL`),
    check(
      "survey_other_mice_brand_length",
      sql`char_length(${t.brand}) BETWEEN 1 AND ${sql.raw(String(BRAND_SLUG_MAX_CHARS))}`,
    ),
    check(
      "survey_other_mice_size_feel_length",
      sql`char_length(${t.sizeFeel}) BETWEEN 1 AND 40`,
    ),
  ],
);

// --- Result feedback (migration 0013, contract: src/lib/contracts/result-feedback.ts)
//
// A candidate (未拍板) until Kirby confirms it. The 1-to-5-star rating of a
// scan's results, with one optional comment. The same rules as the survey
// block above:
//   - no `scan_id`, no `session_id`, no foreign key to `scans` or
//     `scan_sessions`: a row survives the 24 h anonymous expiry and cannot
//     point back to the scan. The only link is `scans.result_feedback_at`, a
//     mark on the scan that goes with it.
//   - no timestamp finer than a day: `created_on` is the start of the UTC day
//     (a CHECK enforces it), the mark on the scan carries the exact instant.
//   - the snapshot columns are read from the scan on the server (engine
//     version, hand type classes, grip, calibration method, stated palm
//     thickness, the engine's first three mice with their band). They hold no
//     millimetre value and no bin. The value lists are plain text, not enums,
//     as in the survey: the contract's schema refuses a value outside them, so
//     a list change is not a migration (`grip` reuses the existing enum).
//   - `comment` is read by the maintainers only; no response schema carries it.
//   - `user_id` is set for a signed-in person only; their feedback goes with
//     the account ("Delete everything" deletes it by name, and the user's
//     cascade covers the inactive purge).
export const resultFeedback = pgTable(
  "result_feedback",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    noticeVersion: text("notice_version").notNull(),
    stars: smallint("stars").notNull(),
    comment: text("comment"),
    locale: text("locale").notNull(),
    engineVersion: text("engine_version").notNull(),
    handSize: text("hand_size"),
    handWidth: text("hand_width"),
    grip: gripStyleEnum("grip").notNull(),
    calibrationMethod: text("calibration_method").notNull(),
    palmThicknessStated: text("palm_thickness_stated"),
    /** `[{ slug, band }]`, the engine's places 1 to 3 in order. */
    topMice: jsonb("top_mice")
      .$type<{ slug: string; band: string }[]>()
      .notNull(),
    /** Start of the UTC day on which the rating was given. */
    createdOn: timestamp("created_on", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("result_feedback_user_id_idx").on(t.userId),
    check(
      "result_feedback_notice_version_set",
      sql`char_length(${t.noticeVersion}) BETWEEN 1 AND 100`,
    ),
    check("result_feedback_stars_range", sql`${t.stars} BETWEEN 1 AND 5`),
    check(
      "result_feedback_comment_length",
      sql`${t.comment} IS NULL OR char_length(${t.comment}) BETWEEN 1 AND ${sql.raw(String(MAX_FEEDBACK_CHARS))}`,
    ),
    check(
      "result_feedback_created_on_a_day",
      sql`(${t.createdOn} AT TIME ZONE 'UTC') = date_trunc('day', ${t.createdOn} AT TIME ZONE 'UTC')`,
    ),
    check(
      "result_feedback_top_mice_array",
      sql`jsonb_typeof(${t.topMice}) = 'array'`,
    ),
  ],
);

// --- Hand samples (migration 0015, contract: src/lib/contracts/hand-sample.ts)
//
// Candidate (未拍板, Kirby 2026-11-08). The de-linked copy of a scan's
// measurements, kept by default unless the person opted out before sending.
//   - no `scan_id`, `session_id` or `user_id`, no foreign key at all. A
//     user-initiated delete (one scan, an anonymous session, an account)
//     removes one value-matching copy per deleted scan in the same batch; the
//     24 h expiry, the inactive purge and the expire cron keep the copy, which
//     then cannot be traced back (contract header).
//   - no time finer than the UTC calendar month (`sampled_month`, CHECKed).
//   - millimetres rounded to whole mm by the writer (`roundSampleMm`); stored
//     as smallint so a fraction cannot slip in.
//   - written in the same `db.batch` as the scan, only when the submission
//     carried the current `sampleNotice`.
//   - value lists are plain text checked by the contract's schema, as in
//     `result_feedback`, so a new calibration method is not a migration here.
export const handSamples = pgTable(
  "hand_samples",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    noticeVersion: text("notice_version").notNull(),
    /** First day of the UTC month the scan was sent in. */
    sampledMonth: timestamp("sampled_month", { withTimezone: true }).notNull(),
    hand: handSideEnum("hand").notNull(),
    gripStyleStated: gripStyleEnum("grip_style_stated"),
    palmThicknessStated: text("palm_thickness_stated"),
    calibrationMethod: text("calibration_method").notNull(),
    measurementModelVersion: text("measurement_model_version").notNull(),
    handLengthMm: smallint("hand_length_mm").notNull(),
    palmLengthMm: smallint("palm_length_mm").notNull(),
    palmWidthMm: smallint("palm_width_mm").notNull(),
    thumbLengthMm: smallint("thumb_length_mm"),
    indexLengthMm: smallint("index_length_mm"),
    middleLengthMm: smallint("middle_length_mm"),
    ringLengthMm: smallint("ring_length_mm"),
    pinkyLengthMm: smallint("pinky_length_mm"),
  },
  (t) => [
    index("hand_samples_month_idx").on(t.sampledMonth),
    check(
      "hand_samples_notice_version_set",
      sql`char_length(${t.noticeVersion}) BETWEEN 1 AND 100`,
    ),
    check(
      "hand_samples_on_a_month",
      sql`(${t.sampledMonth} AT TIME ZONE 'UTC') = date_trunc('month', ${t.sampledMonth} AT TIME ZONE 'UTC')`,
    ),
    check(
      "hand_samples_plausible",
      sql`${t.handLengthMm} BETWEEN 100 AND 280 AND ${t.palmWidthMm} BETWEEN 50 AND 150 AND ${t.palmLengthMm} < ${t.handLengthMm}`,
    ),
  ],
);

// --- Error photos (migration 0015, contract: src/lib/contracts/error-photo.ts)
//
// Candidate (未拍板, Kirby 2026-11-08). One row per photo a person chose to
// send from a failure/report screen. The image itself is in a PRIVATE Vercel
// Blob store at `blob_pathname` (a random path). No `scan_id`, `session_id`
// or `user_id`: the deletion code (stored only as a SHA-256 hex digest) is the
// way to remove it early; the daily cron removes rows + blobs older than
// `ERROR_PHOTO_RETENTION_DAYS`. `meta` is the strict `errorPhotoMetaSchema`
// object minus `consent`, which has its own column.
export const errorPhotos = pgTable(
  "error_photos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    consentVersion: text("consent_version").notNull(),
    blobPathname: text("blob_pathname").notNull().unique(),
    deleteCodeSha256: text("delete_code_sha256").notNull().unique(),
    meta: jsonb("meta").notNull(),
    bytes: integer("bytes").notNull(),
    /** Start of the UTC day of the upload; the purge counts from it. */
    createdOn: timestamp("created_on", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("error_photos_created_on_idx").on(t.createdOn),
    check(
      "error_photos_consent_version_set",
      sql`char_length(${t.consentVersion}) BETWEEN 1 AND 100`,
    ),
    check(
      "error_photos_created_on_a_day",
      sql`(${t.createdOn} AT TIME ZONE 'UTC') = date_trunc('day', ${t.createdOn} AT TIME ZONE 'UTC')`,
    ),
    check(
      "error_photos_code_hash_hex",
      sql`${t.deleteCodeSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check("error_photos_bytes_range", sql`${t.bytes} BETWEEN 1 AND 1500000`),
    check("error_photos_meta_object", sql`jsonb_typeof(${t.meta}) = 'object'`),
  ],
);

// --- Tester shots (migration 0016, contract: src/lib/contracts/tester.ts)
//
// Candidate (未拍板, Kirby 2026-11-09). One row per shot an invited data
// tester made on the hidden `/scan/tester` page: the tape values as typed,
// the shot's conditions, how the attempt went, what the app measured, and
// (optional) where its prepared photo sits in the PRIVATE Blob store. Only the
// participant id (`P07`) identifies the person: never the secret half of the
// code, a name, an e-mail, an IP, a user agent, an account, a scan or a
// session. `day` is the Asia/Taipei date, no time. `shot_id` is the
// browser's idempotency key. The daily cron deletes the photo after
// `TESTER_PHOTO_RETENTION_DAYS` and nulls `photo_pathname`; the row stays
// until Kirby deletes it (scripts/tester-delete.ts).
const tapeMm = (name: string) =>
  numeric(name, { precision: 4, scale: 1, mode: "number" });
const testerTapeRange = (column: unknown) =>
  sql`(${column} IS NULL OR ${column} BETWEEN 50 AND 300)`;

export const testerShots = pgTable(
  "tester_shots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shotId: uuid("shot_id").notNull().unique(),
    participant: text("participant").notNull(),
    consentVersion: text("consent_version").notNull(),
    /** Asia/Taipei date of the shot; no time is kept. */
    day: date("day", { mode: "string" }).notNull(),
    hand: handSideEnum("hand").notNull(),
    /** 1, or 2 when a second measurer's readings were typed. */
    measurers: smallint("measurers").notNull(),
    handLengthA1: tapeMm("hand_length_a1").notNull(),
    /** NULL since flow v2 (one reading, migration 0017). */
    handLengthA2: tapeMm("hand_length_a2"),
    handLengthB1: tapeMm("hand_length_b1"),
    handLengthB2: tapeMm("hand_length_b2"),
    palmWidthA1: tapeMm("palm_width_a1").notNull(),
    /** NULL since flow v2 (one reading, migration 0017). */
    palmWidthA2: tapeMm("palm_width_a2"),
    palmWidthB1: tapeMm("palm_width_b1"),
    palmWidthB2: tapeMm("palm_width_b2"),
    palmWidthEdge: tapeMm("palm_width_edge"),
    phoneModel: text("phone_model").notNull(),
    /** Flow v1 only; NULL since flow v2 (migration 0017). */
    surface: text("surface"),
    /** Flow v1 only; NULL since flow v2 (migration 0017). */
    lighting: text("lighting"),
    reference: text("reference").notNull(),
    cardType: text("card_type"),
    deliberatelyPoor: boolean("deliberately_poor").notNull(),
    captureMode: text("capture_mode").notNull(),
    attempts: smallint("attempts").notNull(),
    firstTryOk: boolean("first_try_ok").notNull(),
    failureCodes: text("failure_codes").array().notNull(),
    gaveUp: boolean("gave_up").notNull(),
    measuredHandLengthMm: doublePrecision("measured_hand_length_mm"),
    measuredPalmWidthMm: doublePrecision("measured_palm_width_mm"),
    measurementModelVersion: text("measurement_model_version"),
    calibrationMethod: text("calibration_method"),
    /** Private Blob pathname `tester/<uuid>.jpg`; NULL without a photo or once purged. */
    photoPathname: text("photo_pathname").unique(),
    photoWidthPx: smallint("photo_width_px"),
    photoHeightPx: smallint("photo_height_px"),
  },
  (t) => [
    index("tester_shots_participant_idx").on(t.participant),
    index("tester_shots_day_idx").on(t.day),
    check(
      "tester_shots_participant_format",
      sql`${t.participant} ~ '^(P[0-9]{2,3}|W[A-HJ-NP-Z2-9]{8})$'`,
    ),
    check(
      "tester_shots_consent_version_set",
      sql`char_length(${t.consentVersion}) BETWEEN 1 AND 100`,
    ),
    check("tester_shots_measurers_range", sql`${t.measurers} IN (1, 2)`),
    check(
      "tester_shots_tape_plausible",
      sql`${testerTapeRange(t.handLengthA1)} AND ${testerTapeRange(t.handLengthA2)} AND ${testerTapeRange(t.handLengthB1)} AND ${testerTapeRange(t.handLengthB2)} AND ${testerTapeRange(t.palmWidthA1)} AND ${testerTapeRange(t.palmWidthA2)} AND ${testerTapeRange(t.palmWidthB1)} AND ${testerTapeRange(t.palmWidthB2)} AND ${testerTapeRange(t.palmWidthEdge)}`,
    ),
    check(
      "tester_shots_phone_model_length",
      sql`char_length(${t.phoneModel}) BETWEEN 1 AND 40`,
    ),
    check("tester_shots_attempts_range", sql`${t.attempts} BETWEEN 0 AND 50`),
    // Mirrors the contract's refinements (zero attempts only on a give-up;
    // firstTryOk means one attempt that measured).
    check(
      "tester_shots_zero_attempts_gave_up",
      sql`${t.attempts} > 0 OR ${t.gaveUp}`,
    ),
    check(
      "tester_shots_first_try_ok",
      sql`${t.firstTryOk} = (${t.attempts} = 1 AND NOT ${t.gaveUp})`,
    ),
    check(
      "tester_shots_failure_codes_count",
      sql`coalesce(array_length(${t.failureCodes}, 1), 0) <= 50`,
    ),
    check(
      "tester_shots_measured_plausible",
      sql`(${t.measuredHandLengthMm} IS NULL OR ${t.measuredHandLengthMm} BETWEEN 0 AND 400) AND (${t.measuredPalmWidthMm} IS NULL OR ${t.measuredPalmWidthMm} BETWEEN 0 AND 400)`,
    ),
    check(
      "tester_shots_measured_unless_gave_up",
      sql`${t.gaveUp} = (${t.measuredHandLengthMm} IS NULL) AND (${t.measuredHandLengthMm} IS NULL) = (${t.measuredPalmWidthMm} IS NULL)`,
    ),
    check(
      "tester_shots_photo_pathname_format",
      sql`${t.photoPathname} IS NULL OR ${t.photoPathname} ~ '^tester/[0-9a-f-]{36}[.]jpg$'`,
    ),
  ],
);

// --- Passport outcomes (migration 0018; candidate, 未拍板 2026-12-15)
//
// What a signed-in person reported about a mouse through their own AI
// assistant (hand-passport tool `report_outcome`, Kirby 2026-12-14 (a)):
// kept / returned / deciding / did not buy, an optional 1-to-5 comfort, the
// grip they use on it and one optional note. Tied to the account AND to the
// scan the passport read (the latest one), so it goes with either: deleting
// the scan, the account ("Delete everything" deletes the scan sessions and
// the user, both cascade here) or the 90-day inactive purge removes it. The
// owner sees and deletes each row on 「我的檔案」.
//   - The length / width / height feel is NOT stored here: when it can, the
//     tool writes it as a survey rating through the survey's own repo (see
//     src/server/passport-mcp/outcomes.ts), so calibration reads it with no
//     special case. This table keeps what the survey has no column for.
//   - `outcome` and `source` are plain text, checked by the tool's schema,
//     as in `result_feedback`: a list change is not a migration.
//   - Migrate BEFORE deploying the code that writes it; until then the tool
//     answers that saving is not available yet (no 500).
export const PASSPORT_OUTCOME_NOTE_MAX_CHARS = 500;

export const passportOutcomes = pgTable(
  "passport_outcomes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scanId: uuid("scan_id")
      .notNull()
      .references(() => scans.id, { onDelete: "cascade" }),
    mouseId: uuid("mouse_id")
      .notNull()
      .references(() => mice.id, { onDelete: "cascade" }),
    outcome: text("outcome").notNull(),
    comfort: smallint("comfort"),
    grip: gripStyleEnum("grip"),
    note: text("note"),
    /** Where the report came from; only "connector" today. */
    source: text("source").notNull().default("connector"),
    createdAt: createdAt(),
  },
  (t) => [
    index("passport_outcomes_user_id_idx").on(t.userId, t.createdAt),
    index("passport_outcomes_scan_id_idx").on(t.scanId),
    check(
      "passport_outcomes_outcome_length",
      sql`char_length(${t.outcome}) BETWEEN 1 AND 40`,
    ),
    check(
      "passport_outcomes_comfort_range",
      sql`${t.comfort} IS NULL OR ${t.comfort} BETWEEN 1 AND 5`,
    ),
    check(
      "passport_outcomes_note_length",
      sql`${t.note} IS NULL OR char_length(${t.note}) BETWEEN 1 AND ${sql.raw(String(PASSPORT_OUTCOME_NOTE_MAX_CHARS))}`,
    ),
    check(
      "passport_outcomes_source_length",
      sql`char_length(${t.source}) BETWEEN 1 AND 40`,
    ),
  ],
);
