/**
 * `report_outcome` storage (Kirby 2026-12-14; every rule here is a
 * candidate, 未拍板 (2026-12-15)).
 *
 * (a) The outcome (kept / returned / deciding / did not buy), the comfort,
 *     the grip and the note are kept in the person's account, tied to the
 *     scan the passport read (`passport_outcomes`), seen and deleted on
 *     「我的檔案」.
 * (b) The length / width / height feel counts as a survey rating, the same
 *     as the website survey, so the automatic calibration reads it with no
 *     special case (`surveyReferencesFor` reads `survey_ratings`).
 *
 * How (b) maps onto the survey, which has no -1 / 0 / 1 column. A survey
 * rating is 1 to 5 stars (`satisfaction`) and the dimensions that bothered the
 * person (`painPoints`); calibration reads a rating of 4 or 5 as "just right"
 * on every dimension that is not a pain point, and says nothing about a pain
 * point (src/server/fit/auto-calibration.ts). So:
 *   - comfort (1 to 5) is the rating's satisfaction;
 *   - a dimension answered -1 or 1 (too short / long, ...) is a pain point;
 *     0 (just right) is not. The direction is lost: the survey cannot hold it.
 *   - only a mouse the person held (kept or returned), and only when comfort
 *     and ALL THREE dimensions are answered: a dimension left out would be
 *     read as "just right" by the survey's rule, which the person never said.
 * The write goes through the survey repo's own edit path (`readAnswers`, then
 * `replaceAnswers` with the whole set, checked by `surveyEditSchema`, as
 * `PUT /api/survey` does), so its rules hold: one rating per mouse per
 * account (a later one replaces it, taking the new satisfaction and pain
 * points and clearing the duration, the survey's repeat rule; the current
 * marker stays), at most `MAX_ACCOUNT_MICE` mice, and no rating without a
 * contribution (a survey answered once on the results page, with its own
 * consent). Without one nothing is written to the survey and the answer says
 * so; the tool never creates a contribution, because that would put the hand
 * profile into the similar-hand pool without the survey's consent tick.
 *
 * Known limit: the read and the replace are two steps, so an edit on
 * 「我的檔案」 at the same instant can win over this one (or the other way).
 */
import type { FitResponse, GripStyle } from "../../lib/contracts/fit";
import {
  surveyEditSchema,
  type PainPoint,
  type SurveyEdit,
} from "../../lib/contracts/survey";
import { buildAnswersWrite } from "../survey/profile";
import type { StoredAnswers, SurveyRepo } from "../survey/repo";
import {
  findMouse,
  normaliseName,
  similarNames,
  type FindResult,
} from "./present";

export const OUTCOMES = [
  "kept",
  "returned",
  "deciding",
  "did_not_buy",
] as const;
export type Outcome = (typeof OUTCOMES)[number];

/**
 * Outcomes after which the person has held the mouse, so its feel can count
 * as a survey rating. candidate, 未拍板 (2026-12-15).
 */
export const HELD_OUTCOMES: ReadonlySet<Outcome> = new Set([
  "kept",
  "returned",
]);

/** -1 short / narrow / low, 0 just right, 1 long / wide / high (`fitFeelSchema`'s words). */
export type FeelAnswer = -1 | 0 | 1;
export const FEEL_DIMENSIONS = ["length", "width", "height"] as const;
export type FeelDimension = (typeof FEEL_DIMENSIONS)[number];
export type OutcomeFeel = Partial<Record<FeelDimension, FeelAnswer>>;

export interface OutcomeReport {
  outcome: Outcome;
  comfort?: number;
  grip?: GripStyle;
  note?: string;
  feel: OutcomeFeel;
}

// ---- which mouse ----------------------------------------------------------

export type ResolvedMouse =
  | { status: "found"; slug: string; name: string }
  | { status: "ambiguous"; names: string[] }
  | { status: "none"; didYouMean: string[] };

type Hit = Extract<FindResult, { status: "found" }>["hit"];

