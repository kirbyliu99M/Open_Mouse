/**
 * One shot's record (contract `testerRecordSchema`), pure: from the tape, the
 * phone model, the reference the scan used, the attempts the camera reported,
 * and the measured result (absent when the tester gave up). Flow v2 (Kirby
 * 2026-12-08): no conditions page, so no surface, lighting or card type; the
 * reference is the one chosen in the camera; consent text v3. Unit-tested in
 * tests/unit/tester-client.test.ts.
 */
import {
  TESTER_CONSENT_V3,
  testerRecordSchema,
  type TESTER_REFERENCES,
  type TesterRecord,
} from "../../lib/contracts/tester";
import {
  calibrationMethodOf,
  type ScanSubmission,
} from "../../lib/contracts/measurement";
import type { TesterScanAttempt } from "../camera/testerMode";
import type { TesterTape } from "./tape";

export type TesterReference = (typeof TESTER_REFERENCES)[number];

const MAX_ATTEMPTS = 50;
const MAX_CODES = 50;

export function buildTesterRecord(input: {
  readonly shotId: string;
  readonly tape: TesterTape;
  readonly phoneModel: string;
  /** The reference the scan used (a give-up: the one in use when it ended). */
  readonly reference: TesterReference;
  readonly attempts: readonly TesterScanAttempt[];
  readonly captureMode: "camera" | "upload";
  /** Absent: the tester gave up. */
  readonly measured?: {
    readonly handLengthMm: number;
    readonly palmWidthMm: number;
    readonly measurementModelVersion: string;
    readonly calibrationMethod: string;
  };
  readonly photo?: { readonly widthPx: number; readonly heightPx: number };
}): TesterRecord {
  const gaveUp = input.measured === undefined;
  const failureCodes = input.attempts
    .flatMap((a) => a.failureCodes)
    .filter((c) => /^[A-Z0-9_]{2,40}$/.test(c));
  // 0 only for a give-up before any analysis ended (the contract's rule).
  const attempts = Math.min(MAX_ATTEMPTS, input.attempts.length);
  return testerRecordSchema.parse({
    consent: TESTER_CONSENT_V3,
    shotId: input.shotId,
    tape: input.tape,
    phoneModel: input.phoneModel.trim(),
    reference: input.reference,
    // Asked no more (Kirby 2026-11-12); the contract still wants the field.
    deliberatelyPoor: false,
    captureMode: input.captureMode,
    attempts,
    firstTryOk: !gaveUp && attempts === 1,
    failureCodes: failureCodes.slice(0, MAX_CODES),
    gaveUp,
    ...(input.measured
      ? {
          measured: {
            ...input.measured,
            measurementModelVersion:
              input.measured.measurementModelVersion.slice(0, 40),
            calibrationMethod: input.measured.calibrationMethod.slice(0, 40),
          },
        }
      : {}),
    ...(input.photo && !gaveUp ? { photo: input.photo } : {}),
  });
}

/**
 * The reference a measured scan used, from its calibration: the card
 * (`card-edge`), or the sheet (`paper-edge`) of its size. Null for anything
 * else (a typed length has no reference; the tester camera never offers it).
 */
export function referenceOf(
  calibration: ScanSubmission["calibration"],
): TesterReference | null {
  if (calibrationMethodOf(calibration) === "card-edge") return "card";
  if ("method" in calibration && calibration.method === "paper-edge")
    return calibration.paperSize;
  return null;
}

/** A give-up's capture mode: the last analysed photo's, or the camera when none was. */
export function giveUpCaptureMode(
  attempts: readonly TesterScanAttempt[],
): "camera" | "upload" {
  return attempts.at(-1)?.captureMode ?? "camera";
}

/** Whether the scan measured the hand the tape values are for. */
export function handMatches(
  tapeHand: "left" | "right",
  scannedHand: ScanSubmission["hand"],
): boolean {
  return tapeHand === scannedHand;
}
