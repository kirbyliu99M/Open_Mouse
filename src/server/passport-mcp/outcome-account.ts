/**
 * The account page's side of `report_outcome` storage (candidate, 未拍板
 * 2026-12-15): reading the owner's reports for 「使用回報」 and deleting one.
 * Pure apart from the injected repo and identity, so both are tested
 * without a database or a session. The server action
 * (src/app/account/outcome-actions.ts) and the page wire the real ones.
 */
import {
  isMissingTableError,
  type PassportOutcomeRepo,
  type StoredOutcome,
} from "./outcomes";

/** One report as the client section gets it: the date as an ISO string. */
export interface OutcomeView {
  id: string;
  mouseName: string;
  outcome: string;
  comfort: number | null;
  grip: string | null;
  /** The person's own note, drawn as plain text (fixer, 2026-12-15). */
  note: string | null;
  createdAt: string;
}

/**
 * What the page draws: rows, or a read error. null: draw nothing (no report
 * yet, or the table is not migrated yet, so the section stays hidden).
 */
export type OutcomesState =
  { kind: "ok"; rows: OutcomeView[] } | { kind: "error" };

export async function readOutcomesState(
  repo: Pick<PassportOutcomeRepo, "listForUser">,
  userId: string,
  onError?: (error: unknown) => void,
): Promise<OutcomesState | null> {
  let rows: StoredOutcome[];
  try {
    rows = await repo.listForUser(userId);
  } catch (error) {
    if (isMissingTableError(error)) return null;
    onError?.(error);
    return { kind: "error" };
  }
  if (rows.length === 0) return null;
  return {
    kind: "ok",
    rows: rows.map((r) => ({
      id: r.id,
      mouseName: r.mouseName,
      outcome: r.outcome,
      comfort: r.comfort,
      grip: r.grip,
      note: r.note,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

export type OutcomeDeleteState = "idle" | "error";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OutcomeDeleteDeps {
  /** The signed-in caller from the session only, or null. */
  getUserId: () => Promise<string | null>;
  repo: Pick<PassportOutcomeRepo, "deleteForUser">;
  /** A failed delete: the error's class only. */
  onError?: (error: unknown) => void;
}

/**
 * Deletes one report of the signed-in caller. The form names only the row's
 * id; the owner comes from the session, and the repo deletes the row only
 * when both match, so another person's id deletes nothing. "idle" also when
 * there was nothing to delete (already gone, or not theirs): the page then
 * re-renders without it, and a probe learns nothing.
 */
export async function deleteOwnOutcome(
  deps: OutcomeDeleteDeps,
  formData: FormData,
): Promise<OutcomeDeleteState> {
  const userId = await deps.getUserId();
  if (userId === null || userId === "") return "error";
  const id = formData.get("id");
  if (typeof id !== "string" || !UUID.test(id)) return "error";
  try {
    await deps.repo.deleteForUser(userId, id);
  } catch (error) {
    deps.onError?.(error);
    return "error";
  }
  return "idle";
}