/** The catalogue slug of what `findMouse` matched: a card, one of its variants, or an excluded mouse. */
function slugOfHit(hit: Hit): string | null {
  if (hit.kind === "excluded") return hit.exclusion?.slug ?? null;
  if (!hit.entry) return null;
  if (hit.kind === "ranked") return hit.entry.mouse.slug;
  const variant = (hit.entry.variants ?? []).find(
    (v) => normaliseName(v.model) === hit.model,
  );
  return variant?.slug ?? null;
}

/**
 * The mouse a report names, with `check_fit`'s own matching (`findMouse`,
 * then `similarNames` when nothing matched), so the two tools agree on what a
 * name means. Never picks one of several.
 */
export function resolveOutcomeMouse(
  fit: FitResponse,
  query: string,
): ResolvedMouse {
  const found = findMouse(fit, query);
  if (found.status === "ambiguous") {
    return { status: "ambiguous", names: found.names };
  }
  if (found.status === "found") {
    const slug = slugOfHit(found.hit);
    if (slug !== null) return { status: "found", slug, name: found.hit.name };
  }
  return { status: "none", didYouMean: similarNames(fit, query) };
}

// ---- the survey side --------------------------------------------------------

/** Why the feel did not become a survey rating; `saved` when it did. */
export type CalibrationStatus =
  | "saved"
  | "no_feel"
  | "partial_feel"
  | "no_comfort"
  | "not_held"
  | "needs_survey"
  | "too_many"
  | "failed";

export type SurveyRatingPlan =
  | { kind: "rating"; satisfaction: number; painPoints: PainPoint[] }
  | {
      kind: "skip";
      reason: "no_feel" | "partial_feel" | "no_comfort" | "not_held";
    };

/** What the report gives the survey, or why it gives nothing. Pure. */
export function surveyRatingOf(report: OutcomeReport): SurveyRatingPlan {
  const answered = FEEL_DIMENSIONS.filter((d) => report.feel[d] !== undefined);
  if (answered.length === 0) return { kind: "skip", reason: "no_feel" };
  if (!HELD_OUTCOMES.has(report.outcome)) {
    return { kind: "skip", reason: "not_held" };
  }
  if (answered.length < FEEL_DIMENSIONS.length) {
    return { kind: "skip", reason: "partial_feel" };
  }
  if (report.comfort === undefined) {
    return { kind: "skip", reason: "no_comfort" };
  }
  return {
    kind: "rating",
    satisfaction: report.comfort,
    painPoints: FEEL_DIMENSIONS.filter((d) => report.feel[d] !== 0),
  };
}

/**
 * The person's whole set of survey answers with this one rating put in, as
 * the edit body `PUT /api/survey` takes, or null when the survey's schema
 * refuses it (more than `MAX_ACCOUNT_MICE` mice, or a stored value the
 * contract no longer knows). Pure.
 */
export function mergedSurveyEdit(
  stored: StoredAnswers,
  slug: string,
  rating: { satisfaction: number; painPoints: PainPoint[] },
): SurveyEdit | null {
  let replaced = false;
  const ratings = stored.ratings.map((r) => {
    if (r.slug !== slug) {
      return {
        slug: r.slug,
        satisfaction: r.satisfaction,
        ...(r.duration === null ? {} : { duration: r.duration }),
        painPoints: r.painPoints,
        current: r.isCurrent,
      };
    }
    replaced = true;
    // The survey's repeat rule: the new answer's satisfaction and pain points,
    // no duration (an absent one clears it), the current marker kept.
    return { slug, ...rating, current: r.isCurrent };
  });
  if (!replaced) ratings.push({ slug, ...rating, current: false });
  const parsed = surveyEditSchema.safeParse({
    mainUse: stored.mainUse,
    feedback: stored.feedback,
    ratings,
    otherMice: stored.otherMice.map((m) => ({
      brand: m.brand,
      sizeFeel: m.sizeFeel,
      current: m.isCurrent,
    })),
  });
  return parsed.success ? parsed.data : null;
}

