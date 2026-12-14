"use client";

import { useActionState, useId } from "react";
import { useFormStatus } from "react-dom";
import { useLocale } from "@/client/i18n/LocaleProvider";
import type { Locale } from "@/lib/contracts/locale";
import { accountCopy, type AccountCopy } from "@/lib/copy/account";
import type {
  OutcomeDeleteState,
  OutcomeView,
  OutcomesState,
} from "@/server/passport-mcp/outcome-account";
import { deleteOutcome } from "./outcome-actions";
import { formatMonthDay } from "./profile-model";

/**
 * 「使用回報」 (report_outcome storage; candidate, 未拍板 2026-12-15): what the
 * person reported about a mouse through their AI assistant, one row each
 * (mouse name; outcome, comfort, grip and date; the person's own note, as
 * plain React text, never HTML; a red 「刪除」 text button),
 * in the style of 「已連接的 AI 助理」. Each button is a plain form posting to
 * a server action, so it works before hydration; the page re-renders after.
 * The page draws it only when there is at least one report (or a read error).
 */
export function OutcomesSection({ state }: { state: OutcomesState }) {
  const locale = useLocale();
  const copy = accountCopy(locale);
  const headingId = useId();
  const [result, action] = useActionState<OutcomeDeleteState, FormData>(
    deleteOutcome,
    "idle",
  );

  return (
    <section className="profile-section" aria-labelledby={headingId}>
      <div className="profile-section-head">
        <h2 id={headingId}>{copy.outcomesHeading}</h2>
      </div>
      <p className="profile-muted">{copy.outcomesIntro}</p>
      {state.kind === "error" && (
        <p className="profile-muted" role="status">
          {copy.outcomesReadError}
        </p>
      )}
      {state.kind === "ok" && (
        <ul className="profile-rows">
          {state.rows.map((row) => {
            const meta = outcomeMeta(row, copy, locale);
            return (
              <li key={row.id}>
                <div className="profile-row profile-mouse">
                  <span className="profile-mouse-text">
                    <span className="profile-mouse-name">{row.mouseName}</span>
                    <span className="profile-mouse-meta">{meta}</span>
                    {row.note !== null && (
                      <span className="profile-mouse-meta profile-outcome-note">
                        {row.note}
                      </span>
                    )}
                  </span>
                  <form action={action}>
                    <input type="hidden" name="id" value={row.id} />
                    <DeleteButton
                      copy={copy}
                      ariaLabel={copy.deleteOutcomeLabel(row.mouseName, meta)}
                    />
                  </form>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {result === "error" && (
        <p className="status-error" role="status">
          {copy.deleteOutcomeError}
        </p>
      )}
    </section>
  );
}

/** "留著・舒適度 4/5・抓握・12/15": the parts the report has, in that order. */
export function outcomeMeta(
  row: Pick<OutcomeView, "outcome" | "comfort" | "grip" | "createdAt">,
  copy: AccountCopy,
  locale: Locale,
): string {
  const labels: Record<string, string> = copy.outcomeLabels;
  const grips: Record<string, string> = copy.grip;
  const parts = [
    labels[row.outcome] ?? row.outcome,
    row.comfort === null ? null : copy.outcomeComfort(row.comfort),
    row.grip === null ? null : (grips[row.grip] ?? null),
    formatMonthDay(row.createdAt, locale),
  ];
  return parts
    .filter((p): p is string => p !== null && p !== "")
    .join(locale === "zh-TW" ? "・" : " · ");
}

function DeleteButton({
  copy,
  ariaLabel,
}: {
  copy: AccountCopy;
  ariaLabel: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className="profile-text-button profile-danger profile-assistant-disconnect"
      disabled={pending}
      aria-label={pending ? copy.deletingOutcome : ariaLabel}
    >
      {pending ? copy.deletingOutcome : copy.deleteOutcome}
    </button>
  );
}
