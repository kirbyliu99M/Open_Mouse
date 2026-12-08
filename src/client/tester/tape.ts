/**
 * The tester page's tape form, pure (candidate 未拍板; contract
 * src/lib/contracts/tester.ts): what was typed -> the contract's `tape`, and
 * the averages the result screen compares with. Flow v2 (Kirby 2026-12-08:
 * "改成量一次"): one reading of each measure, so the draft is one text per
 * measure and the tape carries `a.first` only. Unit-tested in
 * tests/unit/tester-client.test.ts.
 */
import type { TesterRecord } from "../../lib/contracts/tester";

export type TesterTape = TesterRecord["tape"];

export interface TapeDraft {
  readonly hand: "left" | "right" | null;
  readonly handLength: string;
  readonly palmWidth: string;
}

export const EMPTY_TAPE: TapeDraft = {
  hand: null,
  handLength: "",
  palmWidth: "",
};

/**
 * A typed tape value: "" -> null, a number from 50 to 300 with at most one
 * decimal -> that number, anything else -> "invalid". A comma decimal is read
 * as a point.
 */
export function parseTapeMm(raw: string): number | null | "invalid" {
  const text = raw.trim().replace(",", ".");
  if (text === "") return null;
  if (!/^\d{2,3}(\.\d)?$/.test(text)) return "invalid";
  const value = Number(text);
  return value >= 50 && value <= 300 ? value : "invalid";
}

export type TapeField = "hand" | "handLength" | "palmWidth";
export type TapeFieldError = "required" | "invalid" | "handRequired";

/** Field -> its problem, for the form. */
export type TapeErrors = Partial<Record<TapeField, TapeFieldError>>;

/** The draft as the contract's `tape`, or the errors to show. */
export function buildTape(
  draft: TapeDraft,
): { ok: true; tape: TesterTape } | { ok: false; errors: TapeErrors } {
  const errors: TapeErrors = {};
  if (!draft.hand) errors.hand = "handRequired";
  const read = (field: "handLength" | "palmWidth") => {
    const value = parseTapeMm(draft[field]);
    if (value === null) errors[field] = "required";
    else if (value === "invalid") errors[field] = "invalid";
    return typeof value === "number" ? value : undefined;
  };
  const handLength = read("handLength");
  const palmWidth = read("palmWidth");
  if (
    !draft.hand ||
    handLength === undefined ||
    palmWidth === undefined ||
    Object.keys(errors).length > 0
  )
    return { ok: false, errors };
  return {
    ok: true,
    tape: {
      hand: draft.hand,
      handLength: { a: { first: handLength } },
      palmWidth: { a: { first: palmWidth } },
    },
  };
}

/** The errors still standing in `shown` after an edit: a fixed field's error goes, no new one appears. */
export function errorsStillShown(
  shown: TapeErrors,
  draft: TapeDraft,
): TapeErrors {
  if (Object.keys(shown).length === 0) return shown;
  const built = buildTape(draft);
  const still = built.ok ? {} : built.errors;
  return Object.fromEntries(
    Object.entries(shown).filter(([key]) => key in still),
  ) as TapeErrors;
}

/**
 * Whether the two values look typed into each other's box: the knuckle-base
 * palm width is always well under the hand length (a hint, never a block).
 */
export function looksSwapped(draft: TapeDraft): boolean {
  const length = parseTapeMm(draft.handLength);
  const width = parseTapeMm(draft.palmWidth);
  return typeof length === "number" && typeof width === "number"
    ? width >= length
    : false;
}

/**
 * The mean of every reading of one measure: A's, plus B's when typed. Flow v2
 * sends one reading; flow v1's records had two (contract: `second` optional).
 */
export function tapeAverage(measure: TesterTape["handLength"]): number {
  const values = [
    measure.a.first,
    measure.a.second,
    ...(measure.b ? [measure.b.first, measure.b.second] : []),
  ].filter((v): v is number => v !== undefined);
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/** The draft a tape already built was typed as (to edit it again). */
export function draftOf(tape: TesterTape): TapeDraft {
  return {
    hand: tape.hand,
    handLength: String(tape.handLength.a.first),
    palmWidth: String(tape.palmWidth.a.first),
  };
}

/** App minus tape, rounded to 0.1 mm, signed ("+2.3" / "-1.0" / "0.0"). */
export function formatDiffMm(appMm: number, tapeMm: number): string {
  const d = Math.round((appMm - tapeMm) * 10) / 10;
  if (Object.is(d, -0) || d === 0) return "0.0";
  return `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}`;
}
