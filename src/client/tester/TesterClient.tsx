"use client";

/**
 * The hidden data-tester page, flow v2 (candidate 未拍板, Kirby 2026-12-08:
 * "精簡、能蒐集到資料為主", scan and typing in under five minutes; contract
 * src/lib/contracts/tester.ts; storyboard: Claude design canvas 測試者流程 v2).
 *
 *   code -> consent -> tape (1／3) -> scan (2／3) -> result (3／3)
 *                                       ^------------- 再拍一張 --'
 *
 * - No conditions page (Kirby: "整頁拿掉"): the phone model comes from the
 *   browser (the model where it tells it, else the kind of device:
 *   "iPhone 只記 iPhone"), surface and lighting are not asked, and the
 *   reference is chosen in the camera as on /scan/easy.
 * - Each tape value is typed once (Kirby: "改成量一次").
 * - The scan step is the real easy-scan camera in tester mode
 *   (src/client/camera/testerMode.ts), with no declared reference: it reports
 *   every analysis, hands the measured result over on 繼續, never calls
 *   `/api/scans`, and says which reference was in use when it is closed.
 * - The result step prepares the photo on the phone exactly like an error
 *   photo (crop, card blacked out, canvas re-encode, no EXIF) when the photo
 *   switch is on (on by default; the tape page's switch, kept for later shots),
 *   sends ONE record to `/api/tester/shots`, and offers 再拍一張 straight back
 *   to the camera with the same tape values.
 *
 * The screens reuse the site's own parts so the page looks like the rest of
 * Palmate: the question pages' top bar, title and buttons (answer-pages.css),
 * the typed-size form's hand toggle and number boxes (manual-entry.css), and
 * the camera's hand drawing and icons.
 *
 * The code lives in sessionStorage only; a new code starts everything afresh.
 * Open mode (`open`, server env `TESTER_OPEN=1`, Kirby 2026-11-10): no code
 * step; the browser's anonymous id (localStorage, made on first visit) is
 * sent in its place and shown so the person can ask for deletion.
 * Product analytics are muted while this page is mounted.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { muteTracking } from "../analytics/track";
import EasyScanCamera, {
  type EasyScanCameraProps,
} from "../camera/EasyScanCamera";
import { CheckIcon } from "../camera/icons";
import type {
  TesterScanAttempt,
  TesterScanHooks,
  TesterScanMeasured,
} from "../camera/testerMode";
import { prepareErrorPhoto } from "../error-photo/prepare";
import { calibrationMethodOf } from "../../lib/contracts/measurement";
import {
  participantOf,
  testerAnonIdSchema,
  testerCodeSchema,
  type TesterRecord,
} from "../../lib/contracts/tester";
import { testerCopy as copy } from "../../lib/tester/copy";
import {
  detectPhoneModel,
  genericPhoneModel,
  type PhoneModelSource,
} from "../../lib/tester/phoneModel";
import {
  buildTesterRecord,
  giveUpCaptureMode,
  handMatches,
  referenceOf,
  type TesterReference,
} from "./record";
import {
  anonIdStorage,
  checkTesterCode,
  codeStorage,
  newAnonId,
  sendTesterShot,
  type ShotOutcome,
} from "./send";
import {
  EMPTY_TAPE,
  buildTape,
  draftOf,
  errorsStillShown,
  formatDiffMm,
  looksSwapped,
  tapeAverage,
  type TapeDraft,
  type TapeErrors,
  type TapeField,
  type TesterTape,
} from "./tape";
import "../../app/scan/scan.css";
import "../scan/answer-pages.css";
import "../../components/scan/manual-entry.css";
import "./tester.css";

type Step = "code" | "consent" | "tape" | "scan" | "giveUp" | "result";

/** The counter shown on the three steps of a shot. */
const STEP_COUNT = 3;
const STEP_NUMBER: Partial<Record<Step, number>> = {
  tape: 1,
  scan: 2,
  giveUp: 2,
  result: 3,
};

type SendState =
  | { readonly kind: "idle" }
  | { readonly kind: "preparing" }
  | { readonly kind: "sending" }
  | { readonly kind: "sent" }
  | { readonly kind: "mismatch"; readonly what: "hand" | "reference" }
  | { readonly kind: "failed"; readonly outcome: Exclude<ShotOutcome, "sent"> };

type ShotResult =
  | { readonly kind: "measured"; readonly data: TesterScanMeasured }
  | { readonly kind: "gaveUp"; readonly reference: TesterReference };

