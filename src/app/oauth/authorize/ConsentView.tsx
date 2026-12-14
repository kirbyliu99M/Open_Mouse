/**
 * The views of `/oauth/authorize` (Pencil AU-2 sign-in and AU-3 consent,
 * Palmate.pen sections 15–16; decisions 2026-12-13; candidate, 未拍板):
 * dark #060709 card with a blue glow on top, the Palmate mark, a 26–28 px
 * bold white title, #B5B5BD body, the white BTN-1 pill (52 px) for the main
 * action and a blue #7FA8FF text link (44 px) for the other, 13 px centred
 * fine print.
 *
 * Top bar (Pencil AU-2 / AU-3): 「‹ 返回 Claude」 on the left, a plain link to
 * the model's `backUrl` (the validated redirect URI with
 * `error=access_denied`, the same answer as 「不允許」; see
 * `backToClientUrl`), and 「連接 AI 助理」 on the right. The message view has
 * no back link: its request could not be validated.
 *
 * Pure display: server components with no client script. The consent form is
 * a native `<form method="post" action="/api/oauth/authorize">` (same origin,
 * allowed by CSP `form-action 'self'`); both buttons submit it with
 * `decision=allow|deny`. 「允許」 comes first, so Enter means allow only after
 * the person has read the line above it. The sign-in and switch-account
 * buttons are server-action forms (`actions.ts`).
 *
 * Every word comes from `src/lib/copy/oauth.ts` (草稿，未拍板（candidate）).
 */
import type { ReactNode } from "react";
import { Avatar } from "@/components/nav/Avatar";
import type { OAuthCopy } from "@/lib/copy/oauth";
import type { ConsentField } from "@/server/passport-mcp/oauth/authorize-page";

/** The privacy notice, which has the full 「連接 AI 助理」 item (三.9). */
export const PRIVACY_HREF = "/privacy";

export const CONSENT_FORM_ACTION = "/api/oauth/authorize";

type FormAction = (formData: FormData) => void | Promise<void>;

interface TopBar {
  copy: OAuthCopy;
  label: string;
  backUrl: string;
}

function Shell({ top, children }: { top?: TopBar; children: ReactNode }) {
  return (
    <main className="oauth">
      <div className="oauth-card">
        {top && (
          <nav className="oauth-top">
            {/* A plain link: it leaves this site for the client's own callback. */}
            <a className="oauth-back" href={top.backUrl}>
              <span aria-hidden="true">‹ </span>
              {top.copy.backToClient(top.label)}
            </a>
            <span className="oauth-top-label">{top.copy.headerLabel}</span>
          </nav>
        )}
        {/* eslint-disable-next-line @next/next/no-img-element -- our own fixed SVG mark; decorative, the title names the page */}
        <img
          className="oauth-mark"
          src="/images/brand/palmate-glass-36.svg"
          alt=""
          width={56}
          height={56}
        />
        {children}
      </div>
    </main>
  );
}

export function SignInView({
  copy,
  label,
  backUrl,
  signInAction,
}: {
  copy: OAuthCopy;
  label: string;
  backUrl: string;
  signInAction: FormAction;
}) {
  return (
    <Shell top={{ copy, label, backUrl }}>
      <h1 className="oauth-title">{copy.signInTitle}</h1>
      <p className="oauth-body">{copy.signInBody(label)}</p>
      <form action={signInAction} className="oauth-actions">
        <button type="submit" className="oauth-primary">
          {/* eslint-disable-next-line @next/next/no-img-element -- Google's G, unaltered (see src/app/account/AuthButton.tsx) */}
          <img
            className="oauth-google-mark"
            src="/images/google-g.png"
            alt=""
            width={28}
            height={28}
          />
          <span>{copy.continueWithGoogle}</span>
        </button>
      </form>
      <p className="oauth-fine-print">{copy.signInFinePrint}</p>
    </Shell>
  );
}

export interface ConsentAccount {
  /** The full address (red-team 7: never masked, so a wrong account is obvious). */
  email: string | null;
  name: string | null;
  image: string | null;
}

export function ConsentView({
  copy,
  label,
  host,
  backUrl,
  account,
  fields,
  canSave,
  switchAccountAction,
}: {
  copy: OAuthCopy;
  label: string;
  host: string;
  backUrl: string;
  account: ConsentAccount;
  fields: readonly ConsentField[];
  /**
   * The request grants `passport:report` (2026-12-15, Kirby's option B;
   * candidate, 未拍板): only then is the 「可以存到你的帳號」 section shown.
   */
  canSave: boolean;
  switchAccountAction: FormAction;
}) {
  const who = account.email ?? account.name;
  return (
    <Shell top={{ copy, label, backUrl }}>
      {/* Decorative: the title says who is asking. */}
      <p className="oauth-pair" aria-hidden="true">
        Palmate <span className="oauth-pair-arrow">⇄</span> {label}
      </p>
      <h1 className="oauth-title">{copy.consentTitle(label)}</h1>

      <div className="oauth-account">
        <Avatar image={account.image} className="avatar oauth-avatar" />
        <p className="oauth-account-text">
          {who ? (
            <>
              {copy.signedInBefore}
              <span className="oauth-account-email">{who}</span>
              {copy.signedInAfter}
            </>
          ) : (
            copy.signedIn
          )}
        </p>
        <form action={switchAccountAction} className="oauth-switch-form">
          <button type="submit" className="oauth-link oauth-switch">
            {copy.switchAccount}
          </button>
        </form>
      </div>

      <p className="oauth-requester">
        <span className="oauth-label">{copy.requestedBy}</span>{" "}
        <span className="oauth-requester-name">
          {copy.requester(label, host)}
        </span>
      </p>

      <section className="oauth-scope" aria-label={copy.canHeading(label)}>
        <h2 className="oauth-scope-heading">{copy.canHeading(label)}</h2>
        <ul className="oauth-scope-list">
          {copy.canRead.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        {canSave && (
          <>
            <h2 className="oauth-scope-heading">
              {copy.canSaveHeading(label)}
            </h2>
            <ul className="oauth-scope-list">
              {copy.canSave.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </>
        )}
        <h2 className="oauth-scope-heading">{copy.cannotHeading}</h2>
        <ul className="oauth-scope-list oauth-scope-not">
          {copy.cannotRead.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p className="oauth-body">{copy.promise(label)}</p>
      </section>

      <form
        method="post"
        action={CONSENT_FORM_ACTION}
        className="oauth-actions"
      >
        {fields.map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <p className="oauth-warning">{copy.phishingWarning(label)}</p>
        <button
          type="submit"
          name="decision"
          value="allow"
          className="oauth-primary"
        >
          {copy.allow}
        </button>
        <button
          type="submit"
          name="decision"
          value="deny"
          className="oauth-link"
        >
          {copy.deny}
        </button>
      </form>
      <p className="oauth-fine-print">
        {copy.legalBefore}
        {/* A new tab, so reading the policy does not lose this request. */}
        <a href={PRIVACY_HREF} target="_blank" rel="noopener noreferrer">
          {copy.legalLink}
        </a>
        {copy.legalAfter}
      </p>
    </Shell>
  );
}

export function MessageView({ title, body }: { title: string; body: string }) {
  return (
    <Shell>
      <h1 className="oauth-title">{title}</h1>
      <p className="oauth-body">{body}</p>
    </Shell>
  );
}
