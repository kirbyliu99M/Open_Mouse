"use client";

/**
 * The easy-scan camera (docs/design/easy-scan-shell-2026-09-25/README.md,
 * screens 14-16): "Scan my hand" on the main page lands here directly — no
 * setup page, no separate review page. The camera opens immediately; hand
 * is inferred (a small, tappable chip, default right); paper size is a
 * toggle on the viewfinder remembered in `localStorage`; a first-run tip
 * bottom sheet replaces the old primer, shown once; capture runs the same
 * paper-edge pipeline `/scan/paper-edge-preview` uses and slides a bottom
 * sheet up over the frozen photo with the result — measured (dimension
 * lines + "Continue", which opens the two optional question pages, grip
 * and palm thickness, and the scan is sent from the last one) or a gate
 * failure (its one fix
 * + "Try again", which goes back to the live camera for a new photo).
 *
 * Reuses the same pure live-loop building blocks as CameraCapture.tsx
 * (constants/cues/quad/quad-source/light/steadiness/autoCapture) — this
 * file is its own component rather than a CameraCapture mode because the
 * chrome around the loop (no primer, no review page, the hand chip, the
 * bottom sheets) differs enough that sharing one state machine would make
 * both harder to read. `calibrationMode` is always "paper-edge" here. The
 * printed-sheet flow keeps its own screen at `/scan`, but it shares this
 * file's pure logic, so scan v2 changed it too: the ring waits for 3
 * consecutive failed samples before it empties (`advanceAutoCapture`), blur is
 * its own cue, "out-of-focus", and "hold-still" is shake only (`pickCue`). See
 * the note in docs/design/camera-capture-2026-09-25/README.md.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/client/i18n/LocaleProvider";
import { useBlankTap } from "@/components/dialog/useBlankTap";
import { cameraCuesCopy } from "../../lib/copy/camera-cues";
import { easyScanCopy } from "../../lib/copy/easy-scan";
import { scanCommonCopy } from "../../lib/copy/scan-common";
import { issueText } from "../photo/issueText";
import { HAND_BUTTON_FIX_INSTRUCTION } from "../photo/issue-detail";
import type {
  PaperSize,
  ScanSubmission,
} from "../../lib/contracts/measurement";
import { LANDMARK } from "../../lib/contracts/measurement";
import { computeDownscaleSize } from "../photo/decode";
import { rgbaToGrayscale, computeLaplacianVariance } from "../photo/sharpness";
import {
  DETECTOR_LOAD_FAILED_MESSAGE,
  getHandLandmarker,
  HandLandmarkerLoadError,
  isHandLandmarkerReady,
  readLiveHand,
} from "../photo/landmarks";
import {
  liveNominalFocalPx,
  liveReadingsAtShutter,
  pushLivePlacement,
  readLivePlacement,
  shutterKindOf,
  type ExperimentTag,
  type LivePlacementReading,
  type ShutterKind,
} from "./livePlacement";
import {
  INITIAL_PLACEMENT_HYSTERESIS_STATE,
  advancePlacementHysteresis,
  placementCueInput,
  isPlacementCueCode,
  placementHintsOn,
  type PlacementHysteresisState,
} from "./placementHysteresis";
import {
  runPhotoPipeline,
  type PhotoOverlay,
  type PipelineIssue,
  type RunPhotoPipelineInput,
  type PipelineResult,
} from "../photo/pipeline";
import type { HandMeasurements } from "../../lib/contracts/measurement";
import {
  CAMERA_CONSTANTS,
  PAPER_SIZE_LABELS,
  captureSource,
} from "./constants";
import {
  cueFromCode,
  easyCueText,
  easyHintText,
  handSheetWidthFraction,
  pickCue,
  type Cue,
  type CueCode,
  type CueInput,
} from "./cues";
import { requestCameraStream } from "./requestStream";
import {
  isCameraPermissionDenial,
  reportCaught,
} from "@/lib/observability/report";
import {
  computeCoverRect,
  computeQuadSizeStatusWithHysteresis,
  computeQuadWidthFraction,
  mapMediaPointToContainer,
  type Point,
  type Quad,
  type QuadSizeStatus,
} from "./quad";
import { computeMeanLuma, computeClippedFraction } from "./light";
import { computeMaxCornerMovement, isSteady } from "./steadiness";
import {
  INITIAL_AUTO_CAPTURE_STATE,
  advanceAutoCapture,
  resetAutoCapture,
  autoCaptureRingFraction,
  type AutoCaptureState,
} from "./autoCapture";
import {
  nextBestFrame,
  pickSharpestScore,
  type BestFrameState,
} from "./bestFrame";
import {
  EMPTY_HAND_READINGS,
  INITIAL_NO_SHEET_CAPTURE_STATE,
  advanceNoSheetCapture,
  liveHandSignal,
  livePalmHint,
  liveHandHint,
  recordHandReading,
  sheetFoundByCue,
  shouldSampleHand,
  type HandReadings,
  type NoSheetCaptureState,
} from "./noSheetCapture";
import {
  advanceCaptureFailures,
  captureFailureHintText,
  hintUnderViewfinder,
  shouldShowCaptureFailureHint,
  type CaptureFailureEvent,
} from "./captureFailure";
import {
  INITIAL_CUE_DEBOUNCE_STATE,
  advanceCueDebounce,
  type CueDebounceState,
} from "./cueDebounce";
import {
  INITIAL_CORNER_STATES,
  advanceCorners,
  type CornerStates,
} from "./cornerSmoother";
import {
  NO_FOCUS_SUPPORT,
  applyContinuousFocus,
  focusOnceThenContinuous,
  readFocusSupport,
  tapToVideoPoint,
  type FocusApplyResult,
  type FocusSupport,
  type FocusTrackLike,
} from "./focus";
import {
  computeFrozenPhotoLayout,
  computeGuideRect,
  computeMeasuredTransform,
  computeOverlayToStill,
  computeResultFocusRect,
  overlayUnitsPerPx,
  paperAspect,
  rectCorners,
  type Size,
} from "./photoLayout";
import { problemAreaFor } from "./problemArea";
import { handoffFromSearch, searchWithoutHandoff } from "./entryHandoff";
import { FrozenPhoto, type DimensionSpec } from "./FrozenPhoto";
import {
  createCornerStore,
  LiveEasyCorners,
  type CornerStore,
} from "./EasyCorners";
import {
  advanceOutline,
  INITIAL_OUTLINE_HYSTERESIS_STATE,
  type OutlineHysteresisState,
} from "./outlineHysteresis";
import { PaperAdjust, type PaperAdjustConfirm } from "./PaperAdjust";
import type { ReusedFocal } from "../geometry/parallax";
import {
  adjustConfirmAction,
  adjustEntryFor,
  adjustOpensDirectly,
  adjustWarningFor,
  confirmCornerCheck,
  paperCurledNoteFor,
  reusableFocal,
  reusedFocalFor,
  pipelinePaperInput,
  type AdjustEntry,
  type PlacedFrame,
} from "./paperAdjustState";
import { paperAdjustCopy } from "../../lib/copy/paper-adjust";
import { ScanDebugPanel } from "./ScanDebugPanel";
import { usePrefersReducedMotion } from "./useReducedMotion";
import { leaveMs } from "../../lib/motion";
import { closeAsIfRemoved, fadeMs } from "./scanMotion";
import { useLeaving } from "./useLeaving";
import { useAnswerPageSwap } from "./useAnswerPageSwap";
import { LeaveShield } from "./LeaveShield";
import {
  debugPlacement,
  mean,
  percentile,
  pushWindow,
  samplesPerSecond,
  shortUserAgent,
  type ScanDebugSnapshot,
} from "./debugStats";
import {
  assumedSampleFocalPx,
  frameDrawArgs,
  frameFocalReferenceWidthPx,
  frameNominalReferenceLongEdgePx,
  visibleRegionInStream,
  type PixelRect,
} from "./visibleView";
import {
  alignAndSettle,
  framePreviewConstraints,
  isPortraitViewport,
  previewConstraintsFor,
  type PreviewAlignment,
  type PreviewTrackLike,
} from "./previewConstraints";
import {
  buildAttemptRecord,
  readAttempts,
  recordAttempt,
  recordSoftHintBannerOutcome,
  softHintBannerHistoryOf,
  softHintHistoryOf,
  softHintInputOf,
  type AttemptCapture,
  type AttemptCaptureSource,
  type AttemptOutcome,
  type AttemptRecord,
} from "./attemptLog";
import {
  isSoftHintBannerCode,
  pickSoftHintBanner,
  softHintBannerText,
  type SoftHintBannerCode,
} from "./softHintBanner";
import { SoftHintBanner } from "./SoftHintBannerView";
import { uploadDebugPhoto } from "./debugPhotoUpload";
import type { SoftHintCode } from "../photo/softHint";
import {
  createPaperEdgeQuadSource,
  NO_QUAD_DETECTION,
  type SheetQuadDetection,
  type SheetQuadSource,
} from "./quad-source";
import { evaluateLivePaperGate } from "./paperGate";
import { carrySheet, type CarriedSheet } from "./sheetCarry";
import { smoothRingFraction, type RingTarget } from "./smoothRing";
import {
  cornersToSize,
  hiResSize,
  precheckOrder,
  scaleDetection,
  sheetPasses,
  shouldConfirmHiRes,
} from "./hiResSheet";
import { getAnalysisRunner } from "../photo/analysisWorkerClient";
import type { Quad4 } from "../paper/manualQuad";
import {
  INITIAL_HAND_CHIP_STATE,
  applyDetectedHandedness,
  canToggleHandChip,
  handChipAccessibleName,
  handChipLabel,
  toggleHandChip,
  type HandChipState,
} from "./handInference";
import {
  getBrowserStorage,
  referenceChoices,
  referenceSelect,
  referenceSwitch,
  readStoredPaperSize,
  readStoredReference,
  writeStoredReference,
  type ScanReference,
  readFirstRunTipSeen,
  markFirstRunTipSeen,
} from "./easyScanPreferences";
import {
  cardCheckUnanswered,
  cardPathActive,
  referenceChangeAllowed,
} from "./cardRoute";
import { ReferenceMenu } from "./ReferenceMenu";
import type { TesterScanHooks } from "./testerMode";
import { GripPage, ThicknessPage } from "../scan/AnswerPages";
import {
  INITIAL_ANSWERS,
  answersReducer,
  buildManualAnswersSubmission,
  buildSubmission,
} from "../scan/answers";
import {
  ManualEntryHandle,
  ManualEntrySheet,
  type ManualEntryValues,
} from "../../components/scan/ManualEntrySheet";
import { manualEntryCopy } from "../../lib/copy/manualEntry";
import { EMPTY_DRAFT, type ManualEntryDraft } from "../../lib/scan/manualEntry";
import { useScanSubmit } from "../scan/useScanSubmit";
import { scanAnswersCopy } from "../../lib/copy/scan-answers";
import { HandIcon, CheckIcon, HelpCircleIcon } from "./icons";
import { track } from "../analytics/track";
import { clampAttempt } from "../analytics/props";
import {
  buildScanQuality,
  buildScanRejected,
  liveWaitBucket,
} from "../analytics/scanQuality";
import { detectDeviceFit, type DeviceFit } from "./deviceFit";
import { DeviceEntry } from "./DeviceEntry";
import {
  parseUserLength,
  USER_LENGTH_RANGE_MM,
  userLengthRangeMessage,
} from "../photo/user-length";
import { failureOffersLengthEdit, noPaperEntryLabel } from "./noPaperEntry";
import { freshLiveLoopSampling, sampleElapsedMs } from "./liveLoop";
import { DetectorProgress } from "./DetectorProgress";
import { measuredSheetNumbers } from "../photo/unverified-note";
import { shownScanMeasurements } from "../../lib/fit/fit-scale";
import { measuringShown } from "./measuringIndicator";
import { CARD_REFERENCE_ENABLED } from "../../lib/flags";
import { errorPhotoOfferable } from "../../lib/error-photo/offerable";
// Types only (erased): the error-photo code itself is a guarded import().
import type {
  ErrorPhotoAction as ErrorPhotoActionType,
  ErrorPhotoContext,
} from "../error-photo/ErrorPhotoAction";
import { cardReferenceCopy } from "../../lib/copy/card-reference";
import {
  cardHintText,
  cardLayoutRect,
  cardRuleLineShown,
  cardStaticShapes,
  evaluateCardLive,
  toViewHand,
  type CardLiveHand,
} from "../card/cardLive";
import type { runCardPhoto } from "../card/runCardPhoto";
import { useDeviceTilt } from "../card/useDeviceTilt";
import type { OverlayShape } from "../card/hand/guides/types";
import {
  advanceHint,
  INITIAL_HINT,
  type HintState,
} from "../card/hand/guideState";
import { GM2_THRESHOLDS } from "../card/hand/gm2Rules";
import "../../app/scan/scan.css";
import "./camera.css";
import "./easy-scan.css";
import ScanTour from "./tour/ScanTour";
// v3.4 (review items 4, M1): the card's photo analysis and its overlay are
// loaded only with the card flag on (fetched at mount, never on a flag-off
// page), not bundled into /scan/easy's first load; a chunk that fails to
// load never reaches the error page.
import {
  LazyCardGuideOverlay as CardGuideOverlay,
  loadCardGuideOverlay,
} from "../card/LazyCardGuideOverlay";
import {
  guideRectInViewport,
  PICTURE_WAIT_MS,
  tipPresentation,
  tourCueHidden,
  tourReturnFocus,
} from "./tour/tourModel";

/**
 * Error photos (candidate 未拍板; review F1/H3): the lazy entry, fetched as
 * soon as this module is evaluated in a browser, before the camera even
 * starts, and tried a second time if the first fetch fails. The `import()`
 * sits only inside the flag's branch, which the build removes when
 * NEXT_PUBLIC_ERROR_PHOTO_ENABLED is not "1" (next.config.ts defines it), so
 * an off build has no error-photo chunk at all.
 */
let loadedErrorPhotoAction: typeof ErrorPhotoActionType | null = null;
let errorPhotoActionLoad: Promise<typeof ErrorPhotoActionType | null> | null =
  null;
function loadErrorPhotoAction(): Promise<typeof ErrorPhotoActionType | null> {
  if (process.env.NEXT_PUBLIC_ERROR_PHOTO_ENABLED === "1") {
    if (!errorPhotoActionLoad) {
      const once = () =>
        import("../error-photo/ErrorPhotoAction").then(
          (m) => (loadedErrorPhotoAction = m.ErrorPhotoAction),
        );
      errorPhotoActionLoad = once()
        .catch(() => once())
        .catch(() => {
          // Both tries failed: no offer, and the next mount tries again.
          errorPhotoActionLoad = null;
          return null;
        });
    }
    return errorPhotoActionLoad;
  }
  return Promise.resolve(null);
}
if (typeof window !== "undefined") void loadErrorPhotoAction();
/** What the frozen photo needs to be drawn where the live frame was. */
interface PhotoInfo {
  /** The object URL this belongs to. */
  readonly url: string;
  /** The still's own size, EXIF orientation applied. */
  readonly still: Size;
  /** What the live frame's size was, or `null` for an uploaded photo. */
  readonly stream: Size | null;
}

/** The track as the focus code sees it (see focus.ts). */
function asFocusTrack(track: MediaStreamTrack): FocusTrackLike {
  return {
    getCapabilities: () => track.getCapabilities?.() ?? {},
    getSettings: () => track.getSettings?.() ?? {},
    applyConstraints: (constraints) =>
      track.applyConstraints(constraints as MediaTrackConstraints),
  };
}

/** The track as the preview alignment sees it (previewConstraints.ts). */
function asPreviewTrack(track: MediaStreamTrack): PreviewTrackLike {
  return {
    getSettings: () => track.getSettings?.() ?? {},
    applyConstraints: (constraints) =>
      track.applyConstraints(constraints as MediaTrackConstraints),
  };
}

/**
 * What a capture or an upload knew about itself when it was made, kept for the
 * attempt log (attemptLog.ts). An uploaded file's size arrives when the
 * browser has decoded it, which can be after the analysis starts, so that part
 * is a promise the log waits for.
 */
interface CaptureInfo extends AttemptCapture {
  stillSize?: Promise<Size | null>;
  /**
   * What the person saw: the stream's size and the part of it that was on
   * screen. Set for a camera capture (`takePhoto` or a canvas frame), absent for
   * an upload, which has no viewfinder.
   */
  previewView?: { stream: Size; visibleInStream: PixelRect };
}

/** The stream's frame size: the <video>'s own (what `object-fit: cover` cropped), else the track's settings. */
function readStreamSize(
  video: HTMLVideoElement | null,
  stream: MediaStream | null,
): Size | null {
  if (video && video.videoWidth > 0 && video.videoHeight > 0)
    return { width: video.videoWidth, height: video.videoHeight };
  let settings: MediaTrackSettings | undefined;
  try {
    settings = stream?.getVideoTracks()[0]?.getSettings?.();
  } catch {
    settings = undefined;
  }
  return settings?.width && settings.height
    ? { width: settings.width, height: settings.height }
    : null;
}

/** A photo's natural size (EXIF orientation applied), decoding it once so the browser has it ready. `null` if it will not decode. */
async function loadStillSize(url: string): Promise<Size | null> {
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image.naturalWidth > 0 && image.naturalHeight > 0
      ? { width: image.naturalWidth, height: image.naturalHeight }
      : null;
  } catch {
    return null;
  }
}

/** Live numbers for the debug panel (`?debug=1`): written by the loop, read by a timer. */
interface DebugLive {
  /** The part of the stream the live loop sampled (the part on screen), and the sample's size. */
  visibleInStream: PixelRect | null;
  sample: Size | null;
  sampleTimes: number[];
  detectMs: number[];
  laplacian: number | null;
  steady: boolean | null;
  movement: number | null;
  cornersSeen: number | null;
  cueCode: CueCode | null;
  /** V3.3 WP1b: this sample's sheet fill (紙占寬), every sample. */
  fill?: number | null;
  /** V3.3 WP1b: what each live placement reading cost, ms (performance.now). */
  placementMs?: number[];
  /** 1 for a sample that carried the last sheet (sheetCarry.ts), else 0. */
  carried?: number[];
  /** The higher-resolution looks (hiResSheet.ts): what each took, ms, and 1 where it found the sheet. */
  hiResMs?: number[];
  hiResFound?: number[];
  /** The gaps between the ring's drawn frames, ms (smoothRing.ts). */
  ringFrameGapMs?: number[];
  /** While the ring fills: how far each frame moved it, in ms of fill (0 = stood still). */
  ringAdvanceMs?: number[];
  /** What each whole live sample cost on the main thread, ms (the frame it ran in waits for it). */
  sampleWorkMs?: number[];
}
interface DebugCapture {
  method: "takePhoto" | "canvas" | "upload" | null;
  source: AttemptCaptureSource | null;
  stillWidth: number | null;
  stillHeight: number | null;
  stillKb: number | null;
  ringCompleteToFrozenMs: number | null;
}

interface ImageCaptureLike {
  takePhoto(): Promise<Blob>;
  getPhotoCapabilities(): Promise<unknown>;
}
interface ImageCaptureConstructor {
  new (track: MediaStreamTrack): ImageCaptureLike;
}
function getImageCaptureCtor(): ImageCaptureConstructor | null {
  return (
    (window as unknown as { ImageCapture?: ImageCaptureConstructor })
      .ImageCapture ?? null
  );
}

type CamState =
  | { kind: "requesting" }
  | { kind: "live" }
  | { kind: "cameraError"; blocked: boolean }
  | { kind: "streamEnded" }
  /** No usable camera at all (insecure context, no getUserMedia, desktop) — upload only, no error styling. */
  | { kind: "noCamera" };

type ResultState =
  | { kind: "none" }
  | { kind: "processing"; previewUrl: string }
  | {
      kind: "measured";
      previewUrl: string;
      overlay: PhotoOverlay;
      measurements: HandMeasurements;
      submission: ScanSubmission;
      imageWidth: number;
      imageHeight: number;
      /**
       * V3.3 WP3b (candidate): the post-shot banner of this photo and the
       * time of its attempt record (for what happened next). Absent while
       * the hints are off.
       */
      softHint?: {
        readonly code: SoftHintBannerCode | null;
        readonly at: string;
      };
      /**
       * v3.4 card mode (candidate): `pending` while the sheet asks whether
       * the drawn outline frames the card the person placed; the numbers and
       * 繼續 show only once they say yes (no: retake).
       */
      cardCheck?: "pending";
      /** v3.4: the result came from the card pipeline (review R4). */
      reference?: "card";
    }
  | {
      kind: "gateFailure";
      /** v3.4: the result came from the card pipeline (review R4). */
      reference?: "card";
      previewUrl: string;
      overlay: PhotoOverlay | null;
      errors: readonly PipelineIssue[];
      imageWidth: number;
      imageHeight: number;
      /**
       * The frame the person placed for this run, if any (F7): the
       * adjustment opens again with it after the run was turned back.
       */
      placedFrame?: PlacedFrame | null;
    };

/** The screen with no photo and no result: the live camera (or the entry screen). */
const NO_RESULT: ResultState = { kind: "none" };
/** The `reference` card mode's scan events carry (analytics, 2026-12-10). */
const CARD_EVENT_REFERENCE = "card" as const;

function quadBoundingBox(quad: Quad) {
  const xs = [
    quad.topLeft.x,
    quad.topRight.x,
    quad.bottomRight.x,
    quad.bottomLeft.x,
  ];
  const ys = [
    quad.topLeft.y,
    quad.topRight.y,
    quad.bottomRight.y,
    quad.bottomLeft.y,
  ];
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}
function sampleLuma(
  gray: Float64Array,
  width: number,
  height: number,
  quad: Quad | null,
): Float64Array {
  if (!quad) return gray;
  const box = quadBoundingBox(quad);
  const minX = Math.max(0, Math.floor(box.minX));
  const maxX = Math.min(width, Math.ceil(box.maxX));
  const minY = Math.max(0, Math.floor(box.minY));
  const maxY = Math.min(height, Math.ceil(box.maxY));
  if (maxX <= minX || maxY <= minY) return gray;
  const out = new Float64Array((maxX - minX) * (maxY - minY));
  let i = 0;
  for (let y = minY; y < maxY; y++) {
    for (let x = minX; x < maxX; x++) out[i++] = gray[y * width + x];
  }
  return out;
}
function HandToggle({
  state,
  onClick,
  disabled = false,
  inSheet = false,
}: {
  readonly state: HandChipState;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly inSheet?: boolean;
}) {
  const locale = useLocale();
  return (
    <button
      type="button"
      className={`easyHandChip${inSheet ? " easyHandChipInSheet" : ""}`}
      data-tour={inSheet ? undefined : "hand-chip"}
      aria-label={handChipAccessibleName(state, locale)}
      disabled={disabled}
      onClick={onClick}
    >
      <HandIcon width={16} height={16} /> {handChipLabel(state, locale)}
    </button>
  );
}

export interface EasyScanCameraProps {
  /** Test/demo injection point — real pages never pass this. */
  readonly runPhotoPipelineImpl?: (
    input: RunPhotoPipelineInput,
  ) => Promise<PipelineResult>;
  /**
   * Test/demo injection point for the card path (v3.4) — real pages never
   * pass this. Same role as `runPhotoPipelineImpl` for the paper path.
   */
  readonly runCardPhotoImpl?: typeof runCardPhoto;
  /** Seeds the measured bottom sheet directly, skipping the camera and
   * pipeline entirely — for `/scan/easy/measured-demo` (screenshots and
   * e2e; no synthetic photo makes MediaPipe detect a hand, same reason
   * `/scan/measured-demo` exists). */
  readonly demoMeasured?: {
    readonly previewUrl: string;
    readonly overlay: PhotoOverlay;
    readonly measurements: HandMeasurements;
    readonly submission: ScanSubmission;
    readonly imageWidth: number;
    readonly imageHeight: number;
  };
  /**
   * What the server took this device for, from its user agent alone
   * (`detectDeviceFit`, the same function the client uses): only used to give
   * the pre-mount placeholder the colour of the screen that will replace it.
   */
  readonly deviceHint?: DeviceFit;
  /**
   * Whether `?debug=1&photos=1` may send the photo (the server's
   * `VERCEL_ENV === "preview"`). Omitted: never, whatever the URL says.
   */
  readonly debugPhotosAllowed?: boolean;
  /** Forces the first-run tip open regardless of localStorage — for
   * `/scan/easy/tip-demo` (screenshot only). */
  readonly forceTipOpen?: boolean;
  /**
   * Tester mode (candidate, testerMode.ts): only the hidden `/scan/tester`
   * page passes it. Absent (every other page): no change at all.
   */
  readonly tester?: TesterScanHooks;
}

/** Closes every bitmap of the map and empties it. */
function releaseBitmaps(bitmaps: Map<number, ImageBitmap>): void {
  for (const bitmap of bitmaps.values()) bitmap.close();
  bitmaps.clear();
}

/**
 * A kept frame's sharpness at full size: the photo's own measure
 * (sharpness.ts, the same the LOW_SHARPNESS warning reads), drawn on `canvas`.
 * `NaN` where it cannot be read.
 */
/** The shutter ring's circumference (r = 40 in its 96 px viewBox). */
const RING_CIRCUMFERENCE = 2 * Math.PI * 40;
/** How far the drawn ring may run ahead of the last sample, ms (smoothRing.ts). 候選. */
const RING_LEAD_MS = 250;

/** How old the live loop's last sheet may be to start the frame the person adjusts (hiResSheet.ts). 候選. */
const KNOWN_SHEET_MAX_AGE_MS = 3000;

/** Points from a picture of `from`'s size to one of `to`'s. */
function cornersToSizeAll(
  points: readonly { readonly x: number; readonly y: number }[],
  from: { readonly width: number; readonly height: number },
  to: { readonly width: number; readonly height: number },
) {
  return points.map((p) => ({
    x: (p.x * to.width) / from.width,
    y: (p.y * to.height) / from.height,
  }));
}

function fullScore(canvas: HTMLCanvasElement, bitmap: ImageBitmap): number {
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return Number.NaN;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return computeLaplacianVariance(
      rgbaToGrayscale(data, bitmap.width * bitmap.height),
      bitmap.width,
      bitmap.height,
    );
  } catch {
    return Number.NaN;
  }
}

