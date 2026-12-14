"use client";

import { useActionState, useId } from "react";
import { useFormStatus } from "react-dom";
import { useLocale } from "@/client/i18n/LocaleProvider";
import { accountCopy, type AccountCopy } from "@/lib/copy/account";
import { disconnectAssistant, type DisconnectState } from "./assistant-actions";
import { formatMonthDay } from "./profile-model";

/** One connection as the server read it (`listConnectedAssistants`), serialised for the client. */
export interface AssistantRow {
  family: string;
  label: string | null;
  /** ISO timestamp of the grant's expiry. */
  expiresAt: string;
  /** ISO timestamp of when it was connected, or null when unknown (older id). */
  connectedAt: string | null;
  /**
   * Granted `passport:report` (2026-12-15, candidate, 未拍板). false: the
   * row says 「只能讀取」 and a note says how to reconnect.
   */
  canReport: boolean;
}

export type AssistantsState =
  { kind: "ok"; rows: AssistantRow[] } | { kind: "error" };

/**
 * 「已連接的 AI 助理」 (spec 3.7, 7.3; Pencil AU-6; candidate, 未拍板): the
 * description line (when there is anything to disconnect), one row
 * per connection (icon, name, 「M/D 連接」, a red 「中斷連接」 text button), and
 * the note that signing out does not disconnect. A connection without
 * `passport:report` adds 「 · 只能讀取」 to its date line, and one note under
 * the list says how to reconnect (2026-12-15, candidate, 未拍板). The page draws it only when
 * the OAuth env is set. Each button is a plain form posting to a server
 * action, so it works before hydration; the page re-renders after it.
 *
 * The date is when it was connected, read from the family id (see
 * src/server/passport-mcp/oauth/connections.ts); when that cannot be read the
 * row shows 「有效到」 and the grant's expiry instead.
 */
export function AssistantsSection({ state }: { state: AssistantsState }) {
  const locale = useLocale();
  const copy = accountCopy(locale);
  const headingId = useId();
  const [result, action] = useActionState<DisconnectState, FormData>(
    disconnectAssistant,
    "idle",
  );
  const rows = state.kind === "ok" ? state.rows : [];
  const showAll = state.kind === "error" || rows.length > 1;
  const anyReadOnly = rows.some((row) => !row.canReport);

  return (
    <section className="profile-section" aria-labelledby={headingId}>
      <div className="profile-section-head">
        <h2 id={headingId}>{copy.assistantsHeading}</h2>
      </div>
      {(rows.length > 0 || state.kind === "error") && (
        <p className="profile-muted">{copy.assistantsIntro}</p>
      )}
      {state.kind === "ok" && rows.length === 0 && (
        <p className="profile-muted">{copy.assistantsEmpty}</p>
      )}
      {state.kind === "error" && (
        <p className="profile-muted" role="status">
          {copy.assistantsReadError}
        </p>
      )}
      {(rows.length > 0 || showAll) && (
        <ul className="profile-rows">
          {rows.map((row) => {
            const name = row.label ?? copy.assistantFallbackName;
            const date = row.connectedAt
              ? copy.assistantConnectedOn(
                  formatMonthDay(row.connectedAt, locale),
                )
              : copy.assistantActiveUntil(
                  formatMonthDay(row.expiresAt, locale),
                );
            const meta = row.canReport
              ? date
              : `${date} · ${copy.assistantReadOnly}`;
            return (
              <li key={row.family}>
                <div className="profile-row profile-mouse">
                  <AssistantIcon />
                  <span className="profile-mouse-text">
                    <span className="profile-mouse-name">{name}</span>
                    <span className="profile-mouse-meta">{meta}</span>
                  </span>
                  <form action={action}>
                    <input type="hidden" name="target" value={row.family} />
                    <DisconnectButton
                      copy={copy}
                      label={copy.disconnect}
                      ariaLabel={copy.disconnectLabel(name, meta)}
                    />
                  </form>
                </div>
              </li>
            );
          })}
          {showAll && (
            <li>
              <form action={action}>
                <input type="hidden" name="target" value="all" />
                <DisconnectButton copy={copy} label={copy.disconnectAll} wide />
              </form>
            </li>
          )}
        </ul>
      )}
      {anyReadOnly && (
        <p className="profile-fine">{copy.assistantsReadOnlyNote}</p>
      )}
      {result === "error" && (
        <p className="status-error" role="status">
          {copy.disconnectError}
        </p>
      )}
      <p className="profile-fine">{copy.assistantsSignOutNote}</p>
    </section>
  );
}

function DisconnectButton({
  copy,
  label,
  ariaLabel,
  wide = false,
}: {
  copy: AccountCopy;
  label: string;
  ariaLabel?: string;
  wide?: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={
        wide
          ? "profile-row profile-text-button profile-danger"
          : "profile-text-button profile-danger profile-assistant-disconnect"
      }
      disabled={pending}
      aria-label={pending ? copy.disconnecting : ariaLabel}
    >
      {pending ? copy.disconnecting : label}
    </button>
  );
}

/** A generic chat-bubble mark: no product logo (trademarks stay off the page). */
function AssistantIcon() {
  return (
    <svg
      className="profile-assistant-icon"
      viewBox="0 0 24 24"
      width="24"
      height="24"
      focusable="false"
      aria-hidden="true"
    >
      <path
        d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-7.2L8 19.5v-3H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M8.5 11h.01M12 11h.01M15.5 11h.01"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