function newShotId(): string {
  return crypto.randomUUID();
}

const tapeTouched = (d: TapeDraft) =>
  JSON.stringify(d) !== JSON.stringify(EMPTY_TAPE);

/**
 * Moves focus to the first invalid control inside `root` (after a failed
 * submit): an input, not the hand group that carries `aria-invalid` too.
 */
function focusFirstInvalid(root: HTMLElement | null) {
  window.requestAnimationFrame(() => {
    root
      ?.querySelector<HTMLElement>('input[aria-invalid="true"]')
      ?.focus({ preventScroll: false });
  });
}

export interface TesterClientProps {
  /** Open mode: anyone may take part, no code (server env `TESTER_OPEN=1`). */
  readonly open?: boolean;
  /** Test/demo injection only (`/scan/tester/demo`, dev-only): the real page never passes it. */
  readonly runPhotoPipelineImpl?: EasyScanCameraProps["runPhotoPipelineImpl"];
}

export function TesterClient({
  open = false,
  runPhotoPipelineImpl,
}: TesterClientProps) {
  // Open mode starts on consent even in the server HTML (no code-form flash);
  // the anonymous id fills in once the effect below reads localStorage.
  const [step, setStep] = useState<Step>(open ? "consent" : "code");
  const [code, setCode] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState("");
  const [codeState, setCodeState] = useState<
    "idle" | "checking" | "invalid" | "too-many" | "network"
  >("idle");
  const [agree, setAgree] = useState(false);
  // The photo goes with each shot unless the tester turns it off (the tape
  // page's switch); the choice stays for the later shots.
  const [photoOptIn, setPhotoOptIn] = useState(true);
  const [tapeDraft, setTapeDraft] = useState<TapeDraft>(EMPTY_TAPE);
  const [tapeErrors, setTapeErrors] = useState<TapeErrors>({});
  const [tape, setTape] = useState<TesterTape | null>(null);
  // Filled once on the phone: the model the browser tells, else the kind of device.
  const [phoneModel, setPhoneModel] = useState<string | null>(null);
  const [shotId, setShotId] = useState<string>("");
  const attemptsRef = useRef<TesterScanAttempt[]>([]);
  const [shot, setShot] = useState<ShotResult | null>(null);
  const [send, setSend] = useState<SendState>({ kind: "idle" });
  // Measured shots sent in this visit (the result says "第 n 張").
  const [sentCount, setSentCount] = useState(0);
  // Any record sent (a give-up too): leaving loses nothing after that.
  const [anySent, setAnySent] = useState(false);
  // The tester wanted the photo sent but the phone could not prepare it.
  const [photoDropped, setPhotoDropped] = useState(false);
  // What was sent last, for "try again" with the same shotId.
  const lastSendRef = useRef<{ record: TesterRecord; photo?: Blob } | null>(
    null,
  );
  // 完成 leaves on purpose: no "you will lose your values" prompt then.
  const leavingRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);

  // Testers' scans stay out of the product funnel (Kirby can reverse this).
  useEffect(() => muteTracking(), []);

  // The phone model: what the browser tells (Chromium on Android), else the
  // kind of device from the user agent. Nothing is asked.
  useEffect(() => {
    let alive = true;
    const fallback = genericPhoneModel(
      navigator.userAgent,
      navigator.maxTouchPoints,
    );
    setPhoneModel(fallback);
    // `userAgentData` is not in TypeScript's DOM types.
    void detectPhoneModel(navigator as PhoneModelSource).then((model) => {
      if (alive && model) setPhoneModel(model);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Leaving the page (back key out of the page, reload, close, typed URL)
  // with tape values typed and nothing sent yet asks first. Inside the page,
  // each step has its own back button.
  useEffect(() => {
    if (!tapeTouched(tapeDraft) || anySent) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (leavingRef.current) return;
      event.preventDefault();
      event.returnValue = copy.leaveWarning;
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [tapeDraft, anySent]);

  // A code kept from earlier in this tab skips the code step. Open mode has
  // no code step: the browser's anonymous id (made once, kept) stands in.
  useEffect(() => {
    if (open) {
      const known = testerAnonIdSchema.safeParse(anonIdStorage.read());
      const id = known.success ? known.data : newAnonId();
      if (!known.success) anonIdStorage.write(id);
      setCode(id);
      setStep("consent");
      return;
    }
    const kept = testerCodeSchema.safeParse(codeStorage.read());
    if (kept.success) {
      setCode(kept.data);
      setStep("consent");
    }
  }, [open]);

  // Each screen starts at the top, with focus on its heading.
  useEffect(() => {
    if (step === "scan") return;
    window.scrollTo(0, 0);
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  // A refused code: focus back on the box (the button was disabled while checking).
  useEffect(() => {
    if (
      codeState === "invalid" ||
      codeState === "too-many" ||
      codeState === "network"
    )
      codeInputRef.current?.focus();
  }, [codeState]);

  const participant = code ? participantOf(code) : null;

  /** Everything typed for one person goes when the code changes. */
  const resetPerson = () => {
    setAgree(false);
    setPhotoOptIn(true);
    setTapeDraft(EMPTY_TAPE);
    setTapeErrors({});
    setTape(null);
    setShot(null);
    setSend({ kind: "idle" });
    setSentCount(0);
    setAnySent(false);
    attemptsRef.current = [];
    lastSendRef.current = null;
  };

  const submitCode = async () => {
    const parsed = testerCodeSchema.safeParse(codeInput);
    if (!parsed.success) {
      setCodeState("invalid");
      return;
    }
    setCodeState("checking");
    const outcome = await checkTesterCode(parsed.data);
    if (!outcome.ok) {
      setCodeState(outcome.reason);
      return;
    }
    if (parsed.data !== code) resetPerson();
    codeStorage.write(parsed.data);
    setCode(parsed.data);
    setCodeState("idle");
    setStep("consent");
  };

  const forgetCode = () => {
    codeStorage.clear();
    setCode(null);
    setCodeInput("");
    resetPerson();
    setStep("code");
  };

  /** A new shot: a fresh id and attempt log, straight into the camera. */
  const startShot = () => {
    attemptsRef.current = [];
    setShot(null);
    setSend({ kind: "idle" });
    setPhotoDropped(false);
    lastSendRef.current = null;
    setShotId(newShotId());
    setStep("scan");
  };

  const submitTape = (form: HTMLFormElement | null) => {
    const built = buildTape(tapeDraft);
    if (!built.ok) {
      setTapeErrors(built.errors);
      focusFirstInvalid(form);
      return;
    }
    setTapeErrors({});
    setTape(built.tape);
    startShot();
  };

  const deliver = useCallback(
    async (record: TesterRecord, photo?: Blob) => {
      if (!code) return;
      lastSendRef.current = { record, ...(photo ? { photo } : {}) };
      setSend({ kind: "sending" });
      const outcome = await sendTesterShot({
        code,
        record,
        ...(photo ? { photo } : {}),
      });
      if (outcome === "sent") {
        if (!record.gaveUp) setSentCount((n) => n + 1);
        setAnySent(true);
        setSend({ kind: "sent" });
      } else setSend({ kind: "failed", outcome });
    },
    [code],
  );

  const sendShot = useCallback(
    async (result: ShotResult, withPhoto: boolean) => {
      if (!tape) return;
      // Set on mount; computed here too, so a send never waits on it.
      const model =
        phoneModel ??
        genericPhoneModel(navigator.userAgent, navigator.maxTouchPoints);
      const attempts = attemptsRef.current;
      if (result.kind === "gaveUp") {
        await deliver(
          buildTesterRecord({
            shotId,
            tape,
            phoneModel: model,
            reference: result.reference,
            attempts,
            captureMode: giveUpCaptureMode(attempts),
          }),
        );
        return;
      }
      const m = result.data;
      // The record names the reference the scan used; a scan with none (it
      // cannot happen in the tester camera) is not sent.
      const reference = referenceOf(m.submission.calibration);
      if (!reference) {
        setSend({ kind: "mismatch", what: "reference" });
        return;
      }
      // The tape values are for one hand: a scan of the other is not sent.
      if (!handMatches(tape.hand, m.submission.hand)) {
        setSend({ kind: "mismatch", what: "hand" });
        return;
      }
      let prepared: Awaited<ReturnType<typeof prepareErrorPhoto>> = null;
      if (withPhoto && m.photo) {
        setSend({ kind: "preparing" });
        prepared = await prepareErrorPhoto(m.photo);
      }
      setPhotoDropped(withPhoto && !prepared);
      const record = buildTesterRecord({
        shotId,
        tape,
        phoneModel: model,
        reference,
        attempts,
        captureMode: m.captureMode,
        measured: {
          handLengthMm: m.measurements.handLengthMm,
          palmWidthMm: m.measurements.palmWidthMm,
          measurementModelVersion: m.submission.measurementModelVersion,
          calibrationMethod: calibrationMethodOf(m.submission.calibration),
        },
        ...(prepared
          ? {
              photo: {
                widthPx: prepared.widthPx,
                heightPx: prepared.heightPx,
              },
            }
          : {}),
      });
      await deliver(record, prepared?.jpeg);
    },
    [tape, phoneModel, shotId, deliver],
  );

  // The reference in use when the camera was closed (a give-up records it).
  const exitReferenceRef = useRef<TesterReference>("a4");

  const hooks = useMemo<TesterScanHooks>(
    () => ({
      exitLabel: copy.scan.giveUp,
      // Always: the camera's "stays on the phone" line is not the whole story here.
      privacyNotice: photoOptIn
        ? copy.scan.photoNotice
        : copy.scan.noPhotoNotice,
      onAttempt: (attempt) => {
        attemptsRef.current = [...attemptsRef.current, attempt];
      },
      onMeasured: (data) => {
        const result: ShotResult = { kind: "measured", data };
        setShot(result);
        setStep("result");
        void sendShot(result, photoOptIn);
      },
      onExit: (reference) => {
        exitReferenceRef.current = reference;
        setStep("giveUp");
      },
    }),
    [sendShot, photoOptIn],
  );

  const confirmGiveUp = () => {
    const result: ShotResult = {
      kind: "gaveUp",
      reference: exitReferenceRef.current,
    };
    setShot(result);
    setStep("result");
    void sendShot(result, false);
  };

  const retry = () => {
    const last = lastSendRef.current;
    if (last) void deliver(last.record, last.photo);
  };

  const sendWithoutPhoto = () => {
    const last = lastSendRef.current;
    if (!last) return;
    const { photo: _omit, ...record } = last.record;
    void _omit;
    void deliver(record);
  };

  const editTape = () => {
    if (tape) setTapeDraft(draftOf(tape));
    setTapeErrors({});
    setStep("tape");
  };

  // 返回 from the tape page: to the result it was opened from (what was
  // typed there is dropped, the sent tape stays), else to the consent.
  const backFromTape = () => {
    if (tape && shot) {
      setTapeDraft(draftOf(tape));
      setTapeErrors({});
      setStep("result");
      return;
    }
    setStep("consent");
  };

  const finish = () => {
    leavingRef.current = true;
    window.location.assign("/");
  };

  if (step === "scan" && tape) {
    return (
      <div className="testerScan">
        <EasyScanCamera
          key={shotId}
          tester={hooks}
          {...(runPhotoPipelineImpl ? { runPhotoPipelineImpl } : {})}
        />
      </div>
    );
  }

  const number = STEP_NUMBER[step];

  return (
    <main className="testerShell" data-testid={`tester-step-${step}`}>
      <section className="answerPage testerPage">
        {number !== undefined && (
          <StepBar
            number={number}
            onBack={
              step === "tape"
                ? backFromTape
                : step === "giveUp"
                  ? () => setStep("scan")
                  : null
            }
          />
        )}

        {step === "code" && (
          <CodeStep
            headingRef={headingRef}
            inputRef={codeInputRef}
            value={codeInput}
            state={codeState}
            onChange={(value) => {
              setCodeInput(value);
              if (codeState !== "checking") setCodeState("idle");
            }}
            onSubmit={() => void submitCode()}
          />
        )}

        {step === "consent" && (
          <ConsentStep
            headingRef={headingRef}
            participantLine={
              participant
                ? open
                  ? copy.code.anonParticipant(participant)
                  : copy.code.participant(participant)
                : null
            }
            agree={agree}
            onAgree={setAgree}
            onNext={() => (tape ? startShot() : setStep("tape"))}
            onReenterCode={open ? null : forgetCode}
          />
        )}

        {step === "tape" && (
          <TapeStep
            headingRef={headingRef}
            draft={tapeDraft}
            errors={tapeErrors}
            photo={photoOptIn}
            onPhotoChange={setPhotoOptIn}
            onChange={(next) => {
              setTapeDraft(next);
              // A shown error goes as soon as its field is fixed (no new ones
              // appear before the next submit).
              setTapeErrors((shown) => errorsStillShown(shown, next));
            }}
            onSubmit={submitTape}
          />
        )}

        {step === "giveUp" && (
          <>
            <h1 ref={headingRef} tabIndex={-1} className="answerTitle">
              {copy.giveUp.title}
            </h1>
            <p className="answerSubtitle">{copy.giveUp.body}</p>
            <div className="testerSpacer" />
            <div className="answerActions">
              <button
                type="button"
                className="answerPrimary"
                data-testid="tester-give-up-confirm"
                onClick={confirmGiveUp}
              >
                {copy.giveUp.confirm}
              </button>
              <button
                type="button"
                className="answerSkip"
                onClick={() => setStep("scan")}
              >
                {copy.giveUp.back}
              </button>
            </div>
          </>
        )}

        {step === "result" && shot && tape && (
          <ResultStep
            headingRef={headingRef}
            shot={shot}
            tape={tape}
            send={send}
            sentCount={sentCount}
            photoDropped={photoDropped}
            onRetry={retry}
            onSendWithoutPhoto={sendWithoutPhoto}
            onAnother={startShot}
            photo={photoOptIn}
            onPhotoChange={setPhotoOptIn}
            onEditTape={editTape}
            onDone={finish}
            onReenterCode={open ? null : forgetCode}
          />
        )}
      </section>
    </main>
  );
}

type HeadingRef = React.RefObject<HTMLHeadingElement | null>;

/** The question pages' top bar: 返回 (where there is somewhere to go back to) and "n／3". */
function StepBar(props: {
  readonly number: number;
  readonly onBack: (() => void) | null;
}) {
  return (
    <div className="answerTop">
      {props.onBack ? (
        <button type="button" className="answerBack" onClick={props.onBack}>
          <svg
            viewBox="0 0 24 24"
            width="20"
            height="20"
            aria-hidden="true"
            focusable="false"
          >
            <path
              d="m15 18-6-6 6-6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {copy.back}
        </button>
      ) : (
        <span aria-hidden="true" />
      )}
      <p className="answerStep">
        <span aria-hidden="true">{copy.step(props.number, STEP_COUNT)}</span>
        <span className="answerSr">
          {copy.stepLabel(props.number, STEP_COUNT)}
        </span>
      </p>
      <span aria-hidden="true" />
    </div>
  );
}

/** The Palmate mark and the page's name, above the first screens. */
function Eyebrow({ text }: { readonly text: string }) {
  return (
    <p className="testerEyebrow">
      {/* eslint-disable-next-line @next/next/no-img-element -- our own fixed SVG mark, no next/image config needed */}
      <img
        src="/images/brand/palmate-mark.svg"
        alt=""
        width={28}
        height={28}
        decoding="async"
      />
      <span>{text}</span>
    </p>
  );
}

function CodeStep(props: {
  readonly headingRef: HeadingRef;
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly value: string;
  readonly state: "idle" | "checking" | "invalid" | "too-many" | "network";
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
}) {
  const c = copy.code;
  const message =
    props.state === "invalid"
      ? c.invalid
      : props.state === "too-many"
        ? c.tooMany
        : props.state === "network"
          ? c.network
          : "";
  return (
    <form
      className="testerForm"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        props.onSubmit();
      }}
    >
      <Eyebrow text={copy.heading} />
      <h1 ref={props.headingRef} tabIndex={-1} className="answerTitle">
        {copy.heading}
      </h1>
      <p className="answerSubtitle">{c.intro}</p>
      <div className="manualEntry-field testerCodeField">
        <label className="manualEntry-label" htmlFor="tester-code">
          {c.label}
        </label>
        <div
          className="manualEntry-input"
          data-invalid={props.state === "invalid" ? "true" : undefined}
        >
          <input
            id="tester-code"
            ref={props.inputRef}
            name="tester-code"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            enterKeyHint="go"
            placeholder={c.placeholder}
            value={props.value}
            aria-invalid={props.state === "invalid" || undefined}
            aria-describedby="tester-code-status"
            onChange={(e) => props.onChange(e.target.value)}
          />
        </div>
        <p
          id="tester-code-status"
          className="manualEntry-error"
          role="alert"
          aria-live="assertive"
        >
          {message}
        </p>
      </div>
      <div className="testerSpacer" />
      <div className="answerActions">
        <button
          type="submit"
          className="answerPrimary"
          disabled={props.state === "checking" || props.value.trim() === ""}
        >
          {props.state === "checking" ? c.checking : c.submit}
        </button>
      </div>
    </form>
  );
}

function ConsentStep(props: {
  readonly headingRef: HeadingRef;
  readonly participantLine: string | null;
  readonly agree: boolean;
  readonly onAgree: (agree: boolean) => void;
  readonly onNext: () => void;
  /** Null in open mode: there is no code to type again. */
  readonly onReenterCode: (() => void) | null;
}) {
  const c = copy.consent;
  return (
    <>
      <Eyebrow text={c.eyebrow} />
      <h1 ref={props.headingRef} tabIndex={-1} className="answerTitle">
        {c.title}
      </h1>
      <p className="answerSubtitle">{c.lead}</p>
      <ul className="testerPoints" role="list">
        {c.points.map((point) => (
          <li key={point}>
            <CheckIcon width={20} height={20} className="testerPointIcon" />
            <span>{point}</span>
          </li>
        ))}
      </ul>
      {props.participantLine && (
        <p className="testerParticipant" data-testid="tester-participant">
          {props.participantLine}
        </p>
      )}
      <details className="testerDetails">
        <summary>{c.more}</summary>
        <ul>
          {c.details.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </details>
      <div className="testerSpacer" />
      <div className="answerActions">
        <label className="testerAgree">
          <input
            type="checkbox"
            checked={props.agree}
            onChange={(e) => props.onAgree(e.target.checked)}
          />
          <span>{c.agree}</span>
        </label>
        <button
          type="button"
          className="answerPrimary"
          disabled={!props.agree}
          onClick={props.onNext}
        >
          {c.next}
        </button>
        {props.onReenterCode && (
          <button
            type="button"
            className="answerSkip"
            onClick={props.onReenterCode}
          >
            {c.reenterCode}
          </button>
        )}
      </div>
    </>
  );
}

/**
 * The camera's typed-length drawing (EasyScanCamera.tsx, `easyHandDrawing`):
 * the same hand, with the length guide or, for the palm width, a guide across
 * the knuckle bases.
 */
const HAND_PATH =
  "M76 261 C71 233 54 216 44 195 L23 151 Q17 135 27 131 Q36 128 44 144 L61 171 L52 89 Q50 75 60 73 Q70 72 73 87 L81 147 L78 46 Q78 31 89 31 Q100 32 100 47 L103 139 L108 28 Q110 15 121 17 Q131 19 130 33 L127 139 L141 53 Q144 40 155 43 Q165 46 161 59 L148 155 Q171 136 184 141 Q199 148 186 161 L166 184 Q151 202 149 232 L150 261 Z";
const GUIDE_PATH: Record<"handLength" | "palmWidth", string> = {
  handLength:
    "M75 247 Q110 240 150 247 M202 22 V247 M194 22 H210 M194 247 H210",
  palmWidth: "M58 168 L150 160 M58 158 V178 M150 150 V170",
};

function HandFigure({ guide }: { readonly guide: "handLength" | "palmWidth" }) {
  return (
    <svg
      className="testerFigure"
      viewBox="0 0 240 290"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={HAND_PATH}
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        className="testerFigureGuide"
        d={GUIDE_PATH[guide]}
        fill="none"
        strokeWidth="6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function errorText(error: TapeErrors[TapeField]): string {
  switch (error) {
    case "required":
      return copy.tape.required;
    case "invalid":
      return copy.tape.invalid;
    case "handRequired":
      return copy.tape.handRequired;
    default:
      return "";
  }
}

function MeasureCard(props: {
  readonly field: "handLength" | "palmWidth";
  readonly label: string;
  readonly help: string;
  readonly placeholder: string;
  readonly value: string;
  readonly error: TapeErrors[TapeField];
  readonly enterKeyHint: "next" | "done";
  readonly onChange: (value: string) => void;
}) {
  const id = `tester-${props.field}`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  return (
    <div className="testerMeasure">
      <HandFigure guide={props.field} />
      <div className="manualEntry-field testerMeasureField">
        <label className="manualEntry-label" htmlFor={id}>
          {props.label}
        </label>
        <p className="manualEntry-help" id={helpId}>
          {props.help}
        </p>
        <div
          className="manualEntry-input"
          data-invalid={props.error ? "true" : undefined}
        >
          <input
            id={id}
            data-field={props.field}
            type="text"
            inputMode="decimal"
            enterKeyHint={props.enterKeyHint}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={props.placeholder}
            value={props.value}
            aria-required
            aria-invalid={props.error ? true : undefined}
            aria-describedby={props.error ? `${helpId} ${errorId}` : helpId}
            onChange={(e) => props.onChange(e.target.value)}
          />
          <span className="manualEntry-unit" aria-hidden="true">
            {copy.tape.mm}
          </span>
        </div>
        <div aria-live="polite">
          {props.error && (
            <p className="manualEntry-error" id={errorId}>
              {errorText(props.error)}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function TapeStep(props: {
  readonly headingRef: HeadingRef;
  readonly draft: TapeDraft;
  readonly errors: TapeErrors;
  readonly photo: boolean;
  readonly onPhotoChange: (photo: boolean) => void;
  readonly onChange: (draft: TapeDraft) => void;
  readonly onSubmit: (form: HTMLFormElement | null) => void;
}) {
  const { draft, errors, onChange } = props;
  const t = copy.tape;
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form
      ref={formRef}
      className="testerForm"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        props.onSubmit(formRef.current);
      }}
    >
      <h1 ref={props.headingRef} tabIndex={-1} className="answerTitle">
        {t.title}
      </h1>
      <p className="answerSubtitle">{t.intro}</p>
      <fieldset
        className="manualEntry-hand testerHand"
        role="radiogroup"
        aria-required="true"
        aria-invalid={errors.hand ? true : undefined}
        aria-describedby={errors.hand ? "tester-hand-error" : undefined}
      >
        <legend className="answerSr">{t.hand}</legend>
        <div className="manualEntry-toggle">
          {(["left", "right"] as const).map((hand) => (
            <label key={hand} className="manualEntry-toggleOption">
              <input
                type="radio"
                name="tester-hand"
                value={hand}
                checked={draft.hand === hand}
                aria-invalid={errors.hand && hand === "left" ? true : undefined}
                onChange={() => onChange({ ...draft, hand })}
              />
              <span>{hand === "left" ? t.left : t.right}</span>
            </label>
          ))}
        </div>
        <div aria-live="polite">
          {errors.hand && (
            <p className="manualEntry-error" id="tester-hand-error">
              {errorText(errors.hand)}
            </p>
          )}
        </div>
      </fieldset>
      <MeasureCard
        field="handLength"
        label={t.handLength}
        help={t.handLengthHelp}
        placeholder={t.handLengthPlaceholder}
        value={draft.handLength}
        error={errors.handLength}
        enterKeyHint="next"
        onChange={(handLength) => onChange({ ...draft, handLength })}
      />
      <MeasureCard
        field="palmWidth"
        label={t.palmWidth}
        help={t.palmWidthHelp}
        placeholder={t.palmWidthPlaceholder}
        value={draft.palmWidth}
        error={errors.palmWidth}
        enterKeyHint="done"
        onChange={(palmWidth) => onChange({ ...draft, palmWidth })}
      />
      <div aria-live="polite">
        {looksSwapped(draft) && (
          <p className="manualEntry-warn testerSwapped">{t.swapped}</p>
        )}
      </div>
      <p className="testerNote">{t.note}</p>
      <label className="testerPhoto">
        <span className="testerPhotoText">
          <span className="testerPhotoName">{t.photo}</span>
          <span className="testerPhotoState" id="tester-photo-state">
            {props.photo ? t.photoOn : t.photoOff}
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="testerSwitch"
          checked={props.photo}
          aria-describedby="tester-photo-state"
          onChange={(e) => props.onPhotoChange(e.target.checked)}
        />
      </label>
      <div className="testerSpacer" />
      <div className="answerActions">
        <button type="submit" className="answerPrimary">
          {t.next}
        </button>
      </div>
    </form>
  );
}

function ResultStep(props: {
  readonly headingRef: HeadingRef;
  readonly shot: ShotResult;
  readonly tape: TesterTape;
  readonly send: SendState;
  readonly sentCount: number;
  readonly photoDropped: boolean;
  readonly onRetry: () => void;
  readonly onSendWithoutPhoto: () => void;
  readonly onAnother: () => void;
  /** The photo switch for the next shot (the same choice as the tape page's). */
  readonly photo: boolean;
  readonly onPhotoChange: (photo: boolean) => void;
  readonly onEditTape: () => void;
  readonly onDone: () => void;
  /** Null in open mode: there is no code to type again. */
  readonly onReenterCode: (() => void) | null;
}) {
  const r = copy.result;
  const { shot, tape, send } = props;
  const working =
    send.kind === "idle" ||
    send.kind === "preparing" ||
    send.kind === "sending";
  const failed = send.kind === "failed" || send.kind === "mismatch";
  const sent = send.kind === "sent";
  const rows =
    shot.kind === "measured" && send.kind !== "mismatch"
      ? ([
          [
            r.handLength,
            shot.data.measurements.handLengthMm,
            tapeAverage(tape.handLength),
          ],
          [
            r.palmWidth,
            shot.data.measurements.palmWidthMm,
            tapeAverage(tape.palmWidth),
          ],
        ] as const)
      : null;
  const title =
    shot.kind === "gaveUp"
      ? sent
        ? r.gaveUpTitle
        : working
          ? r.workingTitle
          : r.failedTitle
      : sent
        ? r.sentTitle
        : working
          ? r.workingTitle
          : r.failedTitle;
  const problem =
    send.kind === "mismatch"
      ? send.what === "hand"
        ? r.handMismatch
        : r.noReference
      : send.kind === "failed"
        ? send.outcome === "too-many"
          ? r.failedTooMany
          : send.outcome === "invalid"
            ? r.failedInvalid
            : send.outcome === "code"
              ? props.onReenterCode
                ? r.failedCode
                : r.failedClosed
              : send.outcome === "unavailable"
                ? r.failedUnavailable
                : r.failed
        : null;
  // The one fix a failure offers, inside its banner (the page keeps one primary button).
  const fix =
    send.kind === "failed"
      ? send.outcome === "code" && props.onReenterCode
        ? { label: r.reenterCode, run: props.onReenterCode }
        : send.outcome === "network" || send.outcome === "too-many"
          ? { label: r.retry, run: props.onRetry }
          : send.outcome === "unavailable"
            ? { label: r.sendWithoutPhoto, run: props.onSendWithoutPhoto }
            : null
      : null;
  const canShootAgain =
    sent ||
    send.kind === "mismatch" ||
    (send.kind === "failed" && send.outcome === "invalid");
  return (
    <>
      <div
        className="testerBadge"
        data-state={sent ? "sent" : failed ? "failed" : "working"}
        aria-hidden="true"
      >
        {sent ? (
          <CheckIcon width={30} height={30} />
        ) : failed ? (
          <span className="testerBadgeMark">!</span>
        ) : (
          <span className="testerSpinner" />
        )}
      </div>
      <h1
        ref={props.headingRef}
        tabIndex={-1}
        className="answerTitle testerCentered"
      >
        {title}
      </h1>
      <p
        className="answerSubtitle testerCentered"
        role="status"
        aria-live="polite"
        data-testid="tester-send-status"
      >
        {working
          ? send.kind === "preparing"
            ? r.preparing
            : r.sending
          : sent
            ? shot.kind === "gaveUp"
              ? r.gaveUpLead
              : r.count(props.sentCount)
            : ""}
      </p>
      {rows && (
        <>
          <table className="testerTable" data-testid="tester-result-table">
            <thead>
              <tr>
                <th scope="col">{r.item}</th>
                <th scope="col">{r.app}</th>
                <th scope="col">{r.tape}</th>
                <th scope="col">{r.diff}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, app, tapeMm]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>{app.toFixed(1)}</td>
                  <td>{tapeMm.toFixed(1)}</td>
                  <td className="testerDiff" data-testid="tester-diff">
                    {formatDiffMm(app, tapeMm)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="testerNote">{r.unitNote}</p>
        </>
      )}
      {sent && props.photoDropped && <p className="testerNote">{r.noPhoto}</p>}
      <div className="testerSpacer" />
      <div className="answerActions">
        {problem && (
          <div className="answerError" role="alert">
            <p>{problem}</p>
            {fix && (
              <button
                type="button"
                className="answerErrorRetake"
                onClick={fix.run}
              >
                {fix.label}
              </button>
            )}
          </div>
        )}
        {canShootAgain && (
          <label className="testerPhoto testerPhotoNext">
            <span className="testerPhotoText">
              <span className="testerPhotoName">{r.nextPhoto}</span>
              <span className="testerPhotoState" id="tester-next-photo-state">
                {props.photo ? copy.tape.photoOn : copy.tape.photoOff}
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="testerSwitch"
              checked={props.photo}
              aria-describedby="tester-next-photo-state"
              onChange={(e) => props.onPhotoChange(e.target.checked)}
            />
          </label>
        )}
        {canShootAgain && (
          <button
            type="button"
            className="answerPrimary"
            data-testid="tester-next"
            onClick={props.onAnother}
          >
            {sent ? r.another : r.retake}
          </button>
        )}
        {(sent || failed) && (
          <button
            type="button"
            className="answerSkip"
            data-testid="tester-edit-tape"
            onClick={props.onEditTape}
          >
            {r.editTape}
          </button>
        )}
        {sent && (
          <button
            type="button"
            className="answerSkip"
            data-testid="tester-done"
            onClick={props.onDone}
          >
            {r.done}
          </button>
        )}
      </div>
    </>
  );
}