export default function EasyScanCamera({
  runPhotoPipelineImpl = runPhotoPipeline,
  runCardPhotoImpl,
  demoMeasured,
  deviceHint,
  debugPhotosAllowed = false,
  forceTipOpen,
  tester,
}: EasyScanCameraProps) {
  const router = useRouter();
  const [camState, setCamState] = useState<CamState>({ kind: "requesting" });
  const [result, setResult] = useState<ResultState>(
    demoMeasured
      ? {
          kind: "measured",
          previewUrl: demoMeasured.previewUrl,
          overlay: demoMeasured.overlay,
          measurements: demoMeasured.measurements,
          submission: demoMeasured.submission,
          imageWidth: demoMeasured.imageWidth,
          imageHeight: demoMeasured.imageHeight,
        }
      : { kind: "none" },
  );
  const [handChip, setHandChip] = useState<HandChipState>(
    INITIAL_HAND_CHIP_STATE,
  );
  const [paperSize, setPaperSize] = useState<PaperSize>("a4");
  // v3.4 (candidate): the card reference instead of a sheet. Only ever true
  // while `CARD_REFERENCE_ENABLED`.
  const [cardMode, setCardMode] = useState(false);
  const cardModeRef = useRef(false);
  cardModeRef.current = cardMode;
  const deviceTilt = useDeviceTilt(CARD_REFERENCE_ENABLED && cardMode);
  const deviceTiltRef = useRef(deviceTilt);
  deviceTiltRef.current = deviceTilt;
  // The G-M2 v3 overlay and hint of the latest card-mode sample.
  const [cardShapes, setCardShapes] = useState<readonly OverlayShape[]>([]);
  const [cardHint, setCardHint] = useState<string | null>(null);
  const cardHandsRef = useRef<{
    latest: CardLiveHand | null;
    previous: CardLiveHand | null;
    lastReadAtMs: number | null;
  }>({ latest: null, previous: null, lastReadAtMs: null });
  const cardHintRef = useRef<HintState>(INITIAL_HINT);
  const cardShapesAtRef = useRef(0);
  // The shutter's moment (performance.now), for the motion window (recorded only).
  const cardShutterAtRef = useRef<number | null>(null);
  // The card photo's analysis (defined after the paper path's; read when a
  // card-mode photo arrives).
  const runCardPipelineRef = useRef<
    (file: File, previewUrl: string) => Promise<void>
  >(async () => {});
  const [deviceFit, setDeviceFit] = useState<DeviceFit | null>(null);
  // The same, for callbacks that report it without re-creating on change.
  const deviceFitRef = useRef<DeviceFit | null>(null);
  const locale = useLocale();
  // The live loop and the capture callbacks outlive a render: they read the
  // locale through a ref, so they need not be rebuilt when it changes.
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const common = scanCommonCopy(locale);
  const easy = easyScanCopy(locale);
  // Error photos (candidate 未拍板, src/lib/contracts/error-photo.ts): the
  // photo on screen, held in memory only (as `fileRef`, for the render), and
  // only with the flag on (review F1).
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  // The shutter has a photo that `runPipeline` has not taken on yet (F10,
  // Kirby's second phone test 2026-10-21/22: "拍照掃描不需要 loading 畫面"):
  // the small 測量中… line is already on the frozen photo, from the frame the
  // photo exists; the analysis keeps it there (`processing`) until the answer
  // replaces it. No full-screen loader and no minimum time (`measuringShown`).
  const [shutterMeasuring, setShutterMeasuring] = useState(false);
  // Review m2: whether the photo being analysed came from the live screen
  // that shows the reference chip (a shot, or an upload picked there).
  const photoFromReferenceScreenRef = useRef(true);
  // Review R1: where the upload was tapped, recorded at the tap (Android's
  // picker hides the page, which ends the stream before the file returns):
  // true only on the live dock's upload button.
  const uploadFromReferenceScreenRef = useRef(false);
  // Whether the live dock (with its upload button) is on screen now (F3).
  const liveDockShownRef = useRef(false);
  // A shot is being taken (capturingRef, for the render): the reference
  // menu is disabled then too, not only while 測量中… (review n1).
  const [capturingUi, setCapturingUi] = useState(false);
  // Read by the reference switch (review item 13): no change while 測量中….
  const shutterMeasuringRef = useRef(false);
  shutterMeasuringRef.current = shutterMeasuring;
  const [pageUrl, setPageUrl] = useState("");
  const [userLengthMm, setUserLengthMm] = useState<number | null>(null);
  const [lengthStep, setLengthStep] = useState(false);
  const [lengthValue, setLengthValue] = useState("");
  const [lengthError, setLengthError] = useState("");
  const lengthHeadingRef = useRef<HTMLHeadingElement>(null);
  // Whichever "no paper" entry is on screen, so focus can return to it.
  const noPaperEntryRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  // Set when the user leaves no-paper mode from a button that is about to
  // disappear: focus then goes to the entry instead of falling to <body>.
  const focusEntryAfterSwitchRef = useRef(false);
  // Read by screen readers when the mode changes. A new `n` replaces the
  // message node so a repeat of the same text is announced again.
  const [modeAnnouncement, setModeAnnouncement] = useState({ n: 0, text: "" });
  // The two optional questions after the measured sheet (grip, palm
  // thickness): which page is open and what was answered. The scan is sent
  // from the last page, once both answers are in place (answers.ts).
  const [answers, dispatchAnswers] = useReducer(
    answersReducer,
    INITIAL_ANSWERS,
  );
  const {
    state: submitState,
    submit: submitScanNow,
    busy: submitBusy,
    clearError: clearSubmitError,
    sampleNotice,
  } = useScanSubmit(demoMeasured ? undefined : "easy");
  // Typing the hand length and width instead of scanning (manual entry,
  // candidate, 2026-10-12). The draft outlives the form, so a sheet closed by
  // accident, or 返回 from the grip page, finds what was typed. `manualValues`
  // is the confirmed pair while the grip and thickness pages are open over it
  // (it is null on the form itself and in every scan flow).
  // A ref, not state: the form tells it after every keystroke, and nothing
  // here draws it (the sheet and the panel read it once, when they mount).
  const manualDraftRef = useRef<ManualEntryDraft>(EMPTY_DRAFT);
  const keepManualDraft = useCallback((draft: ManualEntryDraft) => {
    manualDraftRef.current = draft;
  }, []);
  const [manualValues, setManualValues] = useState<ManualEntryValues | null>(
    null,
  );
  const [manualSheetOpen, setManualSheetOpen] = useState(false);
  const manualHandleRef = useRef<HTMLButtonElement>(null);
  const manualMode = manualValues !== null;
  // The form or the question pages are over the camera: its loop (and the
  // auto-shutter) waits, so a photo is never taken behind them.
  const manualActive = manualSheetOpen || manualMode;
  // Read by the capture and the pipeline, which outlive a render: once the
  // form (or the pages after it) is open, no photo is taken and no late result
  // is taken in.
  const manualActiveRef = useRef(false);
  manualActiveRef.current = manualActive;
  const [tipOpen, setTipOpen] = useState(Boolean(forceTipOpen));
  // v3.4 tour (candidate): with paper, the first-run tip is the spotlight
  // tour (tour/ScanTour.tsx); "auto" asks 第一次掃描嗎？ first, "?" does not.
  // The typed-length mode keeps the old sheet below.
  const [tipTrigger, setTipTrigger] = useState<"auto" | "help">("auto");
  // Review T2: what the scan tour shows now (null without it).
  const [tourView, setTourView] = useState<{
    stepId: string | null;
    holeBottom: number | null;
  } | null>(null);
  const [cue, setCue] = useState<Cue | null>(null);
  // The dots' states live in a small store that only the dots read
  // (EasyCorners.tsx, 2026-10-28): a sample re-renders four dots, not the
  // camera screen.
  const cornerStoreRef = useRef<CornerStore | null>(null);
  if (cornerStoreRef.current === null)
    cornerStoreRef.current = createCornerStore(INITIAL_CORNER_STATES);
  const cornerStore = cornerStoreRef.current;
  const [ringFraction, setRingFraction] = useState(0);
  // Kirby 2026-10-27 (candidate): the ring is drawn every animation frame
  // from the last sample's fill (smoothRing.ts), not at the samples.
  const ringTargetRef = useRef<RingTarget>({
    fraction: 0,
    atMs: 0,
    advancing: false,
  });
  const ringShownRef = useRef<{
    shown: number;
    shownTarget: number;
    atMs: number | undefined;
  }>({ shown: 0, shownTarget: 0, atMs: undefined });
  const ringCircleRef = useRef<SVGCircleElement | null>(null);
  // `atMs` is when the fill was true: the sample's own time, not when its
  // detection finished (that varies, and the ring stepped with it).
  // The camera's state holds the fill only for the hint line, which reads
  // whether it is above zero: it is set only when that changes, so the
  // ring's samples do not re-render the camera (2026-10-28).
  const aimRing = useCallback(
    (
      fraction: number,
      advancing: boolean,
      atMs: number = performance.now(),
    ) => {
      ringTargetRef.current = { fraction, atMs, advancing };
      setRingFraction((before) =>
        before > 0 === fraction > 0 ? before : fraction,
      );
    },
    [],
  );
  // `nowMs` is the frame's own time (the requestAnimationFrame timestamp, the
  // clock the samples' `atMs` is on), so every frame steps the ring by one
  // frame's worth however late in the frame it is drawn (2026-10-28).
  const paintRing = useCallback(
    (circle: SVGCircleElement, nowMs: number = performance.now()) => {
      const target = ringTargetRef.current;
      const last = ringShownRef.current;
      const shown = smoothRingFraction({
        target,
        shown: last.shown,
        shownTarget: last.shownTarget,
        nowMs,
        durationMs: CAMERA_CONSTANTS.autoCapture.durationMs,
        leadMs: RING_LEAD_MS,
        reducedMotion: reducedMotionRef.current,
        shownAtMs: last.atMs,
        aheadRate: CAMERA_CONSTANTS.autoCapture.ringAheadRate,
      });
      // With ?debug=1: how far each frame moved the ring while it filled, in
      // ms of fill (0 = a frame it stood still: a hitch, whatever the cause).
      if (
        debugOnRef.current &&
        target.advancing &&
        last.atMs !== undefined &&
        target.fraction >= last.shownTarget &&
        shown < 1
      )
        debugLiveRef.current.ringAdvanceMs = pushWindow(
          debugLiveRef.current.ringAdvanceMs ?? [],
          (shown - last.shown) * CAMERA_CONSTANTS.autoCapture.durationMs,
          120,
        );
      ringShownRef.current = {
        shown,
        shownTarget: target.fraction,
        atMs: nowMs,
      };
      const offset = String(RING_CIRCUMFERENCE * (1 - shown));
      if (circle.getAttribute("stroke-dashoffset") !== offset)
        circle.setAttribute("stroke-dashoffset", offset);
    },
    [],
  );
  const drawRingCircle = useCallback(
    (circle: SVGCircleElement | null) => {
      ringCircleRef.current = circle;
      if (circle) paintRing(circle);
    },
    [paintRing],
  );
  useEffect(() => {
    let lastAt: number | null = null;
    let frame = requestAnimationFrame(function draw(at) {
      frame = requestAnimationFrame(draw);
      // With ?debug=1: the gaps between drawn frames (a busy main thread
      // shows here as the ring standing still).
      if (debugOnRef.current && lastAt !== null)
        debugLiveRef.current.ringFrameGapMs = pushWindow(
          debugLiveRef.current.ringFrameGapMs ?? [],
          at - lastAt,
          120,
        );
      lastAt = at;
      if (ringCircleRef.current) paintRing(ringCircleRef.current, at);
    });
    return () => cancelAnimationFrame(frame);
  }, [paintRing]);
  const [flashKey, setFlashKey] = useState(0);
  const [announced, setAnnounced] = useState("");
  // Consecutive failed frame captures (captureFailure.ts): the number lives in
  // the ref for the capture callback, and in state for the cue line.
  const captureFailuresRef = useRef(0);
  const [captureFailures, setCaptureFailures] = useState(0);
  // The stage is the whole screen and never changes shape (scan v2): its
  // size is measured only to place the guide and the frozen photo.
  const [stageSize, setStageSize] = useState<Size | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const [focusSupport, setFocusSupport] =
    useState<FocusSupport>(NO_FOCUS_SUPPORT);
  const [reticle, setReticle] = useState<{
    x: number;
    y: number;
    n: number;
  } | null>(null);
  // What the frozen photo needs to sit where the live frame was. The demo
  // route hands over a finished photo, so it starts with one.
  const [photoInfo, setPhotoInfo] = useState<PhotoInfo | null>(
    demoMeasured
      ? {
          url: demoMeasured.previewUrl,
          still: {
            width: demoMeasured.imageWidth,
            height: demoMeasured.imageHeight,
          },
          stream: null,
        }
      : null,
  );
  // How tall the bottom sheet is once open, so the photo can clear it.
  const [sheetHeight, setSheetHeight] = useState<number | null>(null);
  // Where the top bar's controls end (they grow with the text size), so the
  // photo is kept clear of them too.
  const [barBottom, setBarBottom] = useState<number | null>(null);
  const topBarRef = useRef<HTMLDivElement | null>(null);
  const [debugOn, setDebugOn] = useState(false);
  const [debugSnapshot, setDebugSnapshot] = useState<ScanDebugSnapshot | null>(
    null,
  );
  const reducedMotion = usePrefersReducedMotion();

  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  /**
   * The sharpest frames of the ring's last second (bestFrame.ts, 2026-10-26
   * and 27): their live numbers, and the full-resolution pictures of them as
   * ImageBitmaps, by `atMs`. The bitmaps are made asynchronously
   * (createImageBitmap): drawing the full frame onto a canvas in the loop
   * dropped the S25 from ~7 to 2.9 samples a second and made the ring jerky
   * (Kirby's test, 2026-10-26).
   */
  const bestFramesRef = useRef<readonly BestFrameState[]>([]);
  const bestBitmapsRef = useRef(new Map<number, ImageBitmap>());
  /** Goes up whenever the kept frames are forgotten, so a late bitmap is closed. */
  const bestGenerationRef = useRef(0);
  /** The last photo taken here, for the debug photos (`?debug=1`, previews only). */
  const debugPhotoRef = useRef<File | null>(null);
  /** The last ring shot's scores, for the debug photo record. */
  const bestScoresRef = useRef<{
    readonly live: readonly number[];
    readonly full: readonly number[];
    readonly chosen: number | null;
    /** The shutter's paper check (hiResSheet.ts): each frame tried, in order, and whether it passed; its time. */
    readonly precheck?: {
      readonly tried: readonly { index: number; passed: boolean }[];
      readonly ms: number;
    };
  } | null>(null);
  const rafRef = useRef<number | null>(null);
  const prevSampleQuadRef = useRef<Quad | null>(null);
  // V3.3 WP4 (candidate): the last sample's distance status, for the
  // too-far / too-close hysteresis (quad.ts).
  const sizeStatusRef = useRef<QuadSizeStatus | null>(null);
  const autoCaptureRef = useRef<AutoCaptureState>(INITIAL_AUTO_CAPTURE_STATE);
  // F14 (candidate): the second way the shutter fires by itself, when the
  // paper checks do not pass but a hand is held still (noSheetCapture.ts),
  // and the two readings of the hand it goes by.
  const noSheetCaptureRef = useRef<NoSheetCaptureState>(
    INITIAL_NO_SHEET_CAPTURE_STATE,
  );
  const handReadingsRef = useRef<HandReadings>(EMPTY_HAND_READINGS);
  // V3.3 WP1b (log only): the last live placement readings (livePlacement.ts),
  // the shutter the loop is about to fire, and the debug panel's experiment
  // tag for the next scan. None of them changes anything on screen.
  const livePlacementRef = useRef<readonly LivePlacementReading[]>([]);
  // V3.3 WP3a (candidate): the live hand hints' per-reading hysteresis.
  const placementHysteresisRef = useRef<PlacementHysteresisState>(
    INITIAL_PLACEMENT_HYSTERESIS_STATE,
  );
  const pendingShutterRef = useRef<ShutterKind | null>(null);
  const experimentTagRef = useRef<ExperimentTag | null>(null);
  const [experimentTag, setExperimentTagState] = useState<ExperimentTag | null>(
    null,
  );
  const setExperimentTag = useCallback((tag: ExperimentTag | null) => {
    experimentTagRef.current = tag;
    setExperimentTagState(tag);
  }, []);
  const lastSampleTimeRef = useRef(0);
  const lastDetectionAtRef = useRef(0);
  /** The last live sheet with four corners (sheetCarry.ts, candidate). */
  const carriedSheetRef = useRef<CarriedSheet | null>(null);
  /** The higher-resolution look of the live loop (hiResSheet.ts, candidate). */
  const hiResRef = useRef<{
    inFlight: boolean;
    lastAtMs: number | null;
    generation: number;
  }>({ inFlight: false, lastAtMs: null, generation: 0 });
  const hiResCanvasRef = useRef<HTMLCanvasElement | null>(null);
  /** The live sample's size, for the corners the shutter hands on. */
  const liveSampleSizeRef = useRef<{ width: number; height: number } | null>(
    null,
  );
  /**
   * A sheet with four corners found on the photo the shutter just took, in
   * its pixels (hiResSheet.ts): the start of the frame the person adjusts
   * when the analysis does not find it. Read once by the next analysis.
   */
  const knownSheetRef = useRef<Quad4 | null>(null);
  const cornerStatesRef = useRef<CornerStates>(INITIAL_CORNER_STATES);
  // V3.2 F16: the outline's hysteresis, in front of the corner smoother.
  const outlineRef = useRef<OutlineHysteresisState>(
    INITIAL_OUTLINE_HYSTERESIS_STATE,
  );
  const cueDebounceRef = useRef<CueDebounceState>(INITIAL_CUE_DEBOUNCE_STATE);
  const lastCueCodeRef = useRef<Cue["code"] | null>(null);
  const capturingRef = useRef(false);
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const focusTrackRef = useRef<FocusTrackLike | null>(null);
  const focusSupportRef = useRef<FocusSupport>(NO_FOCUS_SUPPORT);
  // The pending return to continuous focus after a tap (focus.ts).
  const tapFocusRef = useRef<{ cancel(): void } | null>(null);
  const reticleTimerRef = useRef<number | null>(null);
  const reticleCountRef = useRef(0);
  const debugOnRef = useRef(false);
  /**
   * The soft hints follow the debug panel (`?debug=1`, until WP2), except
   * with `&hints=0`: the panel without the hints, for the panel's own tests
   * (a hand hint now holds the ring, and their camera has no real hand).
   */
  const hintsDebugRef = useRef(false);
  /**
   * Debug photos (Kirby 2026-10-27, candidate): only with `?debug=1&photos=1`
   * does a photo leave the device (debugPhotoUpload.ts; kept on previews
   * only). `?debug=1` alone still sends nothing anywhere.
   */
  const photosDebugRef = useRef(false);
  const debugLiveRef = useRef<DebugLive>({
    visibleInStream: null,
    sample: null,
    sampleTimes: [],
    detectMs: [],
    laplacian: null,
    steady: null,
    movement: null,
    cornersSeen: null,
    cueCode: null,
  });
  const debugCaptureRef = useRef<DebugCapture>({
    method: null,
    source: null,
    stillWidth: null,
    stillHeight: null,
    stillKb: null,
    ringCompleteToFrozenMs: null,
  });
  const debugTrackRef = useRef<{
    width: number | null;
    height: number | null;
    frameRate: number | null;
  } | null>(null);
  // The <video>'s own size, last seen (the element is gone once a photo is taken).
  const debugVideoSizeRef = useRef<Size | null>(null);
  const debugFocusRef = useRef<{
    continuous: FocusApplyResult | null;
    lastTap: FocusApplyResult | null;
  }>({ continuous: null, lastTap: null });
  // What the preview was asked for and what the camera gave against the
  // photo's shape (previewConstraints.ts), and the attempts kept on this device.
  const previewAlignmentRef = useRef<PreviewAlignment | null>(null);
  // False from the moment a stream starts until its preview has been asked for
  // the photo's shape (previewConstraints.ts): the auto-shutter waits, so a
  // photo is never taken while the camera is being reconfigured.
  const previewSettledRef = useRef(true);
  const alignTokenRef = useRef(0);
  // The wait for the preview ran out before the camera answered.
  const settleTimedOutRef = useRef<boolean | null>(null);
  const attemptsRef = useRef<readonly AttemptRecord[]>([]);
  // This page's analysis count, for analytics only (1-based once incremented).
  const attemptCountRef = useRef(0);
  const captureInfoRef = useRef<CaptureInfo | null>(null);
  // When the live loop first found the sheet's four corners (performance.now()),
  // for the `liveWait` shadow bucket and the attempt log's `liveWaitMs`; `null`
  // until it does, and again whenever the loop starts over (resetLoopState).
  const firstSheetSeenAtRef = useRef<number | null>(null);
  const runIdRef = useRef(0);
  const mountedRef = useRef(false);
  const requestIdRef = useRef(0);
  const camKindRef = useRef<CamState["kind"]>(camState.kind);
  camKindRef.current = camState.kind;
  const resultRef = useRef(result);
  resultRef.current = result;
  // Tester mode (testerMode.ts): each analysis that ended is reported once.
  // A measured result is keyed by its overlay, which survives the card
  // outline's yes (`{ ...prev, cardCheck: undefined }`); a new analysis
  // always brings a new one. Nothing runs without `tester`.
  const testerRef = useRef(tester);
  testerRef.current = tester;
  const testerSeenRef = useRef<object | null>(null);
  useEffect(() => {
    const hooks = testerRef.current;
    if (!hooks) return;
    if (result.kind === "gateFailure") {
      if (testerSeenRef.current === result) return;
      testerSeenRef.current = result;
      hooks.onAttempt({
        measured: false,
        captureMode:
          captureInfoRef.current?.method === "upload" ? "upload" : "camera",
        failureCodes: result.errors.map((e) => e.code),
      });
    } else if (result.kind === "measured") {
      if (testerSeenRef.current === result.overlay) return;
      testerSeenRef.current = result.overlay;
      hooks.onAttempt({
        measured: true,
        captureMode:
          captureInfoRef.current?.method === "upload" ? "upload" : "camera",
        failureCodes: [],
      });
    }
  }, [result]);
  const fileRef = useRef<File | null>(null);
  // F10 item 2 (R6 F1, candidate): the focal length the automatic run of the
  // photo on screen used (EXIF or a reliable homography estimate), kept for a
  // frame the person places on that same photo (`reusableFocal`).
  const autoFocalRef = useRef<{
    readonly file: File;
    readonly focal: ReusedFocal;
  } | null>(null);
  // V3.2 F13 (candidate): the detector found the sheet of the photo on screen
  // curled (`PAPER_CURLED`) and the person went on with a frame placed by
  // hand. Kept for that photo (a new automatic run forgets it) and written to
  // this browser only after the scan was stored (`paperCurledNoteFor`).
  const curledBeforeRef = useRef(false);
  const quadSourceRef = useRef<SheetQuadSource>(createPaperEdgeQuadSource());
  const handChipRef = useRef(handChip);
  handChipRef.current = handChip;
  const userLengthRef = useRef(userLengthMm);
  userLengthRef.current = userLengthMm;
  const paperSizeRef = useRef(paperSize);
  paperSizeRef.current = paperSize;

  const sheetDialogRef = useRef<HTMLDialogElement>(null);
  const sheetTitleRef = useRef<HTMLParagraphElement>(null);
  const answerDialogRef = useRef<HTMLDialogElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  // Set when the sheet closes to make room for a question page: its next
  // opening is a return, not an arrival.
  const sheetResumedRef = useRef(false);
  const tipDialogRef = useRef<HTMLDialogElement>(null);
  const helpTriggerRef = useRef<HTMLButtonElement>(null);
  const shutterRef = useRef<HTMLButtonElement>(null);
  const gotItRef = useRef<HTMLButtonElement>(null);
  const tryAgainRef = useRef<HTMLButtonElement>(null);
  // 手動調整邊框 (V3.2 F2, candidate): which adjustment is open over the photo
  // (the sheet closes under it), and the button that opened it (focus goes
  // back there when it is cancelled).
  const [adjustOpen, setAdjustOpen] = useState<AdjustEntry | null>(null);
  // F14/F15: the adjustment opened by itself (after a paper failure, or on a
  // photo measured from the detector's own corners), with no sheet under it:
  // its way out goes back to the camera.
  const [adjustDirect, setAdjustDirect] = useState(false);
  const adjustButtonRef = useRef<HTMLButtonElement>(null);
  const adjustReturnRef = useRef(false);

  // The attempts kept on this device (attemptLog.ts), read once so the debug
  // panel shows the earlier ones too.
  useEffect(() => {
    attemptsRef.current = readAttempts(getBrowserStorage()) ?? [];
  }, []);

  // Load persisted paper size + first-run-tip flag once, client-side only
  // (no hydration mismatch: both start at their SSR-safe defaults above).
  useEffect(() => {
    if (demoMeasured) return;
    const storage = getBrowserStorage();
    // The paper size as on main; the card on top of it (its own key), so a
    // Letter user who chose the card comes back to Letter (review item 6).
    // Tester mode: the reference the tester declared, nothing stored.
    const testerReference = testerRef.current?.reference;
    if (testerReference) {
      setPaperSize(testerReference === "letter" ? "letter" : "a4");
      if (testerReference === "card" && CARD_REFERENCE_ENABLED)
        setCardMode(true);
    } else {
      setPaperSize(readStoredPaperSize(storage));
      if (readStoredReference(storage, CARD_REFERENCE_ENABLED) === "card")
        setCardMode(true);
    }
    if (!forceTipOpen && !readFirstRunTipSeen(storage)) setTipOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Warm the MediaPipe HandLandmarker (its model + WASM fetch) as soon as
  // this page mounts, same as ScanClient does — so that same-origin asset
  // load happens well before a capture, not while the camera is "open"
  // (hard rule 5: no network request may fire while the camera is open,
  // except the single submit).
  // v3.4 (review item 4): with the card flag on, the card's code is fetched
  // here too, on mount, not when the camera is open or the shot is taken.
  // With the flag off it is never fetched.
  useEffect(() => {
    if (!CARD_REFERENCE_ENABLED) return;
    void import("../card/runCardPhoto").catch(() => {
      // Retried by the card photo's own import (a failure there is reported).
    });
    void loadCardGuideOverlay();
  }, []);

  useEffect(() => {
    void getHandLandmarker().catch(() => {
      // Not swallowed: the load state goes to "failed", and DetectorProgress
      // tells the person and offers a retry. A photo taken meanwhile gets the
      // same message from the sheet below.
    });
  }, []);

  // v3.4: the scan tour over the live camera picture (it waits while the
  // camera is asked for, review item 14); the old tip sheet everywhere else:
  // a typed hand length, and also camera refused / no camera / stream ended
  // or a photo on screen, where the tour would have nothing to point at
  // (review item 2).
  // Review B1: the picture must start within PICTURE_WAIT_MS of the camera
  // going live, or the tip sheet shows instead (never a blank screen).
  const [pictureTimedOut, setPictureTimedOut] = useState(false);
  // Review F4: the fallback sheet was touched (a tap or a key in it): a late
  // picture no longer replaces it with the tour.
  const [tipSheetTouched, setTipSheetTouched] = useState(false);
  useEffect(() => {
    if (!tipOpen) {
      setPictureTimedOut(false);
      setTipSheetTouched(false);
      return;
    }
    if (camState.kind !== "live" || videoReady) return;
    const timer = window.setTimeout(
      () => setPictureTimedOut(true),
      PICTURE_WAIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [tipOpen, camState.kind, videoReady]);
  const tipView = tipPresentation({
    camera: camState.kind,
    result: result.kind,
    typedLength: userLengthMm !== null,
    pictureReady: videoReady,
    pictureTimedOut,
    sheetTouched: tipSheetTouched,
  });
  const tourScreen = tipView === "tour";
  const tipSheetScreen = tipView === "sheet";
  useEffect(() => {
    if (tipOpen && deviceFit === "phone" && !lengthStep && tipSheetScreen) {
      const dialog = tipDialogRef.current;
      if (dialog && !dialog.open) dialog.showModal();
      gotItRef.current?.focus();
    } else if (tourScreen) {
      // The camera screen came back under an open tip sheet: the tour takes
      // its place (it mounts while `tipOpen`).
      tipDialogRef.current?.close();
    }
  }, [tipOpen, deviceFit, lengthStep, tourScreen, tipSheetScreen]);

  useEffect(() => {
    if (userLengthMm !== null || !focusEntryAfterSwitchRef.current) return;
    focusEntryAfterSwitchRef.current = false;
    (noPaperEntryRef.current ?? helpTriggerRef.current)?.focus();
  }, [userLengthMm]);

  // The hand-length step replaces the screen: focus moves to its heading on
  // the way in and back to the "no paper" entry on the way out.
  useEffect(() => {
    if (lengthStep) {
      lengthHeadingRef.current?.focus();
      return;
    }
    if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      (noPaperEntryRef.current ?? helpTriggerRef.current)?.focus();
    }
  }, [lengthStep]);

  // False while a question page (grip, thickness) is open over the sheet.
  const onSheet = answers.step === "sheet";
  const answersOpen = (result.kind === "measured" || manualMode) && !onSheet;

  // V3.2 motion pass (candidate / 未拍板): what leaves the screen stays
  // mounted, painted and inert while it goes the way it came (useLeaving).
  // #1: the measured / failure sheet slides down when a retake, a question
  // page or the paper adjustment takes its place, instead of a native close()
  // or an unmount that made it vanish.
  // v3.4 card mode: while the outline question is open, the sheet waits.
  const cardCheckOpen =
    result.kind === "measured" && result.cardCheck === "pending";
  // Review R5: the outline question is a modal like the other sheets. It
  // opens with focus on 有; closed before it unmounts, so the browser's own
  // focus return runs; after 有 the measured sheet takes focus (its title),
  // after 沒有 the camera comes back as on any retake.
  const cardCheckDialogRef = useRef<HTMLDialogElement>(null);
  const cardCheckYesRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!cardCheckOpen) return;
    const dialog = cardCheckDialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    cardCheckYesRef.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, [cardCheckOpen]);
  const sheetNow =
    (result.kind === "measured" || result.kind === "gateFailure") &&
    onSheet &&
    !adjustOpen &&
    !cardCheckOpen
      ? result
      : null;
  const sheetLeave = useLeaving(sheetNow, leaveMs("sheet", reducedMotion));
  const sheetResult = sheetLeave.shown;
  // Error photos (candidate 未拍板): the link on the result sheet and its
  // consent sheet live in a chunk loaded only with the flag on (review F1):
  // the `import()` sits in a branch the build removes when
  // NEXT_PUBLIC_ERROR_PHOTO_ENABLED is not "1" (next.config.ts defines it),
  // so with the flag off none of the error-photo code is in any bundle.
  // Loaded at mount, long before a result, so the link's row is there from
  // the result's first render (review F3).
  const [ErrorPhotoActionView, setErrorPhotoActionView] = useState<
    typeof ErrorPhotoActionType | null
  >(() => loadedErrorPhotoAction);
  useEffect(() => {
    if (ErrorPhotoActionView) return;
    let live = true;
    void loadErrorPhotoAction().then((view) => {
      if (live && view) setErrorPhotoActionView(() => view);
    });
    return () => {
      live = false;
    };
  }, [ErrorPhotoActionView]);
  const readErrorPhotoContext = useCallback((): ErrorPhotoContext => {
    const current = resultRef.current;
    const measured = current.kind === "measured" ? current : null;
    return {
      paperSize: paperSizeRef.current,
      hand: measured ? measured.submission.hand : handChipRef.current.hand,
      ...(measured
        ? {
            measured: {
              handLengthMm: measured.measurements.handLengthMm,
              palmWidthMm: measured.measurements.palmWidthMm,
            },
            measurementModelVersion:
              measured.submission.measurementModelVersion,
          }
        : {}),
      deviceClass:
        deviceFit === "phone" || deviceFit === "desktop"
          ? deviceFit
          : "unknown",
      captureMode:
        captureInfoRef.current?.method === "upload" ? "upload" : "camera",
    };
  }, [deviceFit]);
  // Review H2/H3: drawn from the result the sheet SHOWS, so the row stays (at
  // the same height) while the sheet slides out; before the chunk is here, a
  // placeholder row of the same height stands exactly where an offer can
  // appear (the shared rule, src/lib/error-photo/offerable.ts, review K2), so
  // a late chunk never moves the buttons and no empty row is left elsewhere.
  const errorPhotoRowReserved =
    !tester &&
    sheetResult !== null &&
    errorPhotoOfferable({
      enabled: process.env.NEXT_PUBLIC_ERROR_PHOTO_ENABLED === "1",
      result: sheetResult,
    }) !== null;
  const errorPhotoAction =
    !errorPhotoRowReserved ? null : ErrorPhotoActionView && sheetResult ? (
      <ErrorPhotoActionView
        locale={locale}
        result={sheetResult}
        active={
          sheetNow !== null && !sheetLeave.leaving && sheetResult === result
        }
        file={photoFile}
        readContext={readErrorPhotoContext}
      />
    ) : (
      <span className="errorPhotoLink errorPhotoLinkGone" aria-hidden="true" />
    );
  // V3.3 WP3b (candidate): the post-shot banner over the photo, while the
  // measured sheet is up and until it is closed; it fades in and out.
  const [softHintClosedAt, setSoftHintClosedAt] = useState<string | null>(null);
  const softHintNow =
    sheetResult?.kind === "measured" &&
    !sheetLeave.leaving &&
    sheetResult.softHint?.code &&
    sheetResult.softHint.at !== softHintClosedAt
      ? { code: sheetResult.softHint.code, at: sheetResult.softHint.at }
      : null;
  const softHintLeave = useLeaving(softHintNow, leaveMs("fade", reducedMotion));
  // #4: the question pages' dialog fades in and out (--motion-base), and
  // keeps the page it showed while it fades out.
  const answersLeave = useLeaving(
    answersOpen ? answers.step : null,
    fadeMs("base", reducedMotion),
  );
  // #21: the first-run tip slides down like the other sheets.
  const tipLeave = useLeaving(
    tipOpen && deviceFit === "phone" && !lengthStep && tipSheetScreen
      ? true
      : null,
    leaveMs("sheet", reducedMotion),
  );
  // #22: the paper adjustment fades out (--motion-out) over the sheet coming
  // back, with the props it had (its key included, so it is not remounted).
  // Each opening has a key of its own (fix round, review item 1): opened again
  // during that fade, it is a new screen that opens as any does (showModal,
  // focus on its title, the frame as it opens), not the closed one that was
  // leaving. `adjustOpenings` counts the openings (state derived in render).
  const [adjustOpenings, setAdjustOpenings] = useState({ open: false, n: 0 });
  if ((adjustOpen !== null) !== adjustOpenings.open)
    setAdjustOpenings((prev) => ({
      open: adjustOpen !== null,
      n: adjustOpen !== null ? prev.n + 1 : prev.n,
    }));
  const adjustLeave = useLeaving(
    adjustOpen &&
      (result.kind === "measured" || result.kind === "gateFailure") &&
      result.overlay
      ? {
          key: `${adjustOpen}:${result.previewUrl}:${adjustOpenings.n}`,
          entry: adjustOpen,
          overlay: result.overlay,
          previous:
            result.kind === "gateFailure" ? (result.placedFrame ?? null) : null,
          leave: adjustDirect ? ("retake" as const) : ("cancel" as const),
          paperSize: paperSizeRef.current,
          previewUrl: result.previewUrl,
        }
      : null,
    leaveMs("fade", reducedMotion),
  );
  // #5: the typed-hand-length step fades in and out (--motion-base).
  const lengthLeave = useLeaving(
    lengthStep ? true : null,
    fadeMs("base", reducedMotion),
  );
  // #3: the cue and the bottom dock of the live camera fade and slide out
  // (--motion-fast) when a photo is taken, and back in (--motion-base).
  const liveChromeLeave = useLeaving(
    !lengthStep &&
      (camState.kind === "live" || camState.kind === "requesting") &&
      result.kind === "none"
      ? true
      : null,
    fadeMs("fast", reducedMotion),
  );
  // #19: the 測量中… pill fades in and out (--motion-fast).
  const measuringLeave = useLeaving(
    measuringShown(result.kind, shutterMeasuring) ? true : null,
    fadeMs("fast", reducedMotion),
  );
  // #2: the photo of a retake stays mounted and fades out (--motion-base)
  // while the live picture fades in under it.
  const photoLeave = useLeaving(
    result.kind !== "none" ? result.previewUrl : null,
    fadeMs("base", reducedMotion),
  );
  const lastPhotoRef = useRef<{
    node: ReactNode;
    style: CSSProperties | undefined;
  } | null>(null);
  // The leaving photo (#2) still draws from its object URL: a retake frees the
  // URL once that fade is over, not before.
  const revokeAfterFade = useCallback((url: string) => {
    window.setTimeout(
      () => URL.revokeObjectURL(url),
      fadeMs("base", reducedMotionRef.current),
    );
  }, []);
  // The pieces a tap-absorbing layer covers while they leave (LeaveShield).
  const lengthStepRef = useRef<HTMLElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLParagraphElement>(null);
  const { swap: swapAnswerPage, finish: finishAnswerPageSwap } =
    useAnswerPageSwap(answerDialogRef, reducedMotion);
  // What a page swap checks once its old page has faded (fix round, review
  // item 2): still on the page it was pressed on, and nothing being sent.
  const answersStepRef = useRef(answers.step);
  answersStepRef.current = answers.step;
  const submitBusyRef = useRef(submitBusy);
  submitBusyRef.current = submitBusy;
  const stillOnPage = (step: "grip" | "thickness") => () =>
    answersStepRef.current === step && !submitBusyRef.current;

  // The measured / gate-failure bottom sheet: a native <dialog> for the
  // focus trap + Escape handling, opened the moment the pipeline settles
  // and closed again on retake. Focus goes to the sheet's own heading, not
  // whichever button happens to be first in DOM order (the browser's
  // showModal() default).
  //
  // A layout effect, so the sheet's height is known before the first paint
  // and the photo starts moving clear of it in the same frame the sheet opens.
  //
  // The height is watched from then on: the sheet grows after it opens (the
  // submit status line, a larger system font, the phone turned), and the photo
  // has to move clear of it again each time.
  useLayoutEffect(() => {
    if (result.kind === "measured" || result.kind === "gateFailure") {
      const dialog = sheetDialogRef.current;
      // A question page (grip, thickness) is open over the sheet: the sheet
      // closes, but keeps the heights it measured, so the photo behind does not
      // move when 返回 opens it again.
      // The same while the paper frame is being adjusted (V3.2 F2): its own
      // full-screen modal is over the photo.
      // V3.2 motion pass #1: closed at the same moment as before (so focus and
      // the page's inertness are as they were), but still painted while it
      // slides down (`sheetLeave`, `data-leaving`), and unmounted after it.
      if (!onSheet || adjustOpen) {
        sheetResumedRef.current = true;
        if (adjustOpen) adjustReturnRef.current = true;
        dialog?.close();
        return;
      }
      // Coming back from a question page: focus goes to the button that left.
      // The sheet rises again (V3.2 motion pass #1): it was seen sliding away,
      // so it comes back the way it went.
      const resumed = sheetResumedRef.current;
      sheetResumedRef.current = false;
      const fromAdjust = adjustReturnRef.current;
      adjustReturnRef.current = false;
      if (dialog && !dialog.open) dialog.showModal();
      (fromAdjust
        ? (adjustButtonRef.current ?? sheetTitleRef.current)
        : resumed
          ? continueRef.current
          : sheetTitleRef.current
      )?.focus();
      const measureBar = () => {
        const bottoms = [
          ...(topBarRef.current?.querySelectorAll("button") ?? []),
        ].map((button) => button.getBoundingClientRect().bottom);
        const bottom = bottoms.length ? Math.max(...bottoms) : null;
        setBarBottom((prev) => (prev === bottom ? prev : bottom));
      };
      setSheetHeight(dialog ? dialog.offsetHeight : null);
      measureBar();
      if (!dialog) return;
      // The pinned row of buttons at the sheet's foot: its height tells the
      // sheet's scroll how far a focused control must be kept clear of it
      // (scroll-padding-bottom in easy-scan.css).
      const actionsRow =
        dialog.querySelector<HTMLElement>(".easyStickyActions");
      const measureActions = () => {
        if (actionsRow)
          dialog.style.setProperty(
            "--easy-actions-height",
            `${actionsRow.offsetHeight}px`,
          );
      };
      measureActions();
      const observer = new ResizeObserver(() => {
        setSheetHeight((prev) =>
          prev === dialog.offsetHeight ? prev : dialog.offsetHeight,
        );
        measureBar();
        measureActions();
      });
      observer.observe(dialog);
      if (actionsRow) observer.observe(actionsRow);
      if (topBarRef.current) observer.observe(topBarRef.current);
      return () => observer.disconnect();
    }
    // A retake (or a new photo): the sheet used to be unmounted here. It now
    // stays painted while it slides down (V3.2 motion pass #1), closed with
    // the focus outcome of that unmount.
    closeAsIfRemoved(sheetDialogRef.current);
    setSheetHeight(null);
    setBarBottom(null);
    // v3.4 card mode: `cardCheckOpen` keeps the sheet unmounted while the
    // outline question is open; answering 有 mounts it with the same
    // `result.kind`, so the effect must run again to open it (showModal).
  }, [result.kind, onSheet, adjustOpen, cardCheckOpen]);

  // A question page is a modal of its own, opened the moment it mounts, and
  // opened again if the browser closed it by itself while it should be open
  // (see onClose below). A page change starts at the top, so a short phone
  // does not keep the scroll position of the page before.
  //
  // V3.2 motion pass #4: once no page is wanted the dialog is closed at once
  // (the sheet or the form under it is usable, focus as when it was
  // unmounted) and fades out, still painted, before it is unmounted.
  useLayoutEffect(() => {
    const dialog = answerDialogRef.current;
    if (!dialog) return;
    if (answersLeave.leaving) {
      closeAsIfRemoved(dialog);
      return;
    }
    if (!answersOpen) return;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }, [answersOpen, answers.step, answersLeave.leaving]);

  const dismissTip = useCallback(() => {
    setTipOpen(false);
    tipDialogRef.current?.close();
    // Any tip sheet dismissed is seen, as on main (review G1), the
    // picture-wait fallback included.
    markFirstRunTipSeen(getBrowserStorage());
    // No explicit focus() to the "?" trigger here: the tip auto-opens on
    // mount (nothing "opened" it the way a click opens the nav menu), and
    // Chromium's :focus-visible heuristic treats a script-triggered focus
    // like this as keyboard-like, drawing a ring on a button nothing
    // pointed at — native <dialog> close() already restores focus to
    // whatever had it before showModal(), which is enough here.
  }, []);

  // A tap on the dimmed camera above the tip closes it, as 知道了 does (Kirby
  // 2026-10-26, candidate / 未拍板).
  const tipBlankTap = useBlankTap(dismissTip, {
    panel: "self",
    enabled: !tipLeave.leaving,
  });

  // Review H5: "?" while the first-run tip is already open (its wait for
  // the picture) keeps it the first-run variant.
  const tipOpenRef = useRef(tipOpen);
  tipOpenRef.current = tipOpen;
  const openTip = useCallback(() => {
    if (!tipOpenRef.current) setTipTrigger("help");
    setTipOpen(true);
  }, []);
  // Review F3/G2: a picker closed with no file leaves no stale origin
  // behind. A callback ref, so the listener is attached whenever the input
  // mounts (it is not rendered on the first, placeholder render).
  const fileInputCleanupRef = useRef<(() => void) | null>(null);
  const attachFileInput = useCallback((input: HTMLInputElement | null) => {
    fileInputCleanupRef.current?.();
    fileInputCleanupRef.current = null;
    if (!input) return;
    const onCancel = () => {
      uploadFromReferenceScreenRef.current = false;
    };
    input.addEventListener("cancel", onCancel);
    fileInputCleanupRef.current = () =>
      input.removeEventListener("cancel", onCancel);
  }, []);

  // Review G5: the dock's top on the stage, so the card guide's labels stay
  // above it (the wrist label on short screens).
  const [dockTopPx, setDockTopPx] = useState<number | null>(null);
  useLayoutEffect(() => {
    const dock = dockRef.current;
    const stage = stageRef.current;
    if (!dock || !stage || !cardMode) return;
    // Review H3: without the dock's transform (its rise-in animation moves
    // it 24 px): the stage's height less the dock's own height (the dock is
    // pinned to the bottom).
    const measure = () => {
      const top = stage.clientHeight - dock.offsetHeight;
      setDockTopPx((prev) => (prev === top ? prev : top));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [cardMode, liveChromeLeave.shown, stageSize]);

  // Review R2: the live dock is not usable while the first-run tip / tour is
  // open or waiting for the picture (main's modal tip blocked it from
  // mount). Set after React's own inert (the leave), so both hold; the dock
  // is mounted again when the live chrome comes back. A layout effect, so it
  // is cleared before the focus below goes to the shutter (review F2).
  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (dock) dock.inert = liveChromeLeave.leaving || tipOpen;
  }, [tipOpen, liveChromeLeave.leaving, liveChromeLeave.shown]);

  // The tour marks the tip as seen itself (only when skipped or finished).
  // Focus then goes back to "?" when it opened the tour, else to the shutter
  // (review item 10; `tourReturnFocus`), once the tour has unmounted.
  const tourClosedRef = useRef(false);
  const closeTour = useCallback(() => {
    tourClosedRef.current = true;
    setTipOpen(false);
  }, []);
  useEffect(() => {
    if (tipOpen || !tourClosedRef.current) return;
    tourClosedRef.current = false;
    const to =
      tourReturnFocus(tipTrigger) === "help"
        ? helpTriggerRef.current
        : (shutterRef.current ?? helpTriggerRef.current);
    to?.focus();
  }, [tipOpen, tipTrigger]);

  const clearFocusTimers = useCallback(() => {
    tapFocusRef.current?.cancel();
    tapFocusRef.current = null;
    if (reticleTimerRef.current !== null)
      window.clearTimeout(reticleTimerRef.current);
    reticleTimerRef.current = null;
  }, []);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    clearFocusTimers();
    focusTrackRef.current = null;
    setReticle(null);
  }, [clearFocusTimers]);

  // Reads what the camera says about focus, and puts it in continuous focus
  // where it offers that (Android Chrome). Anything the browser refuses is
  // reported to the debug panel and otherwise ignored.
  const setUpFocus = useCallback((track: MediaStreamTrack) => {
    const focusTrack = asFocusTrack(track);
    let supported: object | undefined;
    try {
      supported = navigator.mediaDevices.getSupportedConstraints?.();
    } catch {
      supported = undefined;
    }
    const support = readFocusSupport(focusTrack, supported);
    let settings: MediaTrackSettings | undefined;
    try {
      settings = track.getSettings?.();
    } catch {
      settings = undefined;
    }
    debugTrackRef.current = {
      width: settings?.width ?? null,
      height: settings?.height ?? null,
      frameRate: settings?.frameRate ?? null,
    };
    focusTrackRef.current = focusTrack;
    focusSupportRef.current = support;
    setFocusSupport(support);
    debugFocusRef.current = { continuous: null, lastTap: null };
    void applyContinuousFocus(focusTrack, support).then((applied) => {
      debugFocusRef.current.continuous = applied;
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      stopStream();
      if (resultRef.current.kind !== "none")
        URL.revokeObjectURL(resultRef.current.previewUrl);
    };
  }, [stopStream]);

  const noteCaptureOutcome = useCallback((event: CaptureFailureEvent) => {
    captureFailuresRef.current = advanceCaptureFailures(
      captureFailuresRef.current,
      event,
    );
    setCaptureFailures(captureFailuresRef.current);
  }, []);

  // Everything the loop carries from sample to sample, and what the screen
  // shows of it (the ring, the cue, the hint under it), back to the start.
  // Used when a loop begins and whenever the camera is asked for again: a
  // camera reopened after a retake must not show the last run's full ring and
  // green "Got it" while it warms up.
  const resetLoopState = useCallback(() => {
    const fresh = freshLiveLoopSampling();
    lastSampleTimeRef.current = fresh.lastSampleAtMs;
    prevSampleQuadRef.current = fresh.prevQuad;
    carriedSheetRef.current = null;
    hiResRef.current = {
      inFlight: false,
      lastAtMs: null,
      generation: hiResRef.current.generation + 1,
    };
    sizeStatusRef.current = null;
    autoCaptureRef.current = fresh.autoCapture;
    noSheetCaptureRef.current = INITIAL_NO_SHEET_CAPTURE_STATE;
    handReadingsRef.current = EMPTY_HAND_READINGS;
    livePlacementRef.current = [];
    placementHysteresisRef.current = INITIAL_PLACEMENT_HYSTERESIS_STATE;
    bestFramesRef.current = [];
    bestGenerationRef.current += 1;
    releaseBitmaps(bestBitmapsRef.current);
    pendingShutterRef.current = null;
    cornerStatesRef.current = INITIAL_CORNER_STATES;
    outlineRef.current = INITIAL_OUTLINE_HYSTERESIS_STATE;
    cueDebounceRef.current = INITIAL_CUE_DEBOUNCE_STATE;
    lastCueCodeRef.current = null;
    firstSheetSeenAtRef.current = null;
    cornerStore.set(INITIAL_CORNER_STATES);
    cardHandsRef.current = { latest: null, previous: null, lastReadAtMs: null };
    cardHintRef.current = INITIAL_HINT;
    aimRing(0, false);
    setCue(null);
    // What a screen reader was last told ("Photo taken", the last cue) is not
    // true of a camera that is starting again.
    setAnnounced("");
    noteCaptureOutcome("reset");
  }, [noteCaptureOutcome, aimRing, cornerStore]);

  const startCamera = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    camKindRef.current = "requesting";
    resetLoopState();
    setCamState({ kind: "requesting" });
    try {
      // What the shutter takes decides what the preview is asked for.
      // As a frame of the video (the default, CAMERA_CONSTANTS.capture.source
      // in constants.ts) the
      // preview is asked for in the camera's own landscape terms, 1920x1080
      // ideal, as it was before #132: the S25 answers that with an upright
      // 1080x1920 and answered the photo-shaped request with a 1088x1088 square.
      // Only when the camera's photo is taken instead (takePhoto, off) is the
      // preview asked for in the photo's shape and re-asked below
      // (previewConstraints.ts): that code is kept, not used.
      const frameCapture = captureSource() === "frame";
      const portrait = isPortraitViewport(
        window.innerWidth,
        window.innerHeight,
      );
      const stream = await requestCameraStream(
        navigator.mediaDevices,
        {
          video: frameCapture
            ? framePreviewConstraints()
            : previewConstraintsFor(
                CAMERA_CONSTANTS.preview.defaultStillAspect,
                portrait,
              ),
          audio: false,
        },
        () =>
          mountedRef.current &&
          requestId === requestIdRef.current &&
          camKindRef.current === "requesting",
      );
      if (!stream) return;
      streamRef.current = stream;
      stream.getVideoTracks().forEach((track) => {
        track.addEventListener("ended", () => {
          stopStream();
          setCamState({ kind: "streamEnded" });
        });
      });
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack && frameCapture) {
        // Nothing is asked of the camera but focus, and nothing makes the
        // shutter wait: the picture analysed is the frame being shown.
        setUpFocus(videoTrack);
        previewAlignmentRef.current = null;
        previewSettledRef.current = true;
        settleTimedOutRef.current = null;
      } else if (videoTrack) {
        setUpFocus(videoTrack);
        previewAlignmentRef.current = null;
        const alignToken = ++alignTokenRef.current;
        previewSettledRef.current = false;
        settleTimedOutRef.current = null;
        // The shutter waits for the alignment, but not for ever: `settled`
        // opens it after the alignment is done or after the limit, whichever
        // is first. The alignment's own result is still used when it arrives.
        const { alignment: alignmentPromise, settled } = alignAndSettle({
          track: asPreviewTrack(videoTrack),
          ImageCaptureCtor: getImageCaptureCtor(),
          portrait,
        });
        void settled.then(({ settleTimedOut }) => {
          // Only the newest stream's alignment may open the shutter.
          if (alignToken !== alignTokenRef.current) return;
          settleTimedOutRef.current = settleTimedOut;
          previewSettledRef.current = true;
        });
        void alignmentPromise
          .then((alignment) => {
            if (!alignment) return;
            // Not for a stream that has been replaced or stopped meanwhile.
            if (streamRef.current !== stream) return;
            previewAlignmentRef.current = alignment;
            const settings = alignment.settings;
            if (settings && debugTrackRef.current)
              debugTrackRef.current = {
                width: settings.width,
                height: settings.height,
                frameRate:
                  settings.frameRate ?? debugTrackRef.current.frameRate,
              };
            // A size request can reset the camera's focus: ask for continuous
            // focus again once the sizes are settled.
            const focusTrack = focusTrackRef.current;
            if (alignment.sizeRequests > 0 && focusTrack)
              return applyContinuousFocus(
                focusTrack,
                focusSupportRef.current,
              ).then((applied) => {
                if (streamRef.current === stream)
                  debugFocusRef.current.continuous = applied;
              });
          })
          .catch(() => undefined);
      } else {
        previewSettledRef.current = true;
      }
      setVideoReady(false);
      resetLoopState();
      lastDetectionAtRef.current = performance.now();
      track("camera_permission_result", { flow: "easy", result: "granted" });
      setCamState({ kind: "live" });
    } catch (err) {
      if (!isCameraPermissionDenial(err))
        reportCaught(err, "easy-scan.camera-open");
      const name = err instanceof DOMException ? err.name : undefined;
      const blocked =
        name === "NotAllowedError" || name === "PermissionDeniedError";
      if (
        mountedRef.current &&
        requestId === requestIdRef.current &&
        camKindRef.current === "requesting"
      ) {
        track("camera_permission_result", {
          flow: "easy",
          result:
            name === "NotAllowedError" || name === "PermissionDeniedError"
              ? "denied"
              : "error",
        });
        setCamState({ kind: "cameraError", blocked });
      }
    }
  }, [stopStream, setUpFocus, resetLoopState]);

  // No setup page: open the camera the moment this device can plausibly
  // use one — go straight to the upload path otherwise (no error styling).
  useEffect(() => {
    if (demoMeasured) return;
    const fit = detectDeviceFit({
      userAgent: navigator.userAgent,
      coarsePointer: window.matchMedia("(pointer: coarse)").matches,
    });
    setDeviceFit(fit);
    deviceFitRef.current = fit;
    // A phone that came from a desktop or in-app entry screen's link
    // (entryHandoff.ts): reported once, then taken out of the address bar so
    // a reload or a shared link does not report it again.
    const handoff = handoffFromSearch(window.location.search);
    track("scan_entry_shown", {
      flow: "easy",
      device: fit,
      ...(handoff ? { handoff } : {}),
    });
    if (handoff) {
      const { pathname, search, hash } = window.location;
      window.history.replaceState(
        window.history.state,
        "",
        pathname + searchWithoutHandoff(search) + hash,
      );
    }
    setPageUrl(window.location.origin + window.location.pathname);
    if (fit !== "phone") {
      setCamState({ kind: "noCamera" });
      return;
    }
    const canUseCamera =
      typeof window !== "undefined" &&
      window.isSecureContext &&
      typeof navigator.mediaDevices?.getUserMedia === "function";
    if (!canUseCamera) {
      track("camera_permission_result", { flow: "easy", result: "noCamera" });
      setCamState({ kind: "noCamera" });
      return;
    }
    void startCamera();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function onVisibilityChange() {
      if (
        document.hidden &&
        (camState.kind === "live" || camState.kind === "requesting")
      ) {
        requestIdRef.current += 1;
        stopStream();
        setCamState({ kind: "streamEnded" });
      }
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [camState.kind, stopStream]);

  // Keeps one record of an analysis on this device (attemptLog.ts): numbers
  // and codes only, no image, never sent anywhere. Always on, not only with
  // ?debug=1: the record is the only trace a failed scan leaves, and what it
  // holds is the same few numbers the debug panel shows.
  const logAttempt = useCallback(
    async (
      info: CaptureInfo | null,
      outcome: AttemptOutcome,
      // V3.3 WP3b: the record's time and the banner it got (hints on only).
      banner?: {
        readonly at: Date;
        readonly result: {
          readonly code: SoftHintBannerCode | null;
          readonly candidate: SoftHintCode | null;
          readonly suppressed: boolean;
        };
      },
    ) => {
      try {
        const size = info?.stillSize ? await info.stillSize : null;
        const capture: AttemptCapture = {
          method: info?.method ?? null,
          captureSource: info?.captureSource ?? null,
          frame: info?.frame,
          settleTimedOut: info?.settleTimedOut ?? null,
          liveWaitMs: info?.liveWaitMs ?? null,
          photoWidth: size?.width ?? info?.photoWidth ?? null,
          photoHeight: size?.height ?? info?.photoHeight ?? null,
          photoKb: info?.photoKb ?? null,
          previewWidth: info?.previewWidth ?? null,
          previewHeight: info?.previewHeight ?? null,
          // V3.3 WP1b (log only): absent for an upload.
          ...(info?.guidance ? { guidance: info.guidance } : {}),
          ...(info?.experimentTag ? { experimentTag: info.experimentTag } : {}),
        };
        const record = buildAttemptRecord({
          at: banner?.at ?? new Date(),
          userAgent: shortUserAgent(navigator.userAgent),
          capture,
          outcome,
          softHintHistory: softHintHistoryOf(attemptsRef.current),
          ...(banner ? { softHintBanner: banner.result } : {}),
        });
        attemptsRef.current = recordAttempt(
          getBrowserStorage(),
          record,
          attemptsRef.current,
        );
        // Kirby 2026-10-27 (candidate): with ?debug=1&photos=1, the photo and
        // this record also go to the preview's private debug store (a 404 on
        // production stops it); the local log above is unchanged.
        if (photosDebugRef.current)
          uploadDebugPhoto(debugPhotoRef.current, {
            record,
            bestFrame: bestScoresRef.current,
          });
      } catch {
        // The log is a convenience: it must never break a scan.
      }
    },
    [],
  );

  // V3.3 WP3b (candidate): what happened after a banner (closed, retaken,
  // continued), written into that photo's attempt record. Local only.
  const noteSoftHintOutcome = useCallback(
    (
      at: string,
      outcome: {
        readonly dismissed?: boolean;
        readonly after?: "retake" | "continue";
      },
    ) => {
      try {
        attemptsRef.current = recordSoftHintBannerOutcome(
          getBrowserStorage(),
          at,
          outcome,
          attemptsRef.current,
        );
      } catch {
        // The log is a convenience: it must never break a scan.
      }
    },
    [],
  );

  const runPipeline = useCallback(
    async (
      file: File,
      previewUrl: string,
      // A paper frame the person placed on this photo (V3.2 F2): the same
      // analysis, with the frame instead of the detector.
      manualPaperCorners?: RunPhotoPipelineInput["manualPaperCorners"],
    ) => {
      // The typed-size form (or its pages) is open: a photo that arrives now
      // belongs to nothing on screen, and starting it would reset the answers.
      if (manualActiveRef.current) {
        URL.revokeObjectURL(previewUrl);
        setShutterMeasuring(false);
        return;
      }
      // v3.4: card mode measures against the card. A typed hand length and a
      // placed paper frame always take the paper path (cardRoute.ts), and
      // the mode is read here, before any await: the reference chip is
      // locked from the shutter until the photo is shown (review item 13).
      if (
        cardPathActive({
          cardMode: cardModeRef.current,
          typedLengthMm: userLengthRef.current,
          manualPaperCorners,
          referenceShown: photoFromReferenceScreenRef.current,
        })
      ) {
        await runCardPipelineRef.current(file, previewUrl);
        return;
      }
      const runId = ++runIdRef.current;
      attemptCountRef.current += 1;
      // The sheet found on this photo before it was analysed (hiResSheet.ts),
      // read once; a placed frame's run does not use it.
      const knownSheet = knownSheetRef.current;
      knownSheetRef.current = null;
      // Read now: a typed length chosen while the photo is analysed must not
      // change it. One reading gives both what the pipeline is told about the
      // paper (with the placed frame, if any) and what the event records.
      const paperInput = pipelinePaperInput({
        typedLengthMm: userLengthRef.current,
        paperSize: paperSizeRef.current,
        manualPaperCorners,
      });
      // A placed frame on the photo whose automatic run had a focal length
      // keeps it (F10 item 2); a new automatic run forgets the old one.
      if (!paperInput.pipeline.manualPaperCorners) autoFocalRef.current = null;
      // It also forgets that the last photo's sheet was curled (F13).
      if (!paperInput.pipeline.manualPaperCorners)
        curledBeforeRef.current = false;
      const knownSheetCorners = paperInput.pipeline.manualPaperCorners
        ? null
        : knownSheet;
      const reusedFocal = reusedFocalFor({
        placedFrame: Boolean(paperInput.pipeline.manualPaperCorners),
        file,
        auto: autoFocalRef.current,
      });
      const paperUsed = paperInput.paper;
      // What the photo is measured against, for the scan events, from the
      // same reading (a typed hand length uses no sheet, so it has none).
      const referenceProp =
        paperUsed === "none" ? {} : { reference: paperSizeRef.current };
      const attempt = clampAttempt(attemptCountRef.current);
      track("scan_capture_attempted", {
        flow: "easy",
        method: captureInfoRef.current?.method ?? "upload",
        attempt,
        liveWait: liveWaitBucket(captureInfoRef.current?.liveWaitMs),
        ...referenceProp,
      });
      // 測量中… stays on the frozen photo while it is analysed (F10): the
      // shutter's flag hands over to `processing`, and the answer is shown
      // the moment it is here (no minimum time, no loader).
      setResult({ kind: "processing", previewUrl });
      setShutterMeasuring(false);
      // Answers belong to the photo they followed.
      dispatchAnswers({ type: "reset" });
      // What this analysis was started with, for both ways it can end: a later
      // capture changes `captureInfoRef` and must not change the record of an
      // earlier analysis still running, whether it finishes or throws.
      const info = captureInfoRef.current;
      try {
        const pipelineResult = await runPhotoPipelineImpl({
          file,
          hand: handChipRef.current.hand,
          handExplicit: handChipRef.current.locked,
          handednessFixInstruction: HAND_BUTTON_FIX_INSTRUCTION,
          // The calibration, and the placed frame only with paper (a typed
          // length has no sheet to frame): `pipelinePaperInput`, read above.
          ...paperInput.pipeline,
          ...(reusedFocal ? { reusedFocal } : {}),
          ...(knownSheetCorners ? { knownSheetCorners } : {}),
          // A frame of the video is already the part the person saw on
          // screen, so nothing is cropped (no previewView). The camera's own
          // photo (takePhoto, off by default) is cut down to that part before
          // analysis (visibleView.ts); an upload has no viewfinder.
          previewView:
            info?.captureSource === "takePhoto" ? info.previewView : undefined,
          // The frame was cut before the pipeline saw it, so the pipeline is
          // told how wide the stream was: its assumed focal length is then the
          // live loop's, for the same pixels (a cut narrows the picture, not
          // the lens).
          focalReferenceWidthPx:
            info?.captureSource === "frame" && info.frame
              ? frameFocalReferenceWidthPx(
                  info.frame.stream,
                  info.photoWidth !== null && info.photoHeight !== null
                    ? { width: info.photoWidth, height: info.photoHeight }
                    : null,
                )
              : undefined,
          // landmark-raw-v3 (candidate): the nominal focal prior is taken on
          // the stream's long edge, in the same pixels, for the same reason.
          // Passing it is also what gives a frame of the video the video
          // frame's 18 mm prior (F17 review); a still (upload, takePhoto)
          // passes nothing and keeps 26 mm. A frame whose stream size was not
          // known is its own stream.
          focalReferenceLongEdgePx: frameNominalReferenceLongEdgePx(info),
        });
        // V3.3 WP3b (candidate): the post-shot banner, worked out once per
        // measured photo while the hints are on (`?debug=1` for now), from
        // the same readings the record-only hint uses and this device's
        // banner history. It changes no number and gates nothing.
        const bannerAt = new Date();
        let banner: {
          code: SoftHintBannerCode | null;
          candidate: SoftHintCode | null;
          suppressed: boolean;
        } | null = null;
        if (
          placementHintsOn(hintsDebugRef.current) &&
          pipelineResult.status === "ok" &&
          pipelineResult.diagnostics?.placement
        ) {
          try {
            const picked = pickSoftHintBanner(
              softHintInputOf(
                pipelineResult.diagnostics,
                pipelineResult.diagnostics.placement,
              ),
              softHintBannerHistoryOf(attemptsRef.current),
            );
            banner = {
              code: isSoftHintBannerCode(picked.code) ? picked.code : null,
              candidate: picked.candidate,
              suppressed: picked.suppressed,
            };
          } catch {
            banner = null;
          }
        }
        void logAttempt(
          info,
          { kind: "result", result: pipelineResult },
          banner ? { at: bannerAt, result: banner } : undefined,
        );
        if (runId !== runIdRef.current) return;
        if (manualActiveRef.current) {
          // The form opened while this was analysed: its result must not open
          // a sheet over the form or touch the typed answers.
          URL.revokeObjectURL(previewUrl);
          setResult((prev) => (prev.kind === "processing" ? NO_RESULT : prev));
          return;
        }
        if (pipelineResult.status === "ok") {
          if (!paperInput.pipeline.manualPaperCorners) {
            const focal = reusableFocal(pipelineResult.diagnostics?.focal);
            autoFocalRef.current = focal ? { file, focal } : null;
          }
          track("scan_measured", {
            flow: "easy",
            attempt,
            // Paper-edge mode finds the sheet itself; a typed hand length
            // means no paper was used; `adjusted` is a frame the person
            // placed (V3.2 F2). The printed sheet's `manual` is never sent here.
            paper: paperUsed,
            ...referenceProp,
          });
          // The photo's conditions, as buckets; nothing is sent where a value
          // is missing (a typed length has no sheet to fit).
          const quality = buildScanQuality({
            flow: "easy",
            attempt,
            method: info?.method,
            diagnostics: pipelineResult.diagnostics,
          });
          if (quality) track("scan_quality", quality);
          setHandChip((prev) =>
            applyDetectedHandedness(prev, pipelineResult.overlay.handedness),
          );
          const measured: ResultState = {
            kind: "measured",
            previewUrl,
            overlay: pipelineResult.overlay,
            measurements: pipelineResult.measurements,
            submission: pipelineResult.submission,
            imageWidth: pipelineResult.overlay.imageWidth,
            imageHeight: pipelineResult.overlay.imageHeight,
            ...(banner
              ? {
                  softHint: {
                    code: banner.code,
                    at: bannerAt.toISOString(),
                  },
                }
              : {}),
          };
          setResult(measured);
          // F15 (candidate): a photo measured from the detector's own four
          // corners opens the adjustment by itself, before its sheet and
          // lengths: confirmed as it is, the sheet shows this very result;
          // moved, the photo is measured again with the frame.
          if (adjustOpensDirectly(measured)) {
            setAdjustDirect(true);
            setAdjustOpen("review");
          }
        } else if (pipelineResult.status === "error") {
          // How straight on the shot was and how much of the sheet's worst
          // side was seen (only where its four corners were found), and how
          // flat the fingers look (only where a hand was read): grades only
          // (shadow mode, candidate).
          track(
            "scan_rejected",
            buildScanRejected({
              flow: "easy",
              attempt,
              errors: pipelineResult.errors,
              diagnostics: pipelineResult.diagnostics,
              ...referenceProp,
            }),
          );
          setHandChip((prev) =>
            applyDetectedHandedness(prev, pipelineResult.overlay.handedness),
          );
          const failure: ResultState = {
            kind: "gateFailure",
            previewUrl,
            overlay: pipelineResult.overlay,
            errors: pipelineResult.errors,
            imageWidth: pipelineResult.overlay.imageWidth,
            imageHeight: pipelineResult.overlay.imageHeight,
            placedFrame: paperInput.pipeline.manualPaperCorners ?? null,
          };
          setResult(failure);
          // F14 (candidate): a photo turned back on the paper with the
          // detector's own frame opens the adjustment by itself, in place of
          // the failure sheet (a photo taken because the sheet was never
          // found, too). A hand failure keeps the sheet and its reason.
          if (adjustOpensDirectly(failure)) {
            setAdjustDirect(true);
            setAdjustOpen("rescue");
          }
        } else {
          // "needsManualCard" never happens in paper-edge mode.
          track("scan_rejected", {
            flow: "easy",
            attempt,
            codes: ["UNEXPECTED"],
            ...referenceProp,
          });
          setResult({
            kind: "gateFailure",
            previewUrl,
            overlay: pipelineResult.overlay,
            errors: [
              {
                code: "UNEXPECTED",
                message: "Something went wrong. Try again.",
              },
            ],
            imageWidth: pipelineResult.overlay.imageWidth,
            imageHeight: pipelineResult.overlay.imageHeight,
            placedFrame: paperInput.pipeline.manualPaperCorners ?? null,
          });
        }
      } catch (error) {
        // Only a genuine detector load failure says so; anything else keeps
        // the message that does not claim a cause it does not know.
        const detectorFailed = error instanceof HandLandmarkerLoadError;
        reportCaught(error, "easy-scan.process");
        void logAttempt(info, {
          kind: "thrown",
          code: detectorFailed ? "DETECTOR_LOAD_FAILED" : "PROCESSING_FAILED",
          message: error instanceof Error ? error.message : "",
        });
        if (runId !== runIdRef.current) return;
        if (manualActiveRef.current) {
          URL.revokeObjectURL(previewUrl);
          setResult((prev) => (prev.kind === "processing" ? NO_RESULT : prev));
          return;
        }
        track("scan_rejected", {
          flow: "easy",
          attempt,
          codes: [
            detectorFailed ? "DETECTOR_LOAD_FAILED" : "PROCESSING_FAILED",
          ],
          ...referenceProp,
        });
        setResult({
          kind: "gateFailure",
          previewUrl,
          overlay: null,
          errors: [
            detectorFailed
              ? {
                  code: "DETECTOR_LOAD_FAILED",
                  message: DETECTOR_LOAD_FAILED_MESSAGE,
                }
              : {
                  code: "PROCESSING_FAILED",
                  message:
                    "Something went wrong while measuring that photo. Try again.",
                },
          ],
          imageWidth: 0,
          imageHeight: 0,
        });
      }
    },
    [runPhotoPipelineImpl, logAttempt],
  );

  // Kirby 2026-10-27 (candidate, hiResSheet.ts): the sheet the live loop
  // last found with four corners (by itself or at the higher resolution), at
  // most `KNOWN_SHEET_MAX_AGE_MS` old, moved onto a photo of `photo`'s size (the
  // same region of the stream). `null` without one.
  const liveSheetOnPhoto = useCallback(
    (photo: { readonly width: number; readonly height: number }) => {
      const carried = carriedSheetRef.current;
      const sample = liveSampleSizeRef.current;
      if (!carried?.detection.corners || !sample) return null;
      if (performance.now() - carried.atMs > KNOWN_SHEET_MAX_AGE_MS)
        return null;
      return cornersToSize(carried.detection.corners, sample, photo);
    },
    [],
  );

  // The shutter's paper check (hiResSheet.ts): each kept frame in `order`,
  // through the photo's own detector (the analysis worker) and paper gate,
  // with the live hand; the first that passes, its corners on that frame.
  const precheckFrames = useCallback(
    async (
      bitmaps: readonly ImageBitmap[],
      order: readonly number[],
      capture: PixelRect | null,
    ) => {
      const startedAt = performance.now();
      const tried: { index: number; passed: boolean }[] = [];
      const paperSize = paperSizeRef.current;
      const video = videoRef.current;
      const sample = liveSampleSizeRef.current;
      const hand = sample
        ? liveHandHint({
            latest: handReadingsRef.current.latest,
            nowMs: performance.now(),
            width: sample.width,
            height: sample.height,
          })
        : undefined;
      const log = () => ({ tried, ms: performance.now() - startedAt });
      for (const index of order) {
        const bitmap = bitmaps[index];
        if (!bitmap) continue;
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) break;
        let quad: SheetQuadDetection | null = null;
        try {
          ctx.drawImage(bitmap, 0, 0);
          const image = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
          const size = { width: bitmap.width, height: bitmap.height };
          const ran = await getAnalysisRunner().run(
            {
              kind: "paper",
              paperSize,
              options: {
                ...(video && capture
                  ? {
                      focalPxHint: assumedSampleFocalPx(
                        { width: video.videoWidth, height: video.videoHeight },
                        capture,
                        size,
                      ),
                    }
                  : {}),
                ...(hand && sample
                  ? {
                      handLandmarksPx: cornersToSizeAll(hand, sample, size),
                    }
                  : {}),
              },
            },
            image,
            () => ctx.getImageData(0, 0, bitmap.width, bitmap.height),
          );
          quad = ran.outcome.quad;
        } catch {
          quad = null;
        }
        const passed = quad !== null && sheetPasses(quad, paperSize);
        tried.push({ index, passed });
        if (passed && quad?.corners)
          return { index, corners: quad.corners, log: log() };
      }
      return { index: null, corners: null, log: log() };
    },
    [],
  );

  const captureNow = useCallback(async () => {
    // V3.3 WP1b (log only): the loop names its shutter just before calling;
    // any other call is the person's tap. Read once and cleared.
    const shutter: ShutterKind = pendingShutterRef.current ?? "manual";
    pendingShutterRef.current = null;
    if (capturingRef.current || manualActiveRef.current) return;
    const source: AttemptCaptureSource = captureSource();
    const video = videoRef.current;
    // A frame needs a video that has a picture. If it has none yet (no video
    // element, no frame decoded, no size) this press does nothing at all: the
    // loop, the ring and the busy flag are left as they were, and the
    // auto-shutter asks again on a later sample.
    if (
      source === "frame" &&
      (!video || video.readyState < 2 || video.videoWidth === 0)
    ) {
      noteCaptureOutcome("failure");
      return;
    }
    capturingRef.current = true;
    // The reference menu is disabled from this moment (review n1).
    setCapturingUi(true);
    // Whether the photo reached `runPipeline`, which takes 測量中… on; on any
    // other way out the shutter's line goes again (the `finally`).
    let handedOff = false;
    try {
      const firedAt = performance.now();
      if (
        cardPathActive({
          cardMode: cardModeRef.current,
          typedLengthMm: userLengthRef.current,
        })
      )
        cardShutterAtRef.current = firedAt;
      // 測量中… (F10; F7 put a full-screen loader here): up as soon as there
      // IS a photo (the frame made, or the camera's photo taken), before it is
      // decoded and before the camera stops. Not at the press itself: a frame
      // that cannot be made leaves the viewfinder running, and a line put up
      // for it would flash over the camera on every failed try (review of F7).
      const showMeasuring = () => {
        setShutterMeasuring(true);
      };
      // The camera's own photo (off): the live loop stops at once, as it did.
      // A frame stops it only once the frame exists (below), so a frame that
      // cannot be made leaves the viewfinder running.
      if (source !== "frame" && rafRef.current !== null)
        cancelAnimationFrame(rafRef.current);
      // What the live frame was, read before the stream stops: the photo is
      // drawn with the same crop.
      const streamSize = readStreamSize(video, streamRef.current);
      // ...and the part of it that is on screen (the stage shows the stream with
      // object-fit: cover): the same call, with the same inputs, as the live
      // loop's sample, so what is analysed is exactly what was approved.
      const stageBox = stageRef.current?.getBoundingClientRect();
      const region =
        streamSize && stageBox
          ? visibleRegionInStream(streamSize, {
              width: stageBox.width,
              height: stageBox.height,
            })
          : null;
      let file: File;
      let method: "takePhoto" | "canvas" = "takePhoto";
      /** A JPEG of a canvas. */
      const canvasFile = async (
        canvas: HTMLCanvasElement,
      ): Promise<File | null> => {
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(
            resolve,
            "image/jpeg",
            CAMERA_CONSTANTS.capture.jpegQuality,
          ),
        );
        return blob
          ? new File([blob], `capture-${Date.now()}.jpg`, {
              type: "image/jpeg",
            })
          : null;
      };
      /** Draws the video onto a canvas, cut to `rect` (or whole), and makes a JPEG of it. */
      const frameFile = async (
        rect: PixelRect | null,
      ): Promise<File | null> => {
        if (!video || video.videoWidth === 0) return null;
        const area: PixelRect = rect ?? {
          x: 0,
          y: 0,
          width: video.videoWidth,
          height: video.videoHeight,
        };
        const draw = frameDrawArgs(area);
        const canvas = document.createElement("canvas");
        canvas.width = draw.canvas.width;
        canvas.height = draw.canvas.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(video, ...draw.source, ...draw.destination);
        return canvasFile(canvas);
      };
      if (source === "frame") {
        // A frame of the video, cut to the part on screen, at the stream's own
        // resolution: the pixels the person saw and the detector approved.
        method = "canvas";
        let frame: File | null = null;
        // The ring's shot (2026-10-26/27): the sharpest of the frames kept in
        // its last second (bestFrame.ts), already cut with the same crop at
        // full resolution, each scored again at full size here; the person's
        // tap takes the frame of that moment.
        const bitmaps = bestBitmapsRef.current;
        const live = bestFramesRef.current.filter((k) => bitmaps.has(k.atMs));
        const kept =
          shutter === "auto"
            ? live.map((k) => bitmaps.get(k.atMs) as ImageBitmap)
            : [];
        bestFramesRef.current = [];
        bestGenerationRef.current += 1;
        bestBitmapsRef.current = new Map();
        bestScoresRef.current = null;
        try {
          if (kept.length > 0) {
            const canvas = document.createElement("canvas");
            const full =
              kept.length > 1 ? kept.map((b) => fullScore(canvas, b)) : [];
            const sharpest = kept.length > 1 ? pickSharpestScore(full) : 0;
            // Kirby 2026-10-27 (candidate): "it must work the first time".
            // The kept frames are checked sharpest first with the photo's own
            // paper gate, and the first that passes is the photo; none
            // passes, the sharpest, as before (hiResSheet.ts).
            const checked = await precheckFrames(
              kept,
              kept.length > 1 ? precheckOrder(full) : [0],
              region?.capture ?? null,
            );
            const chosen = checked.index ?? sharpest;
            const pick = kept[chosen ?? 0] as ImageBitmap;
            bestScoresRef.current = {
              live: live.map((k) => k.variance),
              full,
              chosen,
              precheck: checked.log,
            };
            knownSheetRef.current = checked.corners ?? liveSheetOnPhoto(pick);
            canvas.width = pick.width;
            canvas.height = pick.height;
            canvas.getContext("2d")?.drawImage(pick, 0, 0);
            frame = await canvasFile(canvas);
          } else {
            const capture = region?.capture ?? null;
            knownSheetRef.current = capture ? liveSheetOnPhoto(capture) : null;
            frame = await frameFile(capture);
          }
        } catch {
          // A canvas that throws (out of memory, a lost context) is a frame
          // that was not made, like a missing context or a blob that is null.
          frame = null;
        } finally {
          releaseBitmaps(bitmaps);
        }
        if (!frame) {
          knownSheetRef.current = null;
          // No frame: the loop was not stopped and is still running, the busy
          // flag is reset by the `finally` below, and the ring starts over so
          // that the auto-shutter tries again after a full fill, not on every
          // sample. Nothing is shown until the third failure in a row
          // (captureFailure.ts); a press of the shutter tries again at once.
          noteCaptureOutcome("failure");
          autoCaptureRef.current = resetAutoCapture();
          noSheetCaptureRef.current = INITIAL_NO_SHEET_CAPTURE_STATE;
          aimRing(0, false);
          return;
        }
        if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
        file = frame;
      } else {
        try {
          const track = streamRef.current?.getVideoTracks()[0];
          const ImageCaptureCtor = getImageCaptureCtor();
          if (!track || !ImageCaptureCtor) throw new Error("no-image-capture");
          const capture = new ImageCaptureCtor(track);
          const blob = await capture.takePhoto();
          file = new File([blob], `capture-${Date.now()}.jpg`, {
            type: blob.type || "image/jpeg",
          });
        } catch {
          // No camera photo: the whole frame; the pipeline cuts it to the part
          // on screen (previewView).
          method = "canvas";
          let frame: File | null = null;
          try {
            frame = await frameFile(null);
          } catch {
            // A canvas that throws is a frame that was not made, as above.
            frame = null;
          }
          if (!frame) {
            noteCaptureOutcome("failure");
            capturingRef.current = false;
            return;
          }
          file = frame;
        }
      }

      showMeasuring();
      noteCaptureOutcome("success");
      const previewUrl = URL.createObjectURL(file);
      // The camera keeps running while the photo is decoded, so the swap from
      // live picture to frozen picture happens in one step, under the flash.
      const still = await loadStillSize(previewUrl);
      stopStream();
      if (typeof navigator.vibrate === "function") {
        navigator.vibrate(CAMERA_CONSTANTS.autoCapture.vibrateMs);
      }
      if (!reducedMotionRef.current) setFlashKey((k) => k + 1);
      setAnnounced(scanCommonCopy(localeRef.current).photoTaken);
      fileRef.current = file;
      if (process.env.NEXT_PUBLIC_ERROR_PHOTO_ENABLED === "1")
        setPhotoFile(file);
      // A frame cut to the screen's part is drawn exactly as the live video's
      // visible part was: it IS that part, so it is its own "stream" for the layout.
      setPhotoInfo(
        still
          ? {
              url: previewUrl,
              still,
              stream: source === "frame" ? still : streamSize,
            }
          : null,
      );
      debugPhotoRef.current = file;
      captureInfoRef.current = {
        method,
        captureSource: source,
        liveWaitMs:
          firstSheetSeenAtRef.current !== null
            ? firedAt - firstSheetSeenAtRef.current
            : null,
        frame:
          source === "frame" && streamSize && region
            ? { stream: streamSize, visibleInStream: region.visible }
            : undefined,
        settleTimedOut: settleTimedOutRef.current,
        photoWidth: still?.width ?? null,
        photoHeight: still?.height ?? null,
        photoKb: file.size / 1024,
        previewWidth: streamSize?.width ?? null,
        previewHeight: streamSize?.height ?? null,
        previewView:
          source === "takePhoto" && streamSize && region
            ? { stream: streamSize, visibleInStream: region.visible }
            : undefined,
        // V3.3 WP1b (log only): the shutter and the last live readings, aged
        // at the shutter; the debug panel's tag goes with this one scan.
        guidance: {
          shutter,
          // Readings older than LIVE_READING_MAX_AGE_MS are left out.
          live: liveReadingsAtShutter(livePlacementRef.current, firedAt),
        },
        experimentTag: experimentTagRef.current,
      };
      if (experimentTagRef.current !== null) setExperimentTag(null);
      debugCaptureRef.current = {
        method,
        source,
        stillWidth: still?.width ?? null,
        stillHeight: still?.height ?? null,
        stillKb: file.size / 1024,
        ringCompleteToFrozenMs: null,
      };
      capturingRef.current = false;
      handedOff = true;
      photoFromReferenceScreenRef.current = true;
      void runPipeline(file, previewUrl);
      // Two frames on, the frozen picture has been painted.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          debugCaptureRef.current.ringCompleteToFrozenMs =
            performance.now() - firedAt;
        }),
      );
    } finally {
      // Whatever happened above, a later press or auto-shutter is not blocked.
      capturingRef.current = false;
      setCapturingUi(false);
      if (!handedOff) {
        // No photo after all (the photo could not be decoded, or something
        // threw after it was made): the camera is still there, so 測量中…
        // goes. A frame that was never made never put it up.
        setShutterMeasuring(false);
      }
    }
  }, [
    stopStream,
    runPipeline,
    noteCaptureOutcome,
    setExperimentTag,
    liveSheetOnPhoto,
    precheckFrames,
    aimRing,
  ]);

  const onFilePicked = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file || manualActiveRef.current) {
        uploadFromReferenceScreenRef.current = false;
        return;
      }
      // Card mode only for an upload picked on the live screen that shows it
      // (review m2), as recorded when its button was tapped (review R1);
      // from any other screen the photo takes the paper path.
      photoFromReferenceScreenRef.current =
        uploadFromReferenceScreenRef.current;
      uploadFromReferenceScreenRef.current = false;
      stopStream();
      fileRef.current = file;
      if (process.env.NEXT_PUBLIC_ERROR_PHOTO_ENABLED === "1")
        setPhotoFile(file);
      debugPhotoRef.current = file;
      const previewUrl = URL.createObjectURL(file);
      setPhotoInfo(null);
      debugCaptureRef.current = {
        method: "upload",
        source: "upload",
        stillWidth: null,
        stillHeight: null,
        stillKb: file.size / 1024,
        ringCompleteToFrozenMs: null,
      };
      const stillSize = loadStillSize(previewUrl);
      captureInfoRef.current = {
        method: "upload",
        captureSource: "upload",
        photoWidth: null,
        photoHeight: null,
        photoKb: file.size / 1024,
        previewWidth: null,
        previewHeight: null,
        stillSize,
      };
      void stillSize.then((still) => {
        if (still) setPhotoInfo({ url: previewUrl, still, stream: null });
      });
      void runPipeline(file, previewUrl);
    },
    [stopStream, runPipeline],
  );

  // Tester page, flow v2 (hotfix 2026-12-08): the upload screen of a
  // computer (or an in-app browser) shows the reference choice, so its
  // upload is measured against the chosen reference like a photo from the
  // camera screen. Everywhere else that screen's upload stays on paper.
  const testerChoosesReference = Boolean(tester) && !tester?.reference;
  const onTesterDeviceFilePicked = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      uploadFromReferenceScreenRef.current = true;
      onFilePicked(e);
    },
    [onFilePicked],
  );

  const retake = useCallback(() => {
    // Review G3: the last shot's live card drawing goes; the static guide
    // shows until the first new sample.
    setCardShapes([]);
    // V3.3 WP3b: a retake after a banner is what the banner asked for.
    if (result.kind === "measured" && result.softHint)
      noteSoftHintOutcome(result.softHint.at, { after: "retake" });
    if (result.kind !== "none") revokeAfterFade(result.previewUrl);
    setResult({ kind: "none" });
    setAdjustOpen(null);
    setAdjustDirect(false);
    // A new photo is never a return to a sheet: the next one slides in with
    // focus on its heading, even when this one was left from the adjustment
    // that opened by itself (F15) or a question page.
    sheetResumedRef.current = false;
    adjustReturnRef.current = false;
    dispatchAnswers({ type: "reset" });
    clearSubmitError();
    setPhotoInfo(null);
    // Also where no camera starts again (an upload-only screen).
    setAnnounced("");
    const canUseCamera =
      typeof window !== "undefined" &&
      window.isSecureContext &&
      typeof navigator.mediaDevices?.getUserMedia === "function";
    if (canUseCamera && deviceFit === "phone") void startCamera();
  }, [
    result,
    startCamera,
    deviceFit,
    clearSubmitError,
    revokeAfterFade,
    noteSoftHintOutcome,
  ]);

  // 手動調整邊框 (V3.2 F2, candidate). A button only on the failure sheet:
  // after any paper failure or a failure with a frame placed by hand (rescue,
  // F7). A photo measured from the detector's own corners (review) opens it
  // by itself (F15, `adjustOpensDirectly`), never from a button. Nothing here
  // reads the photo's pixels.
  const adjustEntry = adjustEntryFor(result);
  const openAdjust = useCallback(() => {
    if (adjustEntry !== "rescue" || manualActiveRef.current) return;
    setAdjustOpen(adjustEntry);
  }, [adjustEntry]);
  // Cancel: back to the sheet it was opened from, or, when it opened by itself
  // (F14), back to the camera (there is no sheet under it).
  const cancelAdjust = useCallback(() => {
    if (adjustDirect) retake();
    else setAdjustOpen(null);
  }, [adjustDirect, retake]);
  const confirmAdjust = useCallback(
    (placed: PaperAdjustConfirm) => {
      const current = resultRef.current;
      const entry = adjustOpen;
      const direct = adjustDirect;
      setAdjustOpen(null);
      setAdjustDirect(false);
      // F15 (candidate): every confirm of the screen that opened by itself on
      // a measured photo records, on this device only, how far each corner
      // is from the detector's (in place of the ?debug=1 corner check). It
      // changes no measurement and is sent nowhere.
      const check = confirmCornerCheck({
        entry,
        result: current,
        corners: placed.corners,
      });
      if (check)
        void logAttempt(captureInfoRef.current, {
          kind: "cornerCheck",
          magnifier: check.magnifier,
          distancesPx: check.distancesPx,
          imageLongEdgePx: check.imageLongEdgePx,
        });
      const action = adjustConfirmAction({
        entry,
        result: current,
        hasFile: fileRef.current !== null,
        moved: placed.moved,
      });
      // The screen opened by itself (F15), so the sheet is not a return to
      // something already seen: it slides in as any result does, with focus
      // on its heading.
      if (direct) {
        sheetResumedRef.current = false;
        adjustReturnRef.current = false;
      }
      // A rescue on the failure, or a moved frame on a measured photo (F7,
      // F15); a frame confirmed as it opened changes nothing: the sheet shows
      // the measurement already made.
      if (
        action.kind !== "rerun" ||
        (current.kind !== "gateFailure" && current.kind !== "measured") ||
        !fileRef.current
      )
        return;
      // The frame is confirmed over a curled sheet's warning (F7): the
      // results page will say so (F13), for this photo.
      if (adjustWarningFor(current) === "curled")
        curledBeforeRef.current = true;
      // A new analysis, not a return: its sheet slides in as any result does.
      sheetResumedRef.current = false;
      adjustReturnRef.current = false;
      void runPipeline(fileRef.current, current.previewUrl, {
        corners: placed.corners,
        source: placed.source,
      });
    },
    [adjustOpen, adjustDirect, logAttempt, runPipeline],
  );

  // The reference: A4 / Letter (/ 卡片 with the flag on). Between A4 and
  // Letter this is exactly the old toggle. Crossing into or out of
  // the card the live loop starts over (`referenceSwitch`); choosing the
  // card is a tap, which is where iOS lets the page ask for the motion
  // sensor (a live "phone level" hint only; card mode works without it).
  // `selectReference` sets one directly (the scan tour's radios, and the
  // chip's menu with the flag on: review items 5+6); with the flag off the
  // chip calls `changePaperSize()` with no argument, main's A4 ↔ Letter.
  const selectReference = useCallback(
    (target: ScanReference) => {
      // Tester mode with a declared reference (flow v1): that one, no other.
      // Flow v2 declares none and chooses in the camera, as everyone does.
      if (testerRef.current?.reference) return;
      // A shot being taken or measured keeps the mode it was taken in (card
      // flag on; with it off the chip is main's A4 ↔ Letter toggle as it was).
      if (
        CARD_REFERENCE_ENABLED &&
        !referenceChangeAllowed({
          capturing: capturingRef.current,
          measuring: shutterMeasuringRef.current,
        })
      )
        return;
      const from: ScanReference = cardModeRef.current
        ? "card"
        : paperSizeRef.current;
      const step = referenceSelect(
        { cardMode: cardModeRef.current, paperSize: paperSizeRef.current },
        target,
        CARD_REFERENCE_ENABLED,
      );
      const fit = deviceFitRef.current;
      if (step.next !== from && fit)
        track("reference_selected", {
          flow: "easy",
          from,
          to: step.next,
          device: fit,
        });
      if (!step.resetLoop) {
        setPaperSize(step.paperSize);
        writeStoredReference(
          getBrowserStorage(),
          step.next,
          CARD_REFERENCE_ENABLED,
        );
        return;
      }
      writeStoredReference(
        getBrowserStorage(),
        step.next,
        CARD_REFERENCE_ENABLED,
      );
      cardModeRef.current = step.cardMode;
      resetLoopState();
      setCardShapes([]);
      setCardHint(null);
      setCardMode(step.cardMode);
      setPaperSize(step.paperSize);
      if (step.cardMode) void deviceTiltRef.current.request();
    },
    [resetLoopState],
  );
  const changePaperSize = useCallback(
    (target?: ScanReference) =>
      selectReference(
        target ??
          referenceSwitch(
            { cardMode: cardModeRef.current, paperSize: paperSizeRef.current },
            CARD_REFERENCE_ENABLED,
          ).next,
      ),
    [selectReference],
  );

  // v3.4 card mode (candidate 未拍板): the photo is measured against the
  // card (cardPhoto.ts) instead of a sheet, in this tab; the result takes
  // the paper path's shape, so the sheet, the questions and the send are
  // the same. 測量中… stays up while the card is searched.
  const runCardPipeline = useCallback(
    async (file: File, previewUrl: string) => {
      // A card shot never goes to the preview's opt-in debug store
      // (?debug=1&photos=1): the card in it may be an ID or a bank card
      // (review item 8). `uploadDebugPhoto` sends nothing without a photo;
      // the local attempt record is kept as for paper. The only way a card
      // shot leaves the device is the person's own "send this photo"
      // (src/client/error-photo/prepare.ts), with the card blacked out first.
      debugPhotoRef.current = null;
      const runId = ++runIdRef.current;
      attemptCountRef.current += 1;
      const attempt = clampAttempt(attemptCountRef.current);
      const info = captureInfoRef.current;
      track("scan_capture_attempted", {
        flow: "easy",
        method: info?.method ?? "upload",
        attempt,
        liveWait: liveWaitBucket(info?.liveWaitMs),
        reference: CARD_EVENT_REFERENCE,
      });
      setResult({ kind: "processing", previewUrl });
      setShutterMeasuring(false);
      dispatchAnswers({ type: "reset" });
      // The motion window around the shutter, as much of it as has arrived
      // (recorded only: nothing measured depends on it).
      const shutterAt = cardShutterAtRef.current;
      cardShutterAtRef.current = null;
      const frame =
        info?.captureSource === "frame" && info.frame
          ? {
              stream: info.frame.stream,
              crop: {
                x: Math.round(info.frame.visibleInStream.x),
                y: Math.round(info.frame.visibleInStream.y),
              },
            }
          : null;
      try {
        const analyse =
          runCardPhotoImpl ??
          (await import("../card/runCardPhoto")).runCardPhoto;
        const outcome = await analyse(file, {
          selectedHand: handChipRef.current.hand,
          handExplicit: handChipRef.current.locked,
          handednessFixInstruction: HAND_BUTTON_FIX_INSTRUCTION,
          sensor:
            shutterAt !== null
              ? deviceTiltRef.current.snapshot(shutterAt)
              : null,
          frame,
          locale: localeRef.current,
        });
        const r = outcome.result;
        void logAttempt(info, { kind: "result", result: r });
        if (runId !== runIdRef.current) return;
        if (manualActiveRef.current) {
          URL.revokeObjectURL(previewUrl);
          setResult((prev) => (prev.kind === "processing" ? NO_RESULT : prev));
          return;
        }
        setHandChip((prev) =>
          applyDetectedHandedness(prev, r.overlay.handedness),
        );
        if (r.status === "ok") {
          // Card mode always finds the card's outline itself, so `paper` is
          // `detected` (analytics contract, 2026-12-10 candidate).
          track("scan_measured", {
            flow: "easy",
            attempt,
            paper: "detected",
            reference: CARD_EVENT_REFERENCE,
          });
          setResult({
            kind: "measured",
            previewUrl,
            overlay: r.overlay,
            measurements: r.measurements,
            submission: r.submission,
            imageWidth: r.overlay.imageWidth,
            imageHeight: r.overlay.imageHeight,
            // The outline check comes first (a card the person did not place
            // must not be measured).
            ...(r.overlay.paperCorners
              ? { cardCheck: "pending" as const }
              : {}),
            reference: "card",
          });
        } else {
          const errors =
            r.status === "error"
              ? r.errors
              : [
                  {
                    code: "UNEXPECTED",
                    message: "Something went wrong. Try again.",
                  },
                ];
          track("scan_rejected", {
            flow: "easy",
            attempt,
            codes: [...new Set(errors.map((e) => e.code))].slice(0, 8),
            reference: CARD_EVENT_REFERENCE,
          });
          setResult({
            kind: "gateFailure",
            reference: "card",
            previewUrl,
            overlay: r.overlay,
            errors,
            imageWidth: r.overlay.imageWidth,
            imageHeight: r.overlay.imageHeight,
          });
        }
      } catch (error) {
        const detectorFailed = error instanceof HandLandmarkerLoadError;
        reportCaught(error, "easy-scan.card");
        void logAttempt(info, {
          kind: "thrown",
          code: detectorFailed ? "DETECTOR_LOAD_FAILED" : "PROCESSING_FAILED",
          message: error instanceof Error ? error.message : "",
        });
        if (runId !== runIdRef.current) return;
        track("scan_rejected", {
          flow: "easy",
          attempt,
          codes: [
            detectorFailed ? "DETECTOR_LOAD_FAILED" : "PROCESSING_FAILED",
          ],
          reference: CARD_EVENT_REFERENCE,
        });
        setResult({
          kind: "gateFailure",
          reference: "card",
          previewUrl,
          overlay: null,
          errors: [
            detectorFailed
              ? {
                  code: "DETECTOR_LOAD_FAILED",
                  message: DETECTOR_LOAD_FAILED_MESSAGE,
                }
              : {
                  code: "PROCESSING_FAILED",
                  message:
                    "Something went wrong while measuring that photo. Try again.",
                },
          ],
          imageWidth: 0,
          imageHeight: 0,
        });
      }
    },
    [logAttempt, runCardPhotoImpl],
  );

  runCardPipelineRef.current = runCardPipeline;

  // The scan is sent from the last question page, with whatever was answered
  // (answers.ts): a skipped question leaves its field out. A typed pair is
  // sent the same way, as a new submission with no photo behind it, and its
  // grip is mandatory (the grip page has no 跳過 then).
  const sendScan = useCallback(
    (final: Pick<typeof answers, "grip" | "thickness">) => {
      // A page still sliding in ends where it rests first: the send veil
      // (F23) is fixed to the viewport only while no transform is on the page.
      finishAnswerPageSwap();
      if (manualValues) {
        // Cannot happen from the screen (the grip page is required and has no
        // 跳過); if it ever did, the person is taken back to choose rather than
        // left on a button that does nothing.
        if (final.grip === null) {
          dispatchAnswers({ type: "back" });
          return;
        }
        submitScanNow(buildManualAnswersSubmission(manualValues, final));
        return;
      }
      if (resultRef.current.kind !== "measured") return;
      const submission = buildSubmission(resultRef.current.submission, final);
      submitScanNow(submission, {
        paperCurled: paperCurledNoteFor({
          submission,
          curledBefore: curledBeforeRef.current,
        }),
      });
    },
    [submitScanNow, manualValues, finishAnswerPageSwap],
  );

  // The handle's press. Ignored while a photo is being taken or analysed, or
  // a result is up: the camera screen it belongs to is already leaving.
  const openManualSheet = useCallback(() => {
    if (capturingRef.current || resultRef.current.kind !== "none") return;
    setManualSheetOpen(true);
  }, []);
  // The typed pair is confirmed: the grip page opens over the form. A new
  // pair replaces any earlier one; the answers already given stay.
  const confirmManualValues = useCallback((values: ManualEntryValues) => {
    setManualValues(values);
    setManualSheetOpen(false);
    dispatchAnswers({ type: "open" });
  }, []);
  // 返回 on a question page (or Esc). From the grip page of a typed pair it
  // leaves the pages for the form again: the sheet opens (phone) or the panel
  // is simply there (desktop), with the draft as it was.
  const backFromAnswers = useCallback(() => {
    clearSubmitError();
    if (manualValues && answers.step === "grip") {
      setManualValues(null);
      setManualSheetOpen(deviceFit === "phone");
    }
    dispatchAnswers({ type: "back" });
  }, [clearSubmitError, manualValues, answers.step, deviceFit]);
  // The error banner's button after a failed send of a typed pair: back to the
  // form (there is no photo to retake), answers kept.
  const editManualNumbers = useCallback(() => {
    clearSubmitError();
    setManualValues(null);
    setManualSheetOpen(deviceFit === "phone");
    dispatchAnswers({ type: "back" });
    dispatchAnswers({ type: "back" });
  }, [clearSubmitError, deviceFit]);

  // Back on the desktop's panel (返回 from the grip page, 修改數字): focus goes
  // to the panel's heading, not to the page. (The phone's sheet focuses its own
  // title when it opens.)
  const wasManualRef = useRef(false);
  useEffect(() => {
    if (wasManualRef.current && !manualMode && deviceFit === "desktop")
      document
        .querySelector<HTMLElement>(
          '[data-testid="manual-entry-panel"] [tabindex="-1"]',
        )
        ?.focus();
    wasManualRef.current = manualMode;
  }, [manualMode, deviceFit]);

  const toggleHand = useCallback(() => {
    if (!canToggleHandChip(resultRef.current.kind)) return;
    const next = toggleHandChip(handChipRef.current);
    handChipRef.current = next;
    setHandChip(next);
    if (
      resultRef.current.kind === "gateFailure" &&
      resultRef.current.errors[0]?.code === "HANDEDNESS_MISMATCH" &&
      fileRef.current
    ) {
      // A frame the person placed stays with the photo (F7).
      void runPipeline(
        fileRef.current,
        resultRef.current.previewUrl,
        resultRef.current.placedFrame ?? undefined,
      );
    }
  }, [runPipeline]);

  // The live loop — identical shape to CameraCapture's, minus the hand
  // ghost and the redundant status-chips row (screen 14 shows only the
  // corner dots and one cue line).
  useEffect(() => {
    if (camState.kind !== "live" || tipOpen || manualActive) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    // Usually attached already (the stream effect below, review B1).
    if (video.srcObject !== stream) video.srcObject = stream;
    video.play().catch(() => {});
    // A loop resumed after the tip closed starts from a clean slate: a stale
    // last-sample time, ring timer or previous quad would let the very first
    // sample fire an auto-capture.
    resetLoopState();
    // Review G3: nor an old card drawing (the static guide until a sample).
    setCardShapes([]);

    let cancelled = false;
    const minIntervalMs = 1000 / CAMERA_CONSTANTS.liveLoop.maxSamplesPerSecond;

    // The part of the stream that is on screen (the stage shows it with
    // object-fit: cover): the loop looks at this and nothing else, so what is
    // detected, counted ("Move closer") and found "perfect" is what the person
    // sees. `null` until the stage has a size: the whole frame is then used.
    function readVisible() {
      const stage = stageRef.current;
      if (!stage || !video || video.videoWidth === 0) return null;
      const box = stage.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return null;
      const region = visibleRegionInStream(
        { width: video.videoWidth, height: video.videoHeight },
        { width: box.width, height: box.height },
      );
      return region ? { box, visible: region.visible } : null;
    }

    /** One frame at the higher resolution to the analysis worker (hiResSheet.ts). */
    function lookAgainAtHiRes(
      source: PixelRect,
      sample: { width: number; height: number },
      requestedAt: number,
    ) {
      if (!video) return;
      const size = hiResSize(
        sample,
        CAMERA_CONSTANTS.autoCapture.hiResLongEdgePx,
      );
      let hiCanvas = hiResCanvasRef.current;
      if (!hiCanvas) {
        hiCanvas = document.createElement("canvas");
        hiResCanvasRef.current = hiCanvas;
      }
      if (hiCanvas.width !== size.width || hiCanvas.height !== size.height) {
        hiCanvas.width = size.width;
        hiCanvas.height = size.height;
      }
      const hiCtx = hiCanvas.getContext("2d", { willReadFrequently: true });
      if (!hiCtx) return;
      let image: ImageData;
      try {
        hiCtx.drawImage(
          video,
          source.x,
          source.y,
          source.width,
          source.height,
          0,
          0,
          size.width,
          size.height,
        );
        image = hiCtx.getImageData(0, 0, size.width, size.height);
      } catch {
        return;
      }
      const hand = liveHandHint({
        latest: handReadingsRef.current.latest,
        nowMs: requestedAt,
        width: sample.width,
        height: sample.height,
      });
      const generation = hiResRef.current.generation;
      hiResRef.current = {
        inFlight: true,
        lastAtMs: requestedAt,
        generation,
      };
      const paperSize = paperSizeRef.current;
      const startedAt = performance.now();
      const done = (found: SheetQuadDetection | null) => {
        if (generation !== hiResRef.current.generation) return;
        hiResRef.current = { ...hiResRef.current, inFlight: false };
        if (debugOnRef.current) {
          const live = debugLiveRef.current;
          live.hiResMs = pushWindow(
            live.hiResMs ?? [],
            performance.now() - startedAt,
          );
          live.hiResFound = pushWindow(live.hiResFound ?? [], found ? 1 : 0);
        }
        // A sheet the live loop found after this frame stays (PR #228
        // review: an older look must not move the outline back).
        const carried = carriedSheetRef.current;
        if (found && (carried === null || carried.atMs <= requestedAt))
          carriedSheetRef.current = {
            atMs: requestedAt,
            detection: scaleDetection(found, size.toSample),
          };
      };
      getAnalysisRunner()
        .run(
          {
            kind: "paper",
            paperSize,
            options: {
              focalPxHint: assumedSampleFocalPx(
                { width: video.videoWidth, height: video.videoHeight },
                source,
                { width: size.width, height: size.height },
              ),
              ...(hand
                ? {
                    handLandmarksPx: hand.map((p) => ({
                      x: p.x / size.toSample,
                      y: p.y / size.toSample,
                    })),
                  }
                : {}),
            },
          },
          image,
          () => hiCtx.getImageData(0, 0, size.width, size.height),
        )
        .then((r) =>
          done(sheetPasses(r.outcome.quad, paperSize) ? r.outcome.quad : null),
        )
        .catch(() => done(null));
    }

    // v3.4 card mode (candidate 未拍板): no sheet is looked for. The hand
    // is read every `handSampleIntervalMs` (as the paper path's F14
    // reading), judged with G-M2 v3 (cardLive.ts), and the product's own
    // ring fills while no blocking check fails; when it is full the same
    // shutter fires. The phone's tilt is a live hint only (a missing
    // sensor never holds the ring).
    function cardSample(
      canvas: HTMLCanvasElement,
      width: number,
      height: number,
      now: number,
      dtMs: number,
    ) {
      const hands = cardHandsRef.current;
      if (
        shouldSampleHand({
          detectorReady: isHandLandmarkerReady(),
          lastReadingAtMs: hands.lastReadAtMs,
          nowMs: now,
        })
      ) {
        const reading = readLiveHand(canvas, width, height);
        if (reading !== undefined) {
          const hand = reading
            ? toViewHand(reading.points, { width, height }, now)
            : null;
          cardHandsRef.current = {
            latest: hand,
            previous: hand ? (hands.latest ?? hands.previous) : hands.previous,
            lastReadAtMs: now,
          };
        }
      }
      const latest = cardHandsRef.current.latest;
      const stale =
        latest !== null &&
        now - latest.atMs > CAMERA_CONSTANTS.noSheetCapture.handStaleMs;
      const step = evaluateCardLive({
        hand: stale ? null : latest,
        previousHand: stale ? null : cardHandsRef.current.previous,
        side: handChipRef.current.hand,
        view: { width, height },
        tiltDeg: deviceTiltRef.current.liveTiltDeg(),
        detectorReady: isHandLandmarkerReady(),
        nowMs: now,
      });
      const passing = step.passing && previewSettledRef.current;
      autoCaptureRef.current = advanceAutoCapture(
        autoCaptureRef.current,
        passing,
        dtMs,
      );
      aimRing(
        autoCaptureRingFraction(autoCaptureRef.current),
        autoCaptureRef.current.elapsedMs > 0 && !autoCaptureRef.current.fired,
        now,
      );
      // The overlay is redrawn at most every 250 ms (the hand is read
      // every 500 ms; the level moves in between).
      if (now - cardShapesAtRef.current >= 250) {
        cardShapesAtRef.current = now;
        setCardShapes(step.evaluation.overlay);
      }
      const copy = cardReferenceCopy(localeRef.current);
      const text = cardHintText(step.problem, copy);
      const hintState = advanceHint(
        cardHintRef.current,
        {
          text,
          checkId: step.problem?.id ?? null,
          level: step.problem?.level ?? "ok",
        },
        now,
        GM2_THRESHOLDS.hintHoldMs,
      );
      if (hintState.shown?.text !== cardHintRef.current.shown?.text) {
        setCardHint(hintState.shown?.text ?? null);
        setAnnounced(hintState.shown?.text ?? "");
      }
      cardHintRef.current = hintState;
      if (autoCaptureRef.current.fired && previewSettledRef.current) {
        pendingShutterRef.current = "auto";
        void captureNow();
      }
    }

    function tick(now: number) {
      if (cancelled) return;
      rafRef.current = requestAnimationFrame(tick);
      if (now - lastSampleTimeRef.current < minIntervalMs) return;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return;
      const dtMs = sampleElapsedMs(
        lastSampleTimeRef.current,
        now,
        minIntervalMs,
      );
      lastSampleTimeRef.current = now;
      const sampleStartedAt = performance.now();

      const view = readVisible();
      const source: PixelRect = view?.visible ?? {
        x: 0,
        y: 0,
        width: video.videoWidth,
        height: video.videoHeight,
      };
      const { width, height } = computeDownscaleSize(
        Math.max(1, Math.round(source.width)),
        Math.max(1, Math.round(source.height)),
        CAMERA_CONSTANTS.liveLoop.downscaleLongEdgePx,
      );
      // The sample has the stage's shape, so mapping it back onto the stage is
      // (nearly) a plain scale.
      const stageInfo = view
        ? {
            coverRect: computeCoverRect(
              view.box.width,
              view.box.height,
              width,
              height,
            ),
          }
        : null;
      let canvas = offscreenRef.current;
      if (!canvas) {
        canvas = document.createElement("canvas");
        offscreenRef.current = canvas;
      }
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(
        video,
        source.x,
        source.y,
        source.width,
        source.height,
        0,
        0,
        width,
        height,
      );
      const imageData = ctx.getImageData(0, 0, width, height);

      if (userLengthRef.current !== null) {
        setCue(null);
        setAnnounced(cameraCuesCopy(localeRef.current).handFlat);
        return;
      }

      if (
        cardPathActive({
          cardMode: cardModeRef.current,
          typedLengthMm: userLengthRef.current,
        })
      ) {
        cardSample(canvas, width, height, now, dtMs);
        return;
      }

      let detection: SheetQuadDetection;
      const detectStartedAt = performance.now();
      try {
        // The assumed focal length is the whole stream's, scaled to the
        // sample (visibleView.ts), not the narrower sample's own.
        // V3.2 F17 (candidate): with a fresh hand reading (F14's sampling),
        // the bright region that holds the palm is taken for the sheet.
        const palm = livePalmHint({
          latest: handReadingsRef.current.latest,
          nowMs: now,
          width,
          height,
        });
        // V3.2 F19 (candidate): with the same fresh reading, the hand's 21
        // landmarks, so the points the hand and arm cover are left out.
        const handLandmarks = liveHandHint({
          latest: handReadingsRef.current.latest,
          nowMs: now,
          width,
          height,
        });
        detection = quadSourceRef.current(imageData, paperSizeRef.current, {
          focalPxHint: assumedSampleFocalPx(
            { width: video.videoWidth, height: video.videoHeight },
            source,
            { width, height },
          ),
          ...(palm ? { palmPointsPx: palm } : {}),
          ...(handLandmarks ? { handLandmarksPx: handLandmarks } : {}),
          // A miss's rough quad: the carried sheet follows it (sheetCarry.ts).
          failureGuess: true,
        });
      } catch {
        detection = NO_QUAD_DETECTION;
      }
      const detectMs = performance.now() - detectStartedAt;
      // Kirby 2026-10-27 (candidate): a miss where the forearm cuts the
      // sheet, with the hand seen and still, takes the sheet found at most
      // `sheetCarryMs` ago; the cue and the ring then do not flip on it.
      const carryHand = liveHandSignal({
        previous: handReadingsRef.current.previous,
        latest: handReadingsRef.current.latest,
        nowMs: now,
        frameDiagonal: Math.hypot(width, height),
      });
      const carry = carrySheet(carriedSheetRef.current, {
        nowMs: now,
        detection,
        handSeen: carryHand.seen,
        handSteady: carryHand.steady,
        carryMs: CAMERA_CONSTANTS.autoCapture.sheetCarryMs,
        followPx:
          CAMERA_CONSTANTS.autoCapture.sheetCarryFollowFraction *
          Math.hypot(width, height),
      });
      carriedSheetRef.current = carry.state;
      liveSampleSizeRef.current = { width, height };
      // Kirby 2026-10-27 (candidate): the same miss, with the hand seen, also
      // sends this frame at `hiResLongEdgePx` to the analysis worker (at most
      // every `hiResIntervalMs`); a sheet it finds that passes the photo's
      // paper gates is carried as if this sample had found it.
      if (
        shouldConfirmHiRes({
          detection,
          handSeen: carryHand.seen,
          inFlight: hiResRef.current.inFlight,
          lastAtMs: hiResRef.current.lastAtMs,
          nowMs: now,
          intervalMs: CAMERA_CONSTANTS.autoCapture.hiResIntervalMs,
        })
      )
        lookAgainAtHiRes(source, { width, height }, now);
      detection = carry.detection;
      const sampleQuad: Quad | null = detection.corners
        ? {
            topLeft: detection.corners[0],
            topRight: detection.corners[1],
            bottomRight: detection.corners[2],
            bottomLeft: detection.corners[3],
          }
        : null;

      const gray = rgbaToGrayscale(imageData.data, width * height);
      let laplacianVariance = 0;
      try {
        laplacianVariance = computeLaplacianVariance(gray, width, height);
      } catch {
        laplacianVariance = 0;
      }
      const lumaSample = sampleLuma(gray, width, height, sampleQuad);
      const meanLuma = computeMeanLuma(lumaSample);
      const clippedFraction = computeClippedFraction(lumaSample);

      const frameDiagonal = Math.hypot(width, height);
      const steady = sampleQuad
        ? isSteady(prevSampleQuadRef.current, sampleQuad, frameDiagonal)
        : false;
      const sharpEnough =
        laplacianVariance >=
        CAMERA_CONSTANTS.steadiness.minLiveLaplacianVariance;

      if (sampleQuad && firstSheetSeenAtRef.current === null)
        firstSheetSeenAtRef.current = now;
      if (detection.cornersSeen > 0) lastDetectionAtRef.current = now;
      const msSinceLastDetection =
        detection.cornersSeen > 0 ? 0 : now - lastDetectionAtRef.current;

      // V3.3 WP4 (candidate): this sample's distance status, with the last
      // one's for the hysteresis; pickCue works out the same from the same
      // two. A sample without the sheet keeps the last status.
      const previousSizeStatus = sizeStatusRef.current;
      if (sampleQuad)
        sizeStatusRef.current = computeQuadSizeStatusWithHysteresis(
          computeQuadWidthFraction(sampleQuad, width),
          previousSizeStatus,
        );
      const cueInput: CueInput = {
        cornersSeen: detection.cornersSeen,
        quad: sampleQuad,
        frameWidth: width,
        meanLuma,
        clippedFraction,
        steady,
        sharpEnough,
        // The photo's own paper gate, on this detection: no second
        // detector run (paperGate.ts).
        paperGate: evaluateLivePaperGate(detection, paperSizeRef.current),
        // Where the detector stopped, from the same detection (scan S2):
        // nothing is computed again for it.
        paperStage: detection.failureStage ?? null,
        // No stage cue before the sheet was ever found (cues.ts).
        sheetSeenYet: firstSheetSeenAtRef.current !== null,
        msSinceLastDetection,
        previousSizeStatus,
        // A miss's rough quad: how far the phone is when no sample finds
        // the sheet (cues.ts).
        missGuessWidthFraction: detection.guessCorners
          ? computeQuadWidthFraction(
              {
                topLeft: detection.guessCorners[0],
                topRight: detection.guessCorners[1],
                bottomRight: detection.guessCorners[2],
                bottomLeft: detection.guessCorners[3],
              },
              width,
            )
          : null,
        // Neither: the hand's length in the picture (cues.ts).
        handSheetWidthFraction: handSheetWidthFraction(
          liveHandHint({
            latest: handReadingsRef.current.latest,
            nowMs: now,
            width,
            height,
          }),
          width,
        ),
      };
      // The paper's cue, without the hand: the ring, the F14 wait and the
      // auto-capture read this one (V3.3 WP3: the hand hints never gate).
      const nextCue = pickCue(cueInput, "paper-edge", localeRef.current);

      // The ring reads the raw sample: one or two failures pause it, the
      // third in a row empties it (autoCapture.ts).
      // Kirby 2026-10-27 (candidate): while a hand hint is on screen the ring
      // does not fill ("if it will not pass, do not start the auto scan; a
      // person who waits will press the shutter"). Only with the hints on;
      // the shutter button always works. The paper's own cue is unchanged.
      const handHint = placementHintsOn(hintsDebugRef.current)
        ? (placementCueInput(placementHysteresisRef.current, {
            nowMs: now,
            detectorReady: isHandLandmarkerReady(),
          })?.hint ?? null)
        : null;
      const paperPassing =
        nextCue.allPass && previewSettledRef.current && handHint === null;
      autoCaptureRef.current = advanceAutoCapture(
        autoCaptureRef.current,
        paperPassing,
        dtMs,
      );
      // The ring's clock keeps going through a sample or two that fail (they
      // only pause it, autoCapture.ts); drawn, it is held `RING_LEAD_MS` at
      // most ahead, and an emptied ring is drawn empty at once.
      aimRing(
        autoCaptureRingFraction(autoCaptureRef.current),
        autoCaptureRef.current.elapsedMs > 0 && !autoCaptureRef.current.fired,
        now,
      );

      // 2026-10-26 (candidate): in the ring's last second, keep the sharpest
      // frame at full resolution with the shutter's own crop (bestFrame.ts);
      // the ring's shot uses it. An empty ring forgets it.
      const bestStep = nextBestFrame(bestFramesRef.current, {
        variance: laplacianVariance,
        atMs: now,
        passing: paperPassing,
        ringElapsedMs: autoCaptureRef.current.elapsedMs,
        ringDurationMs: CAMERA_CONSTANTS.autoCapture.durationMs,
        windowMs: CAMERA_CONSTANTS.autoCapture.bestFrameWindowMs,
        keep: CAMERA_CONSTANTS.autoCapture.bestFrameKeep,
      });
      for (const atMs of bestStep.dropped) {
        bestBitmapsRef.current.get(atMs)?.close();
        bestBitmapsRef.current.delete(atMs);
      }
      if (bestStep.kept.length === 0 && bestFramesRef.current.length > 0)
        bestGenerationRef.current += 1;
      bestFramesRef.current = bestStep.kept;
      if (bestStep.keepThis && typeof createImageBitmap === "function") {
        const streamSize = readStreamSize(video, streamRef.current);
        const crop =
          streamSize && view
            ? visibleRegionInStream(streamSize, {
                width: view.box.width,
                height: view.box.height,
              })?.capture
            : null;
        if (crop) {
          // A frame counts for the shot only once its bitmap exists; with
          // none, the shot takes the frame of that moment, as before.
          const generation = bestGenerationRef.current;
          createImageBitmap(video, crop.x, crop.y, crop.width, crop.height)
            .then((bitmap) => {
              const stillKept =
                generation === bestGenerationRef.current &&
                bestFramesRef.current.some((k) => k.atMs === now);
              if (!stillKept) {
                bitmap.close();
                return;
              }
              bestBitmapsRef.current.get(now)?.close();
              bestBitmapsRef.current.set(now, bitmap);
            })
            .catch(() => {
              // No bitmap: this frame is not a candidate.
            });
        }
      }

      // F14 (candidate): the sheet is not found (a light table: no sheet,
      // found only now and then, or a quad the gate turns back), but a hand
      // held still: after `noSheetCapture.waitMs` the photo is taken anyway,
      // and its analysis opens the adjustment (adjustOpensDirectly). A sheet
      // that is found and only needs the phone moved or held (too far,
      // tilted, dark, hold still...) pauses the wait: the live cue and the
      // ring guard that shot (sheetFoundByCue). The hand is read from this
      // same sample at most every `handSampleIntervalMs`, found sheet or not
      // (F17 review: the palm hint must not stop because a window passed
      // the gate); only whether it is there, still, and where its palm is
      // are used, nothing is measured from it.
      const sheetFound = sheetFoundByCue(nextCue.code);
      if (
        shouldSampleHand({
          detectorReady: isHandLandmarkerReady(),
          lastReadingAtMs: handReadingsRef.current.latest?.atMs ?? null,
          nowMs: now,
        })
      ) {
        // The same one detect() as before; V3.3 WP1b only also keeps the z
        // and world landmarks it returns (nothing here reads them yet).
        const reading = readLiveHand(canvas, width, height);
        const points =
          reading === undefined ? undefined : (reading?.points ?? null);
        if (points !== undefined) {
          handReadingsRef.current = recordHandReading(handReadingsRef.current, {
            atMs: now,
            points,
          });
          // V3.3 WP1b (log only): with a hand and the sheet's four corners in
          // this sample, where the wrist and the hand axis lie on the sheet.
          // Kept for the attempt log; no cue, ring or gate reads it.
          let placed: LivePlacementReading | null = null;
          if (reading && detection.corners) {
            const placementStartedAt = performance.now();
            placed = readLivePlacement({
              atMs: now,
              points: reading.points,
              corners: detection.corners,
              paperSize: paperSizeRef.current,
              focalPx: liveNominalFocalPx(
                { width: video.videoWidth, height: video.videoHeight },
                source.width,
                width,
              ),
              width,
              height,
            });
            if (placed)
              livePlacementRef.current = pushLivePlacement(
                livePlacementRef.current,
                placed,
              );
            if (debugOnRef.current)
              debugLiveRef.current.placementMs = pushWindow(
                debugLiveRef.current.placementMs ?? [],
                performance.now() - placementStartedAt,
              );
          }
          // V3.3 WP3a (candidate): each hand reading is counted once by the
          // hints' hysteresis, only while the hints are on.
          if (placementHintsOn(hintsDebugRef.current))
            placementHysteresisRef.current = advancePlacementHysteresis(
              placementHysteresisRef.current,
              {
                atMs: now,
                handSeen: points !== null,
                wristToEdgeMm: placed?.wristToEdgeMm ?? null,
                wristEdge: placed?.wristEdge ?? null,
                handAxisDeg: placed?.handAxisDeg ?? null,
                minSideMarginMm: placed?.minSideMarginMm ?? null,
                palmOverHand: placed?.palmOverHand ?? null,
                fingerRatioMean: placed?.fingerRatioMean ?? null,
              },
            );
        }
      }
      // V3.3 WP3a (candidate): the cue on screen, with the hand's soft hint
      // when the hints are on (only with ?debug=1 for now). Words only: the
      // ring and the F14 wait above read `nextCue`. Off, it IS `nextCue`.
      const shownCandidate = placementHintsOn(hintsDebugRef.current)
        ? pickCue(
            {
              ...cueInput,
              placement: placementCueInput(placementHysteresisRef.current, {
                nowMs: now,
                detectorReady: isHandLandmarkerReady(),
              }),
            },
            "paper-edge",
            localeRef.current,
          )
        : nextCue;
      const hand = liveHandSignal({
        previous: handReadingsRef.current.previous,
        latest: handReadingsRef.current.latest,
        nowMs: now,
        frameDiagonal,
      });
      noSheetCaptureRef.current = advanceNoSheetCapture(
        noSheetCaptureRef.current,
        {
          // A hand hint on screen pauses the wait too (Kirby 2026-10-27:
          // no automatic shot while a hint says it will not pass), and so
          // does a distance cue the hand's side put up (Kirby 2026-10-28:
          // too high, no shot unless the user takes it).
          sheetFound:
            sheetFound ||
            (shownCandidate.code !== nextCue.code &&
              (isPlacementCueCode(shownCandidate.code) ||
                shownCandidate.code === "too-far" ||
                shownCandidate.code === "too-close")),
          handSeen: hand.seen,
          handSteady: hand.steady,
          sharp: sharpEnough,
          settled: previewSettledRef.current,
        },
        dtMs,
      );

      if (debugOnRef.current) {
        const live = debugLiveRef.current;
        live.sampleTimes = pushWindow(live.sampleTimes, now);
        live.detectMs = pushWindow(live.detectMs, detectMs);
        live.laplacian = laplacianVariance;
        live.steady = sampleQuad ? steady : null;
        live.movement =
          sampleQuad && prevSampleQuadRef.current
            ? computeMaxCornerMovement(prevSampleQuadRef.current, sampleQuad) /
              frameDiagonal
            : null;
        live.cornersSeen = detection.cornersSeen;
        live.carried = pushWindow(live.carried ?? [], carry.carried ? 1 : 0);
        live.cueCode = nextCue.code;
        // V3.3 WP1b: the sheet fill of every sample (the experiment's 紙占寬).
        live.fill = sampleQuad
          ? computeQuadWidthFraction(sampleQuad, width)
          : null;
        live.visibleInStream = source;
        live.sample = { width, height };
        debugVideoSizeRef.current = {
          width: video.videoWidth,
          height: video.videoHeight,
        };
      }
      prevSampleQuadRef.current = sampleQuad;

      // The dots: each corner filtered on its own, in stage pixels. One that
      // was not found keeps its last position (cornerSmoother.ts).
      if (stageInfo) {
        const { coverRect } = stageInfo;
        const observe = (i: 0 | 1 | 2 | 3): Point | null => {
          const p = detection.partialCorners[i];
          return p && detection.cornersFound[i]
            ? mapMediaPointToContainer(p, coverRect, width, height)
            : null;
        };
        // V3.2 F16: two quads that alternate (conflicting side lines) do not
        // make the outline jump or blink (outlineHysteresis.ts); display only.
        // 2026-10-28 (candidate): a jump that continues the move on screen
        // is followed at once, and the dots' filter follows a moving corner
        // closely and damps a still one as before (cornerSmoother.ts).
        const outlineDiagonal = Math.hypot(coverRect.width, coverRect.height);
        const outline = advanceOutline(
          outlineRef.current,
          [observe(0), observe(1), observe(2), observe(3)],
          outlineDiagonal,
        );
        outlineRef.current = outline.state;
        cornerStatesRef.current = advanceCorners(
          cornerStatesRef.current,
          outline.shown,
          dtMs,
          CAMERA_CONSTANTS.corners,
          outlineDiagonal,
        );
        cornerStore.set(cornerStatesRef.current);
      }

      // The words are debounced (cueDebounce.ts): the cue on screen changes
      // only when the debounce says so.
      cueDebounceRef.current = advanceCueDebounce(
        cueDebounceRef.current,
        shownCandidate.code,
        now,
      );
      const shownCode = cueDebounceRef.current.shown;
      if (shownCode !== null && shownCode !== lastCueCodeRef.current) {
        lastCueCodeRef.current = shownCode;
        const shownCue =
          shownCode === shownCandidate.code
            ? shownCandidate
            : cueFromCode(shownCode, "paper-edge", localeRef.current);
        setCue(shownCue);
        setAnnounced(
          easyCueText(shownCue, {
            tapToFocus: focusSupportRef.current.tapToFocus,
            locale: localeRef.current,
          }),
        );
      }

      if (debugOnRef.current)
        debugLiveRef.current.sampleWorkMs = pushWindow(
          debugLiveRef.current.sampleWorkMs ?? [],
          performance.now() - sampleStartedAt,
        );

      if (
        (autoCaptureRef.current.fired || noSheetCaptureRef.current.fired) &&
        previewSettledRef.current
      ) {
        // V3.3 WP1b (log only): which of the two shutters fired.
        pendingShutterRef.current = shutterKindOf({
          autoCapture: autoCaptureRef.current.fired,
          noSheet: noSheetCaptureRef.current.fired,
        });
        void captureNow();
      }
    }

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [
    camState.kind,
    captureNow,
    tipOpen,
    manualActive,
    resetLoopState,
    aimRing,
    cornerStore,
  ]);

  // The stage exists on the phone's camera screen and behind the bottom
  // sheet; it is never resized (scan v2), only measured.
  const showStage =
    (deviceFit !== null || Boolean(demoMeasured)) &&
    (result.kind !== "none" ||
      (!lengthStep &&
        (camState.kind === "live" || camState.kind === "requesting")));
  // Review B1: the live picture plays whenever the camera is live and the
  // <video> is mounted (also after a retake mounts a new one), whether or not
  // the tip / tour is open: the tour waits for this picture. Only the live
  // loop (sampling, auto-capture) stays paused under the tip / tour.
  useEffect(() => {
    if (camState.kind !== "live" || !showStage || result.kind !== "none")
      return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    video.play().catch(() => {});
  }, [camState.kind, showStage, result.kind]);

  useLayoutEffect(() => {
    if (!showStage) return;
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return;
      setStageSize((prev) =>
        prev && prev.width === box.width && prev.height === box.height
          ? prev
          : { width: box.width, height: box.height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [showStage]);

  // Tap to focus (Android Chrome and others that report it; nowhere else does
  // a tap do anything): single-shot focus at the tapped point, the reticle
  // there, and continuous focus again shortly after.
  const onStageTap = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const support = focusSupportRef.current;
      const focusTrack = focusTrackRef.current;
      const video = videoRef.current;
      if (
        !support.tapToFocus ||
        !focusTrack ||
        !video ||
        resultRef.current.kind !== "none" ||
        camKindRef.current !== "live"
      )
        return;
      const box = e.currentTarget.getBoundingClientRect();
      const tap = { x: e.clientX - box.left, y: e.clientY - box.top };
      const point = tapToVideoPoint(tap, box, {
        width: video.videoWidth,
        height: video.videoHeight,
      });
      if (!point) return;
      clearFocusTimers();
      reticleCountRef.current += 1;
      setReticle({ ...tap, n: reticleCountRef.current });
      reticleTimerRef.current = window.setTimeout(
        () => setReticle(null),
        CAMERA_CONSTANTS.focus.tapRefocusMs + 300,
      );
      tapFocusRef.current = focusOnceThenContinuous(
        focusTrack,
        support,
        point,
        CAMERA_CONSTANTS.focus.tapRefocusMs,
        {
          onTap: (applied) => {
            debugFocusRef.current.lastTap = applied;
          },
          onContinuous: (applied) => {
            debugFocusRef.current.continuous = applied;
          },
        },
      );
    },
    [clearFocusTimers],
  );

  // The debug panel (`/scan/easy?debug=1`): numbers only, kept in refs by the
  // loop and copied to state four times a second while the panel is shown.
  const buildDebugSnapshot = useCallback((): ScanDebugSnapshot => {
    const live = debugLiveRef.current;
    const capture = debugCaptureRef.current;
    const support = focusSupportRef.current;
    const videoSize = debugVideoSizeRef.current;
    const trackInfo = debugTrackRef.current;
    const alignment = previewAlignmentRef.current;
    return {
      userAgent: shortUserAgent(navigator.userAgent),
      track: trackInfo
        ? {
            ...trackInfo,
            videoWidth: videoSize?.width ?? null,
            videoHeight: videoSize?.height ?? null,
          }
        : null,
      capabilities: trackInfo
        ? {
            focusMode: support.focusModes,
            pointsOfInterest: {
              inCapabilities: support.pointsOfInterestIn.capabilities,
              inSettings: support.pointsOfInterestIn.settings,
              inSupportedConstraints:
                support.pointsOfInterestIn.supportedConstraints,
            },
            zoom: support.zoom,
            tapToFocus: support.tapToFocus,
          }
        : null,
      focusApplied: {
        continuous: debugFocusRef.current.continuous,
        lastTap: debugFocusRef.current.lastTap,
      },
      live: {
        visibleInStream: live.visibleInStream,
        sample: live.sample,
        samplesPerSecond: samplesPerSecond(live.sampleTimes),
        detectionMsAverage: mean(live.detectMs),
        detectionMsP95: percentile(live.detectMs, 95),
        laplacianVariance: live.laplacian,
        laplacianFloor: CAMERA_CONSTANTS.steadiness.minLiveLaplacianVariance,
        steady: live.steady,
        maxCornerMovementFractionOfDiagonal: live.movement,
        cornersSeen: live.cornersSeen,
        cueCode: live.cueCode,
        cueShown: cueDebounceRef.current.shown,
        ringFraction: autoCaptureRingFraction(autoCaptureRef.current),
        consecutiveFailures: autoCaptureRef.current.failStreak,
        sheetCarriedShare: mean(live.carried ?? []),
        ringFrameGapMs: {
          average: mean(live.ringFrameGapMs ?? []),
          p95: percentile(live.ringFrameGapMs ?? [], 95),
          max:
            (live.ringFrameGapMs ?? []).length > 0
              ? Math.max(...(live.ringFrameGapMs ?? []))
              : null,
        },
        ringAdvanceMs: {
          frames: (live.ringAdvanceMs ?? []).length,
          stillShare: mean(
            (live.ringAdvanceMs ?? []).map((ms) => (ms <= 0 ? 1 : 0)),
          ),
          average: mean(live.ringAdvanceMs ?? []),
          min:
            (live.ringAdvanceMs ?? []).length > 0
              ? Math.min(...(live.ringAdvanceMs ?? []))
              : null,
        },
        sampleWorkMs: {
          average: mean(live.sampleWorkMs ?? []),
          p95: percentile(live.sampleWorkMs ?? [], 95),
          max:
            (live.sampleWorkMs ?? []).length > 0
              ? Math.max(...(live.sampleWorkMs ?? []))
              : null,
        },
        hiResLook: {
          count: (live.hiResFound ?? []).length,
          foundShare: mean(live.hiResFound ?? []),
          msAverage: mean(live.hiResMs ?? []),
          msP95: percentile(live.hiResMs ?? [], 95),
        },
        placement: debugPlacement({
          fill: live.fill,
          readings: livePlacementRef.current,
          costMs: live.placementMs,
          nowMs: performance.now(),
        }),
      },
      experimentTag: experimentTagRef.current,
      capture: {
        method: capture.method,
        source: capture.source ?? captureSource(),
        stillWidth: capture.stillWidth,
        stillHeight: capture.stillHeight,
        stillKb: capture.stillKb,
        ringCompleteToFrozenMs: capture.ringCompleteToFrozenMs,
      },
      preview: {
        requested: alignment
          ? {
              width: alignment.requested.width.ideal,
              height: alignment.requested.height.ideal,
              aspectRatio: alignment.requested.aspectRatio.ideal,
            }
          : null,
        stillAspect: alignment?.stillAspect ?? null,
        stillAspectSource: alignment?.stillAspectSource ?? null,
        photoMax: alignment?.photoMax ?? null,
        previewAspect: alignment?.comparison.previewAspect ?? null,
        aspectDiff: alignment?.comparison.aspectDiff ?? null,
        fovMismatch: alignment?.comparison.fovMismatch ?? null,
        reapplied: alignment?.reapplied ?? null,
        settleTimedOut: settleTimedOutRef.current,
        orientationRetry: alignment?.orientationRetry ?? null,
      },
      attempts: attemptsRef.current,
    };
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const on = params.get("debug") === "1";
    debugOnRef.current = on;
    hintsDebugRef.current = on && params.get("hints") !== "0";
    photosDebugRef.current =
      debugPhotosAllowed && on && params.get("photos") === "1";
    setDebugOn(on);
    if (!on) return;
    setDebugSnapshot(buildDebugSnapshot());
    const timer = window.setInterval(
      () => setDebugSnapshot(buildDebugSnapshot()),
      400,
    );
    return () => window.clearInterval(timer);
  }, [buildDebugSnapshot, debugPhotosAllowed]);

  const exitToHome = useCallback(() => {
    stopStream();
    // Tester mode: the tester page decides where the close button goes, and
    // learns the reference in use (a give-up records it).
    if (testerRef.current) {
      testerRef.current.onExit(
        cardModeRef.current ? "card" : paperSizeRef.current,
      );
      return;
    }
    router.push("/");
  }, [stopStream, router]);

  // Only a phone in a secure context with getUserMedia can open a camera;
  // everywhere else the upload fallback is the whole screen.
  const cameraAvailable = () =>
    deviceFit === "phone" &&
    window.isSecureContext &&
    typeof navigator.mediaDevices?.getUserMedia === "function";
  const announceMode = (text: string) =>
    setModeAnnouncement((prev) => ({ n: prev.n + 1, text }));
  const startLengthStep = () => {
    restoreFocusRef.current = true;
    dismissTip();
    stopStream();
    noteCaptureOutcome("reset");
    setCamState({ kind: "noCamera" });
    setLengthStep(true);
  };
  const leaveLengthStep = () => {
    setLengthStep(false);
    // startLengthStep parked the camera state on "noCamera": restart the
    // camera only where one can open, else that fallback screen is right.
    if (cameraAvailable()) void startCamera();
  };
  const continueWithLength = () => {
    const value = parseUserLength(lengthValue);
    if (value === null) {
      setLengthError(userLengthRangeMessage(locale));
      return;
    }
    setLengthError("");
    setUserLengthMm(value);
    announceMode(easy.noPaperAnnounce(String(value)));
    leaveLengthStep();
  };
  const switchToPaper = () => {
    focusEntryAfterSwitchRef.current = true;
    setUserLengthMm(null);
    userLengthRef.current = null;
    resetLoopState();
    announceMode(easy.paperAnnounce);
  };
  // The failure sheet's edit-length button: the sheet closes first, so the
  // browser's focus restore cannot land after the heading takes focus.
  const editLengthFromFailure = () => {
    sheetDialogRef.current?.close();
    if (result.kind !== "none") revokeAfterFade(result.previewUrl);
    setResult({ kind: "none" });
    startLengthStep();
  };

  const cardCopy = cardReferenceCopy(locale);
  // The card's overlay, layout target and outline drawing: only while the
  // card path is in charge (not under a typed hand length, review item 1).
  const cardActive = cardPathActive({ cardMode, typedLengthMm: userLengthMm });
  liveDockShownRef.current =
    Boolean(liveChromeLeave.shown) && !liveChromeLeave.leaving && !lengthStep;
  const cardResult =
    (result.kind === "measured" || result.kind === "gateFailure") &&
    result.reference === "card";
  const referenceLabel = cardMode
    ? cardCopy.chip
    : PAPER_SIZE_LABELS[paperSize];
  const cueLabel = cardMode
    ? (cardHint ?? cardCopy.hintNoHand)
    : cue
      ? easyCueText(cue, { tapToFocus: focusSupport.tapToFocus, locale })
      : cameraCuesCopy(locale).pointAtPaper;
  // From the third failed frame capture in a row, the cue line says so instead
  // of its usual words (same slot, same live region); it is plain text, so
  // there is nothing to animate.
  const captureFailureLanguage = shouldShowCaptureFailureHint(captureFailures)
    ? locale
    : null;
  const captureFailureHint = captureFailureLanguage
    ? captureFailureHintText(captureFailureLanguage)
    : null;
  const hintText = hintUnderViewfinder(
    userLengthMm !== null
      ? ""
      : cardMode
        ? // Review G5: the card rule sits under the cue instead (not in
          // the dock, where it ran into the wrist label and the shutter).
          ""
        : easyHintText({
            cueCode: cue?.code ?? null,
            ringFraction,
            tapToFocus: focusSupport.tapToFocus,
            locale,
          }),
    captureFailures,
  );

  // Null while the typed-hand-length feature flag is off: every "no paper"
  // entry below renders only when this is non-null.
  // Tester mode: no typed length (its hand length would be the typed one).
  const noPaperLabel = tester
    ? null
    : noPaperEntryLabel(userLengthMm !== null, locale);
  const noPaperMode = userLengthMm !== null;

  // The grip and thickness pages, over the measured sheet or over the typed
  // hand size. A native modal, so it is also what makes the page behind inert;
  // it is built before the early return of the desktop screen below, which
  // shows it over the QR page.
  //
  // V3.2 motion pass #4: the dialog fades in and out (answer-pages.css), and
  // a change between the two pages slides the old one out and the new one in
  // (`swapAnswerPage`: forward to the left, back to the right). 返回 from the
  // thickness page, by the button or Esc, is such a change; 返回 from the grip
  // page leaves the dialog, which fades.
  const answersShownStep = answersLeave.shown;
  const backFromPage = () => {
    if (answers.step === "thickness") {
      // 返回 is off while the scan is being sent (backEnabled: !busy).
      if (submitBusy) return;
      swapAnswerPage(-1, backFromAnswers, stillOnPage("thickness"));
    } else backFromAnswers();
  };
  // While it fades out, a transparent layer over it takes the taps (e2e
  // round 2): none reaches the screen under it (LeaveShield.tsx).
  const answersDialog = answersShownStep ? (
    <>
      <dialog
        ref={answerDialogRef}
        className="answerDialog"
        aria-labelledby="answer-title"
        data-leaving={answersLeave.leaving ? "true" : undefined}
        inert={answersLeave.leaving}
        aria-hidden={answersLeave.leaving || undefined}
        onClose={(e) => {
          // Closed by the effect above to fade out (V3.2 motion pass #4): the
          // change that closed it has already been made.
          if (e.currentTarget.dataset.leaving === "true") return;
          // The browser closed it itself: a second Esc, or the Android back
          // gesture, with no tap in between is not cancelable, so onCancel
          // never gets to stop it. State and dialog must stay in step:
          // while the scan is being sent it opens again, otherwise it is a
          // 返回 (and the effect above opens the dialog again if the page
          // before it is a question page too). Applied at once: the dialog is
          // already gone from the screen, so there is nothing to slide.
          if (answers.step === "thickness" && submitBusy) {
            e.currentTarget.showModal();
            return;
          }
          backFromAnswers();
        }}
        onCancel={(e) => {
          // Escape is 返回, and does nothing while the scan is being sent.
          e.preventDefault();
          if (answersLeave.leaving) return;
          if (answers.step === "thickness" && submitBusy) return;
          backFromPage();
        }}
      >
        {/* V3.2 motion pass #4: the pages slide 24 px while they swap. This
          box clips that sideways (overflow-x: clip, not a scroller), so the
          dialog never gains a horizontal scroll from it; the page's height is
          not clipped (answer-pages.css). */}
        <div className="answerSwap">
          {answersShownStep === "grip" ? (
            <GripPage
              value={answers.grip}
              onChange={(grip) => dispatchAnswers({ type: "chooseGrip", grip })}
              onConfirm={() =>
                swapAnswerPage(
                  1,
                  () => dispatchAnswers({ type: "confirmGrip" }),
                  stillOnPage("grip"),
                )
              }
              onSkip={() =>
                swapAnswerPage(
                  1,
                  () => dispatchAnswers({ type: "skipGrip" }),
                  stillOnPage("grip"),
                )
              }
              onBack={backFromPage}
              required={manualMode}
            />
          ) : (
            <ThicknessPage
              value={answers.thickness}
              onChange={(thickness) => {
                clearSubmitError();
                dispatchAnswers({ type: "chooseThickness", thickness });
              }}
              onSubmit={() => sendScan(answers)}
              onSkip={() => {
                const next = answersReducer(answers, {
                  type: "skipThickness",
                });
                dispatchAnswers({ type: "skipThickness" });
                sendScan(next);
              }}
              onBack={backFromPage}
              busy={submitBusy}
              onRetake={manualMode ? editManualNumbers : retake}
              retakeLabel={
                manualMode ? manualEntryCopy(locale).editNumbers : undefined
              }
              errorText={
                manualMode
                  ? {
                      invalid: manualEntryCopy(locale).sendInvalid,
                      tooLarge: manualEntryCopy(locale).sendTooLarge,
                    }
                  : undefined
              }
              errorKind={
                submitState.kind === "error" ? submitState.errorKind : null
              }
              sampleNotice={sampleNotice}
            />
          )}
        </div>
      </dialog>
      {answersLeave.leaving && <LeaveShield target={answerDialogRef} />}
    </>
  ) : null;

  // The device is only known after mount. Until then show a neutral screen
  // rather than the dark camera UI, which a desktop or in-app browser would
  // see flash before its own entry screen replaces it.
  if (deviceFit === null && !demoMeasured)
    return (
      <main
        className="easyDevicePlaceholder"
        data-device-hint={deviceHint}
        aria-busy="true"
      >
        <h1 className="visuallyHidden">{easy.heading}</h1>
        <p className="visuallyHidden">{easy.loadingScanner}</p>
      </main>
    );

  if (
    (deviceFit === "desktop" || deviceFit === "in-app") &&
    result.kind === "none"
  )
    return (
      <>
        <DeviceEntry
          kind={deviceFit}
          url={pageUrl}
          onAction={(action) =>
            track("device_entry_action", {
              flow: "easy",
              kind: deviceFit,
              action,
            })
          }
          onFilePicked={
            testerChoosesReference ? onTesterDeviceFilePicked : onFilePicked
          }
          {...(tester?.privacyNotice
            ? { privacyNotice: tester.privacyNotice }
            : {})}
          {...(testerChoosesReference
            ? {
                reference: {
                  current: cardMode ? "card" : paperSize,
                  options: referenceChoices(CARD_REFERENCE_ENABLED),
                  labels: {
                    a4: cardCopy.menuA4,
                    letter: cardCopy.menuLetter,
                    card: cardCopy.menuCard,
                  },
                  title: cardCopy.menuTitle,
                  onSelect: selectReference,
                },
              }
            : {})}
          manual={
            deviceFit === "desktop" && !tester
              ? {
                  draft: manualDraftRef.current,
                  onDraftChange: keepManualDraft,
                  onUse: (values: ManualEntryValues) => {
                    track("device_entry_action", {
                      flow: "easy",
                      kind: "desktop",
                      action: "manual_use",
                    });
                    confirmManualValues(values);
                  },
                }
              : undefined
          }
        />
        {answersDialog}
      </>
    );

  // Derived values for the frozen photo: where it is drawn, and where it goes once measured.
  const photoForResult =
    result.kind !== "none" && photoInfo?.url === result.previewUrl
      ? photoInfo
      : null;
  const stillSize: Size | null =
    photoForResult?.still ??
    (result.kind !== "none" &&
    result.kind !== "processing" &&
    result.imageWidth > 0 &&
    result.imageHeight > 0
      ? { width: result.imageWidth, height: result.imageHeight }
      : null);
  const frozenLayout =
    result.kind !== "none" && stillSize && stageSize
      ? computeFrozenPhotoLayout({
          stage: stageSize,
          stream: photoForResult?.stream ?? null,
          still: stillSize,
        })
      : null;
  const resultOverlay =
    result.kind === "measured" || result.kind === "gateFailure"
      ? result.overlay
      : null;
  const { x: overlayToStill, y: overlayToStillY } = computeOverlayToStill(
    stillSize,
    resultOverlay,
  );
  // Once measured (or failed) the photo scales down and moves up, by a
  // transform, until nothing is under the bottom sheet.
  const measuredTransform =
    (result.kind === "measured" || result.kind === "gateFailure") &&
    frozenLayout &&
    stageSize &&
    sheetHeight !== null
      ? computeMeasuredTransform({
          stage: stageSize,
          focus: computeResultFocusRect({
            stage: stageSize,
            layout: frozenLayout,
            overlayToStill,
            overlayToStillY,
            overlay: resultOverlay,
            // The labels sit inside the paper; without a paper they hang off
            // the hand, which needs more room.
            labelAllowancePx: resultOverlay?.paperCorners?.length ? 20 : 48,
          }),
          sheetTop: stageSize.height - sheetHeight,
          barBottom: barBottom ?? undefined,
        })
      : null;
  const layerScale = measuredTransform?.scale ?? 1;
  const unitsPerPx = frozenLayout
    ? overlayUnitsPerPx(frozenLayout, overlayToStill, layerScale)
    : 1;
  // F15: no length is drawn on the photo before the frame is confirmed (the
  // adjustment screen is open over it). v3.4: nor before the card outline is
  // confirmed (review item 3; held back where the photo is drawn, below).
  const dimensions: readonly DimensionSpec[] | null =
    result.kind === "measured" && result.overlay.landmarksPx && !adjustOpen
      ? [
          {
            a: result.overlay.landmarksPx[0],
            b: result.overlay.landmarksPx[LANDMARK.middle[3]],
            label:
              "method" in result.submission.calibration &&
              result.submission.calibration.method === "user-length"
                ? easy.dimEntered(
                    String(result.submission.calibration.referenceMm),
                  )
                : easy.dimHand(
                    shownScanMeasurements(
                      result.measurements,
                      result.submission.calibration,
                    ).handLengthMm.toFixed(0),
                  ),
            side: 1,
          },
          {
            a: result.overlay.landmarksPx[LANDMARK.index[0]],
            b: result.overlay.landmarksPx[LANDMARK.pinky[0]],
            // landmark-raw-v3 (candidate, D1 = B): the engine-scale numbers.
            label: easy.dimPalm(
              shownScanMeasurements(
                result.measurements,
                result.submission.calibration,
              ).palmWidthMm.toFixed(0),
            ),
            side: 1,
          },
        ]
      : null;
  const problem =
    result.kind === "gateFailure"
      ? problemAreaFor(result.errors[0]?.code, result.overlay, 18 * unitsPerPx)
      : null;
  const guide = stageSize
    ? rectCorners(computeGuideRect(stageSize, paperAspect(paperSize)))
    : null;
  // The dots stay through processing on a camera photo (the paper is where
  // they are); an uploaded photo never had them.
  const showCorners =
    userLengthMm === null &&
    !cardMode &&
    stageSize !== null &&
    (result.kind === "none" || photoForResult?.stream != null);

  // Under reduced motion the photo does not slide: the moved picture fades in
  // over the unmoved one, which stays fully visible until it is covered, so
  // there is never a moment with the picture transparent.
  const crossFade =
    reducedMotion &&
    measuredTransform !== null &&
    (result.kind === "measured" || result.kind === "gateFailure");
  const moveStyle =
    measuredTransform && stageSize
      ? {
          // Scale about the middle of the stage (the layer itself has no
          // height: see .easyStageContent in the CSS).
          transformOrigin: `50% ${stageSize.height / 2}px`,
          transform: `translateY(${measuredTransform.translateY}px) scale(${measuredTransform.scale})`,
        }
      : undefined;
  // `measuredView` false draws the photo as it was while processing (nothing
  // drawn on it yet, at full size): the layer the moved one fades in over.
  const renderPhoto = (measuredView: boolean) =>
    result.kind !== "none" && frozenLayout && stillSize ? (
      <FrozenPhoto
        previewUrl={result.previewUrl}
        still={stillSize}
        layout={frozenLayout}
        phase={measuredView ? result.kind : "processing"}
        overlay={measuredView ? resultOverlay : null}
        overlayToStill={overlayToStill}
        overlayToStillY={overlayToStillY}
        layerScale={measuredView ? layerScale : 1}
        dimensions={measuredView && !cardCheckOpen ? dimensions : null}
        problem={measuredView ? problem : null}
        ariaLabel={noPaperMode ? easy.photoLabelNoPaper : easy.photoLabelPaper}
        // The card's outline only on a card result (review R4).
        outlineCorners={cardResult}
      />
    ) : null;
  // V3.2 motion pass #2: the photo as it is drawn now (where it is, how it is
  // scaled), kept for the fade-out after a retake.
  if (result.kind !== "none" && frozenLayout && stillSize)
    lastPhotoRef.current = { node: renderPhoto(true), style: moveStyle };

  return (
    <main
      className={`cameraViewfinder easyScanShell${showStage ? " easyScanStaged" : ""}`}
    >
      <h1 className="visuallyHidden">{easy.heading}</h1>
      <p
        className="visuallyHiddenLive"
        role="status"
        aria-live="polite"
        data-testid="mode-announcement"
      >
        {modeAnnouncement.text && (
          <span key={modeAnnouncement.n}>{modeAnnouncement.text}</span>
        )}
      </p>
      {showStage && (
        <div
          className="cameraFrame easyStage"
          ref={stageRef}
          data-phase={result.kind}
          onClick={onStageTap}
        >
          <div
            key="base"
            className={`easyStageContent${crossFade ? " leaving" : measuredTransform ? " moved" : ""}`}
            style={crossFade ? undefined : moveStyle}
          >
            {result.kind === "none" ? (
              <video
                ref={videoRef}
                className={`cameraVideo${videoReady ? " ready" : ""}`}
                muted
                playsInline
                autoPlay
                onPlaying={() => setVideoReady(true)}
              />
            ) : (
              renderPhoto(!crossFade)
            )}
            {cardActive && result.kind === "none" && stageSize && (
              <CardGuideOverlay
                // The live loop's drawing once it has one; the static layout
                // before that and under the tour (review item 14).
                shapes={
                  cardShapes.length > 0 && !tipOpen
                    ? cardShapes
                    : cardStaticShapes(handChip.hand, stageSize)
                }
                labelFloorPx={dockTopPx}
                // Review T2: a label the tour's spotlight would cut is left out.
                labelCutoffPx={tourView?.holeBottom ?? null}
                width={stageSize.width}
                height={stageSize.height}
                copy={cardCopy}
              />
            )}
            {cardActive && result.kind === "none" && stageSize && (
              // The scan tour's spotlight target for the card layout: the
              // hand brackets and the card slot together (invisible).
              <div
                data-tour="card-layout"
                aria-hidden="true"
                style={(() => {
                  const r = cardLayoutRect(handChip.hand);
                  return {
                    position: "absolute",
                    left: r.x * stageSize.width,
                    top: r.y * stageSize.height,
                    width: r.width * stageSize.width,
                    height: r.height * stageSize.height,
                    pointerEvents: "none",
                  };
                })()}
              />
            )}
            {showCorners && guide && (
              <div className="cameraOverlay">
                <LiveEasyCorners
                  store={cornerStore}
                  guide={guide}
                  hidden={
                    (result.kind === "measured" ||
                      result.kind === "gateFailure") &&
                    !crossFade
                  }
                />
              </div>
            )}
          </div>
          {crossFade && (
            <div
              key="moved"
              className="easyStageContent moved"
              style={moveStyle}
            >
              {renderPhoto(true)}
            </div>
          )}
          {/* V3.2 motion pass #2: after a retake the photo does not vanish. It
              stays where it was (scaled and moved as the sheet left it) and
              fades out (--motion-base) over the live picture, which fades in
              under it as soon as the camera plays. Decoration only: hidden
              from assistive technology and from the pointer. */}
          {result.kind === "none" &&
            photoLeave.leaving &&
            lastPhotoRef.current && (
              <div
                key="photoLeaving"
                className="easyStageContent easyPhotoLeaving"
                style={lastPhotoRef.current.style}
                aria-hidden="true"
                data-testid="easy-photo-leaving"
              >
                {lastPhotoRef.current.node}
              </div>
            )}
          {result.kind === "processing" && <div className="easyStageDim" />}
          {result.kind === "processing" && !reducedMotion && (
            <div className="easyScanLine" data-testid="easy-scan-line" />
          )}
          {flashKey > 0 && !reducedMotion && (
            <div
              key={flashKey}
              className="easyFlash"
              data-testid="easy-flash"
            />
          )}
          {reticle && (
            <div
              key={reticle.n}
              className="easyReticle"
              data-testid="focus-reticle"
              aria-hidden="true"
              style={{
                transform: `translate3d(${reticle.x - 44}px, ${reticle.y - 44}px, 0)`,
              }}
            >
              <span className="easyReticleBox" />
            </div>
          )}
        </div>
      )}
      <div className="cameraTopBar" ref={topBarRef} inert={lengthStep}>
        {tester?.exitLabel ? (
          // Tester mode: the close button says what it does (這次放棄).
          <button
            type="button"
            className="cameraCloseButton cameraCloseButtonText"
            data-testid="tester-give-up"
            onClick={exitToHome}
          >
            {tester.exitLabel}
          </button>
        ) : (
          <button
            type="button"
            className="cameraCloseButton"
            aria-label={easy.closeCamera}
            onClick={exitToHome}
          >
            ×
          </button>
        )}
        <div className="easyScanTopRight">
          <button
            type="button"
            className="easyHelpButton"
            data-tour="help"
            ref={helpTriggerRef}
            aria-label={easy.showTip}
            onClick={openTip}
          >
            <HelpCircleIcon width={20} height={20} />
          </button>
          <HandToggle
            state={handChip}
            onClick={toggleHand}
            disabled={!canToggleHandChip(result.kind)}
          />
        </div>
      </div>
      {/* After the top bar, so where a card is laid out in flow (refused or
          no camera) the notice joins that flow above it. */}
      <DetectorProgress inert={lengthStep} />

      {/* V3.2 motion pass #5: the step fades in and out (--motion-base); while
          it fades out it is inert, and the camera screen under it is already
          usable. */}
      {lengthLeave.shown && (
        <section
          ref={lengthStepRef}
          className="easyLengthStep"
          aria-labelledby="easy-length-title"
          data-leaving={lengthLeave.leaving ? "true" : undefined}
          inert={lengthLeave.leaving}
          aria-hidden={lengthLeave.leaving || undefined}
        >
          <button
            type="button"
            className="easyLengthBack"
            onClick={leaveLengthStep}
          >
            {cameraAvailable() ? easy.backToCamera : easy.backToUpload}
          </button>
          <svg
            className="easyHandDrawing"
            viewBox="0 0 240 290"
            role="img"
            aria-label={easy.handDrawingLabel}
          >
            <path
              d="M76 261 C71 233 54 216 44 195 L23 151 Q17 135 27 131 Q36 128 44 144 L61 171 L52 89 Q50 75 60 73 Q70 72 73 87 L81 147 L78 46 Q78 31 89 31 Q100 32 100 47 L103 139 L108 28 Q110 15 121 17 Q131 19 130 33 L127 139 L141 53 Q144 40 155 43 Q165 46 161 59 L148 155 Q171 136 184 141 Q199 148 186 161 L166 184 Q151 202 149 232 L150 261 Z"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              className="easyHandDrawingMeasure"
              d="M75 247 Q110 240 150 247 M202 22 V247 M194 22 H210 M194 247 H210"
              fill="none"
              strokeWidth="2"
            />
          </svg>
          <h2 id="easy-length-title" ref={lengthHeadingRef} tabIndex={-1}>
            {easy.lengthHeading}
          </h2>
          <p>{easy.lengthSub}</p>
          <form
            className="easyLengthForm"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              continueWithLength();
            }}
          >
            <label htmlFor="easy-hand-length">{easy.lengthFieldLabel}</label>
            <input
              id="easy-hand-length"
              type="number"
              inputMode="decimal"
              enterKeyHint="go"
              min={USER_LENGTH_RANGE_MM.min}
              max={USER_LENGTH_RANGE_MM.max}
              step="any"
              placeholder={easy.lengthPlaceholder}
              value={lengthValue}
              aria-invalid={Boolean(lengthError)}
              aria-describedby={
                lengthError
                  ? "easy-length-hint easy-length-error"
                  : "easy-length-hint"
              }
              onChange={(e) => {
                setLengthValue(e.target.value);
                setLengthError("");
              }}
            />
            <p id="easy-length-hint" className="easyLengthHint">
              {easy.lengthHint(
                USER_LENGTH_RANGE_MM.min,
                USER_LENGTH_RANGE_MM.max,
              )}
            </p>
            {lengthError && (
              <p id="easy-length-error" role="alert">
                {lengthError}
              </p>
            )}
            <button type="submit" className="primaryButton">
              {easy.lengthContinue}
            </button>
          </form>
        </section>
      )}
      {lengthLeave.leaving && <LeaveShield target={lengthStepRef} />}
      {!lengthStep &&
        camState.kind === "streamEnded" &&
        result.kind === "none" && (
          <div className="cameraResumeCard">
            <p>{common.cameraTurnedOff}</p>
            <button
              type="button"
              className="cameraResumeButton"
              onClick={() => void startCamera()}
            >
              {common.cameraTapToResume}
            </button>
          </div>
        )}

      {!lengthStep &&
        camState.kind === "cameraError" &&
        result.kind === "none" && (
          <div className="cameraErrorCard" role="alert">
            <p>
              {camState.blocked ? common.cameraBlocked : common.cameraCantOpen}
            </p>
            <p>{common.cameraToUse}</p>
            <ol>
              <li>{common.cameraStepSettings}</li>
              <li>{common.cameraStepAllow}</li>
              <li>{common.cameraStepReloadEasy}</li>
            </ol>
            <p>{common.cameraOrUpload}</p>
            <label
              className="easyUploadFallbackButton"
              htmlFor="easy-scan-upload"
              onPointerDown={() => {
                uploadFromReferenceScreenRef.current = false;
              }}
              onClick={() => {
                uploadFromReferenceScreenRef.current = false;
              }}
            >
              {common.uploadInstead}
            </label>
          </div>
        )}

      {!lengthStep &&
        camState.kind === "noCamera" &&
        result.kind === "none" && (
          <div className="easyScanNoCamera">
            <p>{noPaperMode ? easy.uploadLineNoPaper : easy.uploadLinePaper}</p>
            <label
              className="easyUploadFallbackButton"
              htmlFor="easy-scan-upload"
              onPointerDown={() => {
                uploadFromReferenceScreenRef.current = false;
              }}
              onClick={() => {
                uploadFromReferenceScreenRef.current = false;
              }}
            >
              {common.uploadPhoto}
            </label>
            {noPaperLabel && (
              <button
                type="button"
                className="easyNoPaperLink"
                ref={noPaperEntryRef}
                onClick={startLengthStep}
              >
                {noPaperLabel}
              </button>
            )}
            {noPaperLabel && noPaperMode && (
              <button
                type="button"
                className="easyNoPaperLink"
                onClick={switchToPaper}
              >
                {easy.usePaperInstead}
              </button>
            )}
          </div>
        )}

      {/* Where the camera cannot be used (permission refused, no camera, the
          stream ended), typing the hand size is the way on, and these are the
          people who need it most: the same strip as on the live camera, at
          the same edge. */}
      {!lengthStep &&
        deviceFit === "phone" &&
        !tipOpen &&
        result.kind === "none" &&
        (camState.kind === "streamEnded" ||
          camState.kind === "cameraError" ||
          camState.kind === "noCamera") && (
          <div className="easyManualDock">
            {!tester && (
              <ManualEntryHandle
                ref={manualHandleRef}
                onOpen={openManualSheet}
              />
            )}
          </div>
        )}

      {/* V3.2 motion pass #3: the cue and the dock come in (--motion-base) and
          go (--motion-fast) with a fade and a short slide, the cue from the
          top, the dock from the bottom. While they go they are inert and hand
          their refs on (the handle and the "no paper" entry of another screen
          may take them in the same commit). */}
      {liveChromeLeave.shown && (
        <>
          <div
            className="cameraCueWrap"
            // Review H1: card mode stacks the card rule and the level-hint
            // button under the cue (a column); paper keeps main's row.
            data-card={cardActive && !tipOpen ? "true" : undefined}
            data-hand={cardActive && !tipOpen ? handChip.hand : undefined}
            data-leaving={liveChromeLeave.leaving ? "true" : undefined}
            inert={liveChromeLeave.leaving}
            aria-hidden={liveChromeLeave.leaving || undefined}
          >
            <div
              className={`cameraCue${cue?.allPass && !captureFailureHint ? " perfect" : ""}${cue && !captureFailureHint && isPlacementCueCode(cue.code) ? " cameraCueSoftHint" : ""}`}
              aria-live="polite"
              data-testid="camera-cue"
              // Review T2(b): under the tour the live cue shows only on the
              // cue step (it piled up with the card step's spotlight).
              data-tour-hidden={
                tourCueHidden(tourView?.stepId, tourView !== null)
                  ? "true"
                  : undefined
              }
              data-tour="cue"
              data-capture-failure={captureFailureHint ? "true" : undefined}
            >
              {captureFailureHint ? (
                captureFailureHint
              ) : userLengthMm !== null ? (
                cameraCuesCopy(locale).handFlat
              ) : cardMode ? (
                cueLabel
              ) : cue?.allPass ? (
                <>
                  <CheckIcon width={16} height={16} /> {cueLabel}
                </>
              ) : (
                cueLabel
              )}
            </div>
            {cardActive && !tipOpen && (
              // Review K1/K3: one row under the cue, above the card slot: the
              // short card rule on the hand's side (only until a hand is in
              // the frame), the level-hint button on the card side (only when
              // needed). The full rule stays in the tour and the tips.
              <div className="easyCardRow">
                {cardRuleLineShown(cardHint, cardCopy) && (
                  <p className="easyCardRule" data-testid="card-rule">
                    {cardCopy.cardRuleShort}
                  </p>
                )}
                {cardActive && deviceTilt.state === "needs-permission" && (
                  // iOS asks for the motion sensor only from a tap; card mode
                  // restored from storage had none (review n2). Optional:
                  // card mode works without the level hint.
                  <button
                    type="button"
                    className="easyTiltPermission"
                    onClick={() => void deviceTilt.request()}
                  >
                    {cardCopy.tiltPermission}
                  </button>
                )}
              </div>
            )}
          </div>
          {!liveChromeLeave.leaving && (
            <p className="visuallyHiddenLive" aria-live="polite">
              {announced}
            </p>
          )}
          <div
            ref={dockRef}
            className="easyBottomDock easyBottomDock-withHandle"
            data-leaving={liveChromeLeave.leaving ? "true" : undefined}
            inert={liveChromeLeave.leaving}
            aria-hidden={liveChromeLeave.leaving || undefined}
          >
            {hintText && (
              <p className="easyHint" data-testid="easy-hint">
                {hintText}
              </p>
            )}
            <div className="easyBottomRow">
              {tester?.reference ? (
                // Tester mode (flow v1): the declared reference, not a menu.
                <span
                  className="easyLengthChip"
                  data-testid="tester-reference-chip"
                >
                  {referenceLabel}
                </span>
              ) : userLengthMm === null && CARD_REFERENCE_ENABLED ? (
                // Card flag on: a menu of A4 / Letter / 卡片 (review items
                // 5+6), locked while a shot is measured (item 13).
                <ReferenceMenu
                  current={cardMode ? "card" : paperSize}
                  label={referenceLabel}
                  copy={cardCopy}
                  disabled={shutterMeasuring || capturingUi}
                  onSelect={selectReference}
                />
              ) : userLengthMm === null ? (
                // Card flag off: main's A4 ↔ Letter toggle.
                <button
                  type="button"
                  className="easyPaperToggle"
                  data-tour="reference-chip"
                  onClick={() => changePaperSize()}
                >
                  {referenceLabel}
                </button>
              ) : (
                <span className="easyLengthChip">
                  {easy.lengthChip(String(userLengthMm))}
                </span>
              )}
              <button
                type="button"
                className="cameraShutter"
                ref={shutterRef}
                data-tour="shutter"
                aria-label={common.takePhoto}
                onClick={() => void captureNow()}
              >
                <div className="cameraShutterInner" />
                {userLengthMm === null && (
                  <svg className="cameraShutterRing" viewBox="0 0 96 96">
                    <circle
                      cx="48"
                      cy="48"
                      r={40}
                      ref={drawRingCircle}
                      strokeDasharray={RING_CIRCUMFERENCE}
                    />
                  </svg>
                )}
              </button>
              <label
                className="easyUploadIconButton"
                htmlFor="easy-scan-upload"
                onPointerDown={() => {
                  uploadFromReferenceScreenRef.current = true;
                }}
                onClick={() => {
                  uploadFromReferenceScreenRef.current = true;
                }}
              >
                <span className="visuallyHidden">{common.uploadInstead}</span>
                <svg
                  viewBox="0 0 24 24"
                  width="22"
                  height="22"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path
                    d="M4 16.5V18a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1.5M8 8l4-4 4 4M12 4v12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </label>
            </div>
            {noPaperLabel && (
              <div className="easyNoPaperRow">
                <button
                  type="button"
                  className="easyNoPaperLink"
                  ref={liveChromeLeave.leaving ? undefined : noPaperEntryRef}
                  onClick={startLengthStep}
                >
                  {/* Review G9: card mode says "no card" (paper unchanged). */}
                  {cardActive ? cardCopy.noCardEntry : noPaperLabel}
                </button>
                {noPaperMode && (
                  <button
                    type="button"
                    className="easyNoPaperLink"
                    onClick={switchToPaper}
                  >
                    {easy.usePaperInstead}
                  </button>
                )}
              </div>
            )}
            {/* Typing the hand size instead (manual entry, candidate): a strip
                  at the very bottom of the camera screen. It is only here
                  while the camera is, not over a finished measurement, and
                  not under the first-run tip (a modal over the same edge). */}
            {!tipOpen && !tester && (
              <ManualEntryHandle
                ref={liveChromeLeave.leaving ? undefined : manualHandleRef}
                onOpen={openManualSheet}
              />
            )}
          </div>
          {liveChromeLeave.leaving && <LeaveShield target={dockRef} />}
        </>
      )}

      <input
        id="easy-scan-upload"
        ref={attachFileInput}
        type="file"
        accept="image/*"
        onChange={onFilePicked}
        // Review F3: the input itself activated (a label click reaches it
        // too): the live dock's upload when the dock is on screen.
        onClick={() => {
          uploadFromReferenceScreenRef.current = liveDockShownRef.current;
        }}
        className="visuallyHidden"
        inert={lengthStep}
        // Matches the visible label of whichever upload control is on screen
        // ("Upload a photo" on the no-camera screen, "Upload a photo instead"
        // beside a camera), and stays right in the states with none.
        aria-label={
          camState.kind === "noCamera"
            ? common.uploadPhoto
            : common.uploadInstead
        }
      />

      {/* V3.2 motion pass #19: in and out with a short fade (--motion-fast).
          Leaving, it is inert: out of the accessibility tree at once, as its
          unmount took it before. */}
      {measuringLeave.shown && (
        <p
          ref={pillRef}
          className="easyProcessingPill"
          role="status"
          aria-live="polite"
          data-testid="easy-measuring"
          data-leaving={measuringLeave.leaving ? "true" : undefined}
          inert={measuringLeave.leaving}
          aria-hidden={measuringLeave.leaving || undefined}
        >
          {easy.measuring}
        </p>
      )}
      {measuringLeave.leaving && <LeaveShield target={pillRef} />}

      {/* v3.4 card mode (candidate): before the numbers, the person checks
          the outline drawn on the photo frames the card they placed. */}
      {cardCheckOpen && (
        // Review R5: a modal <dialog> like the other result sheets (opened
        // with showModal, focus on 有, Esc = 沒有，重拍); the photo stays
        // visible behind it.
        <dialog
          ref={cardCheckDialogRef}
          className="easySheet easyResultSheet easyCardCheck"
          aria-labelledby="easy-card-check-title"
          data-testid="card-check"
          onCancel={(e) => {
            e.preventDefault();
            retake();
          }}
          // Review F5: closed without an answer (the browser closed it), the
          // photo must not stay with no buttons: a retake.
          onClose={() => {
            if (cardCheckUnanswered(resultRef.current)) retake();
          }}
        >
          <p className="easySheetTitle" id="easy-card-check-title">
            {cardCopy.confirmQuestion}
          </p>
          <div className="easySheetActions easyStickyActions">
            <button
              type="button"
              className="easyTryAgainButton easyAdjustFrameButton"
              data-testid="card-check-no"
              onClick={retake}
            >
              {cardCopy.confirmNo}
            </button>
            <div className="easySeeMatches">
              <button
                type="button"
                className="primaryButton"
                ref={cardCheckYesRef}
                data-testid="card-check-yes"
                onClick={() =>
                  setResult((prev) =>
                    prev.kind === "measured" && prev.cardCheck
                      ? { ...prev, cardCheck: undefined }
                      : prev,
                  )
                }
              >
                {cardCopy.confirmYes}
              </button>
            </div>
          </div>
        </dialog>
      )}
      {/* V3.2 motion pass #1: drawn from `sheetResult`, the result it showed,
          so it keeps its content while it slides down after a retake. */}
      {sheetResult && (
        <dialog
          ref={sheetDialogRef}
          className="easySheet easyResultSheet"
          // Not a stop of its own: a scrolling dialog is otherwise a focusable
          // scroller, and Tab after the last button landed on the dialog.
          tabIndex={-1}
          aria-label={
            sheetResult.kind === "measured"
              ? common.handMeasured
              : common.retakeNeeded
          }
          data-leaving={sheetLeave.leaving ? "true" : undefined}
          inert={sheetLeave.leaving}
          aria-hidden={sheetLeave.leaving || undefined}
          onCancel={(e) => {
            e.preventDefault();
            if (sheetLeave.leaving) return;
            retake();
          }}
        >
          {sheetResult.kind === "measured" ? (
            <>
              {/* V3.3 WP3b (candidate): the post-shot banner, at most one,
                  at the top of this sheet (SoftHintBannerView.tsx). */}
              {softHintLeave.shown && (
                <SoftHintBanner
                  key={softHintLeave.shown.at}
                  text={softHintBannerText(softHintLeave.shown.code, locale)}
                  dismissLabel={cameraCuesCopy(locale).softHint.dismiss}
                  leaving={softHintLeave.leaving}
                  onDismiss={() => {
                    const shown = softHintLeave.shown;
                    if (!shown) return;
                    setSoftHintClosedAt(shown.at);
                    noteSoftHintOutcome(shown.at, { dismissed: true });
                  }}
                />
              )}
              <p className="easySheetTitle" ref={sheetTitleRef} tabIndex={-1}>
                <CheckIcon width={20} height={20} /> {common.handMeasured}
              </p>
              <p className="easySheetNumbers" data-testid="easy-sheet-numbers">
                {measuredSheetNumbers(
                  sheetResult.measurements,
                  sheetResult.submission.calibration,
                  locale,
                )}
              </p>
              {/* Error photos (candidate 未拍板): 「數字看起來不對？」, from the
                  lazy chunk (flag off: never loaded, nothing here). */}
              {errorPhotoAction}
              {/* F15 (candidate): only the title, the numbers, retake and
                  continue (and Debug with ?debug=1). "Still being
                  validated" and "adjusted by hand" are said on the results
                  page. */}
              {"method" in sheetResult.submission.calibration &&
                sheetResult.submission.calibration.method === "user-length" && (
                  <div className="easyLengthDisclosure">
                    <p>
                      {easy.disclosureBased(
                        String(sheetResult.submission.calibration.referenceMm),
                      )}
                    </p>
                    <p>{easy.disclosureNoPaper}</p>
                  </div>
                )}
              <div className="easySheetActions easyStickyActions">
                <button
                  type="button"
                  className="easyRetakeButton"
                  aria-label={common.retakePhoto}
                  onClick={retake}
                >
                  <svg
                    viewBox="0 0 24 24"
                    width="20"
                    height="20"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <path
                      d="M4 12a8 8 0 1 1 2.5 5.8M4 12V7M4 12h5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
                <div className="easySeeMatches">
                  <button
                    type="button"
                    className="primaryButton"
                    ref={continueRef}
                    data-testid="answers-continue-button"
                    onClick={() => {
                      // Tester mode: the result goes to the tester page,
                      // never to the question pages or /api/scans.
                      if (tester) {
                        const file = fileRef.current;
                        tester.onMeasured({
                          measurements: sheetResult.measurements,
                          submission: sheetResult.submission,
                          captureMode:
                            captureInfoRef.current?.method === "upload"
                              ? "upload"
                              : "camera",
                          photo: file
                            ? {
                                file,
                                overlay: sheetResult.overlay,
                                mode:
                                  sheetResult.reference === "card"
                                    ? "card"
                                    : "paper",
                              }
                            : null,
                        });
                        return;
                      }
                      // V3.3 WP3b: going on after a banner (no-op without one).
                      if (sheetResult.softHint)
                        noteSoftHintOutcome(sheetResult.softHint.at, {
                          after: "continue",
                        });
                      dispatchAnswers({ type: "open" });
                    }}
                  >
                    {scanAnswersCopy(locale).sheetContinue}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <>
              <p
                className="easySheetTitle easySheetTitleError"
                ref={sheetTitleRef}
                tabIndex={-1}
              >
                {common.retakeNeeded}
              </p>
              <p className="easySheetErrorMessage" role="alert">
                {sheetResult.errors[0]
                  ? issueText(sheetResult.errors[0], locale)
                  : ""}
              </p>
              {sheetResult.errors[0]?.code === "HANDEDNESS_MISMATCH" && (
                <HandToggle state={handChip} onClick={toggleHand} inSheet />
              )}
              <div className="easyStickyActions">
                <button
                  type="button"
                  className="primaryButton easyTryAgainButton"
                  ref={tryAgainRef}
                  onClick={retake}
                >
                  {common.tryAgain}
                </button>
                {/* The secondary way on after a paper failure, or after a frame
                    placed by hand was turned back (V3.2 F2, F7, candidate):
                    retaking stays the main one. */}
                {adjustEntryFor(sheetResult) === "rescue" && (
                  <button
                    type="button"
                    className="easyAdjustFrameButton"
                    ref={adjustButtonRef}
                    data-testid="adjust-frame-entry"
                    onClick={openAdjust}
                  >
                    {paperAdjustCopy(locale).entry}
                  </button>
                )}
                {noPaperLabel &&
                  failureOffersLengthEdit(
                    noPaperMode,
                    sheetResult.errors[0]?.code,
                  ) && (
                    <button
                      type="button"
                      className="easyEditLengthButton"
                      onClick={editLengthFromFailure}
                    >
                      {noPaperLabel}
                    </button>
                  )}
                {/* Error photos (candidate 未拍板): offered only where the
                    analysis found something on the photo (offer.ts), from
                    the lazy chunk (flag off: never loaded, nothing here). */}
                {errorPhotoAction}
              </div>
            </>
          )}
          {/* A modal sheet makes the rest of the page inert, so the debug
              numbers (and their copy button) are also reachable from here. */}
          {debugOn && debugSnapshot && (
            <details className="easyDebugDetails">
              <summary>Debug</summary>
              <ScanDebugPanel
                snapshot={debugSnapshot}
                experimentTag={experimentTag}
                onExperimentTag={setExperimentTag}
              />
            </details>
          )}
        </dialog>
      )}
      {sheetLeave.leaving && <LeaveShield target={sheetDialogRef} />}

      {/* V3.2 motion pass #22: drawn from the props it had (`adjustLeave`),
          so a cancel or a confirm fades it out over what comes back. */}
      {adjustLeave.shown && (
        <PaperAdjust
          key={adjustLeave.shown.key}
          entry={adjustLeave.shown.entry}
          overlay={adjustLeave.shown.overlay}
          previous={adjustLeave.shown.previous}
          leave={adjustLeave.shown.leave}
          paperSize={adjustLeave.shown.paperSize}
          previewUrl={adjustLeave.shown.previewUrl}
          locale={locale}
          onCancel={cancelAdjust}
          onConfirm={confirmAdjust}
          leaving={adjustLeave.leaving}
        />
      )}

      {manualSheetOpen && (
        <ManualEntrySheet
          presentation="sheet"
          returnFocusTo={manualHandleRef}
          initialDraft={manualDraftRef.current}
          onDraftChange={keepManualDraft}
          onCancel={() => setManualSheetOpen(false)}
          onUse={confirmManualValues}
        />
      )}
      {answersDialog}

      {/* V3.2 motion pass #21: the tip closes at once (focus goes back as
          before) and slides down, still painted; its dimmed backdrop belongs
          to the open dialog only, so a scrim of the same colour takes its
          place and fades out with it. */}
      {tipOpen && deviceFit === "phone" && !lengthStep && tourScreen && (
        <ScanTour
          trigger={tipTrigger}
          reference={cardMode ? "card" : paperSize}
          cardModeAvailable={CARD_REFERENCE_ENABLED}
          noPaperEntry={noPaperLabel !== null}
          onReferenceChange={selectReference}
          {...(tester?.reference ? { referenceLocked: true } : {})}
          {...(tester?.privacyNotice
            ? { finePrint: tester.privacyNotice }
            : {})}
          resolvePaperFrame={() =>
            guideRectInViewport(
              stageRef.current?.getBoundingClientRect(),
              guide,
            )
          }
          hand={handChip.hand}
          onClose={closeTour}
          onView={setTourView}
        />
      )}
      {tipLeave.leaving && <div className="easyTipScrim" aria-hidden="true" />}
      <dialog
        ref={tipDialogRef}
        className="easySheet easyTipSheet"
        tabIndex={-1}
        aria-label={noPaperMode ? easy.tipTitleNoPaper : easy.tipTitlePaper}
        data-leaving={tipLeave.leaving ? "true" : undefined}
        inert={tipLeave.leaving}
        aria-hidden={tipLeave.leaving || undefined}
        {...tipBlankTap}
        onPointerDownCapture={() => setTipSheetTouched(true)}
        onKeyDownCapture={() => setTipSheetTouched(true)}
        onCancel={(e) => {
          e.preventDefault();
          dismissTip();
        }}
      >
        <p className="easySheetTitle">
          {noPaperMode ? easy.tipTitleNoPaper : easy.tipTitlePaper}
        </p>
        <ul className="easyTipList">
          {noPaperMode ? (
            <>
              <li>
                <span aria-hidden="true">🟫</span> {easy.tipSurface}
              </li>
              <li>
                <HandIcon width={18} height={18} /> {easy.tipHandFlat}
              </li>
              <li>
                <span aria-hidden="true">📱</span> {easy.tipPhoneNoPaper}
              </li>
            </>
          ) : (
            <>
              <li>
                <span aria-hidden="true">📄</span>{" "}
                {cardActive
                  ? cardCopy.cardRule
                  : easy.tipPaperOnTable(PAPER_SIZE_LABELS[paperSize])}
              </li>
              <li>
                <HandIcon width={18} height={18} /> {easy.tipHandFlat}
              </li>
              <li>
                <span aria-hidden="true">📱</span> {easy.tipPhonePaper}
              </li>
            </>
          )}
        </ul>
        <button
          type="button"
          className="primaryButton easyTipGotIt"
          ref={gotItRef}
          onClick={dismissTip}
        >
          {easy.tipGotIt}
        </button>
        {noPaperLabel && (
          <button
            type="button"
            className="easyTipNoPaper"
            onClick={startLengthStep}
          >
            {noPaperLabel}
          </button>
        )}
        {noPaperLabel && noPaperMode && (
          <button
            type="button"
            className="easyTipNoPaper"
            onClick={() => {
              dismissTip();
              switchToPaper();
            }}
          >
            {easy.usePaperInstead}
          </button>
        )}
        <p className="easyTipFinePrint">
          {easy.tipFinePrint(
            tester?.privacyNotice ?? common.privacyAndCameraStays,
          )}
        </p>
      </dialog>
      {debugOn &&
        debugSnapshot &&
        result.kind !== "measured" &&
        result.kind !== "gateFailure" && (
          <ScanDebugPanel
            snapshot={debugSnapshot}
            experimentTag={experimentTag}
            onExperimentTag={setExperimentTag}
          />
        )}
    </main>
  );
}