async function writeSurveyRating(
  survey: Pick<
    SurveyRepo,
    "readAnswers" | "findMouseIdsBySlug" | "replaceAnswers"
  >,
  userId: string,
  slug: string,
  rating: { satisfaction: number; painPoints: PainPoint[] },
): Promise<CalibrationStatus> {
  const stored = await survey.readAnswers(userId);
  const body = mergedSurveyEdit(stored, slug, rating);
  if (body === null) return "too_many";
  const ids = await survey.findMouseIdsBySlug(body.ratings.map((r) => r.slug));
  if (body.ratings.some((r) => !ids.has(r.slug))) return "failed";
  const result = await survey.replaceAnswers(
    userId,
    buildAnswersWrite(body, ids),
  );
  return result === "no_contribution" ? "needs_survey" : "saved";
}

// ---- the outcome row ------------------------------------------------------

export interface OutcomeRow {
  userId: string;
  scanId: string;
  mouseSlug: string;
  outcome: Outcome;
  comfort: number | null;
  grip: GripStyle | null;
  note: string | null;
}

/** One stored outcome as the owner sees it on 「我的檔案」. */
export interface StoredOutcome {
  id: string;
  /** "Brand Model" of the mouse's current catalogue row. */
  mouseName: string;
  outcome: string;
  comfort: number | null;
  grip: string | null;
  createdAt: Date;
}

/** The DB seam for `passport_outcomes`. Real: `./outcome-repo.ts`. */
export interface PassportOutcomeRepo {
  /**
   * Nothing is written unless the slug is a catalogue mouse (`unknown_mouse`)
   * and the scan exists and belongs to the user (`scan_gone`).
   */
  insert(row: OutcomeRow): Promise<"stored" | "unknown_mouse" | "scan_gone">;
  /** The owner's outcomes, newest first. */
  listForUser(userId: string): Promise<StoredOutcome[]>;
  /** Deletes one row only when it belongs to `userId`; false when there was none. */
  deleteForUser(userId: string, id: string): Promise<boolean>;
}

/**
 * True for Postgres "undefined_table" (42P01), wherever the driver put the
 * code (`error.code`, or the `cause` drizzle wraps it in): the code deployed
 * before `passport_outcomes` was migrated.
 */
export function isMissingTableError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (
      typeof current === "object" &&
      (current as { code?: unknown }).code === "42P01"
    ) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export type SaveOutcomeResult =
  | { status: "unavailable" }
  | { status: "unknown_mouse" }
  | { status: "scan_gone" }
  | { status: "saved"; calibration: CalibrationStatus };

export interface SaveOutcomeDeps {
  outcomes: Pick<PassportOutcomeRepo, "insert">;
  survey: Pick<
    SurveyRepo,
    "readAnswers" | "findMouseIdsBySlug" | "replaceAnswers"
  >;
  /** A failed survey write: the error's class only (the outcome is already kept). */
  onSurveyError?: (error: unknown) => void;
}

/**
 * Keeps one report: the outcome row first, then, when the report can be a
 * survey rating, the survey write. A missing table is `unavailable` and
 * nothing at all is written (not even the survey rating), so the answer can
 * truthfully say nothing was saved. A failed survey write after the row is
 * stored is `failed`, not an error: the outcome is kept.
 */
export async function saveOutcome(
  deps: SaveOutcomeDeps,
  userId: string,
  scanId: string,
  slug: string,
  report: OutcomeReport,
): Promise<SaveOutcomeResult> {
  try {
    const inserted = await deps.outcomes.insert({
      userId,
      scanId,
      mouseSlug: slug,
      outcome: report.outcome,
      comfort: report.comfort ?? null,
      grip: report.grip ?? null,
      note: report.note ?? null,
    });
    if (inserted !== "stored") return { status: inserted };
  } catch (error) {
    if (isMissingTableError(error)) return { status: "unavailable" };
    throw error;
  }
  const plan = surveyRatingOf(report);
  if (plan.kind === "skip") {
    return { status: "saved", calibration: plan.reason };
  }
  try {
    return {
      status: "saved",
      calibration: await writeSurveyRating(deps.survey, userId, slug, {
        satisfaction: plan.satisfaction,
        painPoints: plan.painPoints,
      }),
    };
  } catch (error) {
    deps.onSurveyError?.(error);
    return { status: "saved", calibration: "failed" };
  }
}
