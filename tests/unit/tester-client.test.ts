/**
 * The tester page's pure parts (candidate; contract src/lib/contracts/tester.ts):
 * the contract's refinements, the tape form, the record builder, the phone
 * model filter, and the Taipei day arithmetic the purge counts with.
 */
import { describe, expect, it, vi } from "vitest";
import {
  TESTER_CODE_ALPHABET,
  TESTER_PAGE_PATH,
  TESTER_PHOTO_RETENTION_DAYS,
  participantOf,
  testerAnonIdSchema,
  testerCodeSchema,
  testerParticipantSchema,
  TESTER_CONSENT_V2,
  TESTER_CONSENT_V3,
  testerRecordSchema,
} from "../../src/lib/contracts/tester";
import { newAnonId } from "../../src/client/tester/send";
import {
  buildTesterRecord,
  giveUpCaptureMode,
  handMatches,
  referenceOf,
} from "../../src/client/tester/record";
import { TESTER_CONTACT_EMAIL, testerCopy } from "../../src/lib/tester/copy";
import { buildTourSteps } from "../../src/client/camera/tour/tourModel";
import {
  ANALYTICS_MUTED_PATHS,
  analyticsMutedPath,
} from "../../src/client/analytics/mutedPaths";
import {
  EMPTY_TAPE,
  buildTape,
  draftOf,
  errorsStillShown,
  formatDiffMm,
  looksSwapped,
  parseTapeMm,
  tapeAverage,
  type TapeDraft,
} from "../../src/client/tester/tape";
import {
  detectPhoneModel,
  genericPhoneModel,
  phoneModelAllowed,
} from "../../src/lib/tester/phoneModel";
import { addDays, taipeiDay } from "../../src/server/tester/day";
import { testerPhotoCutoffDay } from "../../src/server/tester/purge";
import { RECORD } from "./fixtures/tester-record";

describe("tester contract", () => {
  it("takes a flow v2 record: consent v3, one reading each, no surface or lighting", () => {
    const { surface: _s, lighting: _l, ...rest } = RECORD;
    void _s;
    void _l;
    const v2: unknown = {
      ...rest,
      consent: TESTER_CONSENT_V3,
      tape: {
        hand: "right",
        handLength: { a: { first: 188.5 } },
        palmWidth: { a: { first: 84 } },
      },
    };
    expect(testerRecordSchema.safeParse(v2).success).toBe(true);
  });

  it("still takes flow v1's consent version and refuses any other", () => {
    expect(
      testerRecordSchema.safeParse({ ...RECORD, consent: TESTER_CONSENT_V2 })
        .success,
    ).toBe(true);
    expect(
      testerRecordSchema.safeParse({
        ...RECORD,
        consent: "tester-consent-v1-draft",
      }).success,
    ).toBe(false);
  });

  it("accepts the reference record", () => {
    expect(testerRecordSchema.safeParse(RECORD).success).toBe(true);
  });

  it("measured is present exactly when the tester did not give up", () => {
    expect(
      testerRecordSchema.safeParse({ ...RECORD, gaveUp: true }).success,
    ).toBe(false);
    const { measured: _m, photo: _p, ...noMeasure } = RECORD;
    void _m;
    void _p;
    expect(testerRecordSchema.safeParse(noMeasure).success).toBe(false);
    expect(
      testerRecordSchema.safeParse({ ...noMeasure, gaveUp: true }).success,
    ).toBe(true);
  });

  it("cardType is optional for a card (flow v2) and only for a card", () => {
    expect(
      testerRecordSchema.safeParse({ ...RECORD, reference: "card" }).success,
    ).toBe(true);
    expect(
      testerRecordSchema.safeParse({
        ...RECORD,
        reference: "card",
        cardType: "transit",
      }).success,
    ).toBe(true);
    expect(
      testerRecordSchema.safeParse({ ...RECORD, cardType: "transit" }).success,
    ).toBe(false);
  });

  it("firstTryOk means one attempt that measured", () => {
    expect(
      testerRecordSchema.safeParse({ ...RECORD, attempts: 1, firstTryOk: true })
        .success,
    ).toBe(true);
    expect(
      testerRecordSchema.safeParse({
        ...RECORD,
        attempts: 1,
        firstTryOk: false,
      }).success,
    ).toBe(false);
    expect(
      testerRecordSchema.safeParse({ ...RECORD, attempts: 2, firstTryOk: true })
        .success,
    ).toBe(false);
  });

  it("tape values keep at most one decimal and stay within 50 to 300 mm", () => {
    const withLength = (first: number) => ({
      ...RECORD,
      tape: { ...RECORD.tape, handLength: { a: { first, second: 189 } } },
    });
    expect(testerRecordSchema.safeParse(withLength(188.55)).success).toBe(
      false,
    );
    expect(testerRecordSchema.safeParse(withLength(49.9)).success).toBe(false);
    expect(testerRecordSchema.safeParse(withLength(300)).success).toBe(true);
  });

  it("codes: P + 2–3 digits + 6 characters of the alphabet; the participant is the prefix", () => {
    expect(testerCodeSchema.safeParse(" p07-k7q2m9 ").data).toBe("P07-K7Q2M9");
    for (const bad of ["P7-K7Q2M9", "P07-K7Q2M0", "P07-K7Q2MI", "P1234-ABCDEF"])
      expect(testerCodeSchema.safeParse(bad).success).toBe(false);
    expect(participantOf("P123-ABCDEF")).toBe("P123");
    expect(TESTER_CODE_ALPHABET).not.toMatch(/[01IO]/);
  });
});

describe("zero attempts", () => {
  it("is only a give-up", () => {
    const { measured: _m, photo: _p, ...rest } = RECORD;
    void _m;
    void _p;
    const zero = { ...rest, attempts: 0, failureCodes: [], firstTryOk: false };
    expect(
      testerRecordSchema.safeParse({ ...zero, gaveUp: true }).success,
    ).toBe(true);
    expect(
      testerRecordSchema.safeParse({ ...RECORD, attempts: 0 }).success,
    ).toBe(false);
  });
});

describe("referenceOf (flow v2: the reference the camera used)", () => {
  const paper = (paperSize: "a4" | "letter") => ({
    method: "paper-edge" as const,
    paperSize,
    edgeFitResidualMm: 0.6,
    minSideCoverage: 0.92,
    parallaxCorrected: false as const,
  });
  const card = { method: "card-edge" } as unknown as Parameters<
    typeof referenceOf
  >[0];

  it("reads the sheet size from a paper calibration and the card from a card one", () => {
    expect(referenceOf(paper("a4"))).toBe("a4");
    expect(referenceOf(paper("letter"))).toBe("letter");
    expect(referenceOf(card)).toBe("card");
  });

  it("has none for a calibration without a reference", () => {
    const typed = { method: "user-length" } as unknown as Parameters<
      typeof referenceOf
    >[0];
    expect(referenceOf(typed)).toBeNull();
  });
});

describe("tape form", () => {
  it("parses a typed value: blank, one decimal, comma decimal, out of range", () => {
    expect(parseTapeMm("")).toBeNull();
    expect(parseTapeMm(" 188.5 ")).toBe(188.5);
    expect(parseTapeMm("84,5")).toBe(84.5);
    expect(parseTapeMm("188.55")).toBe("invalid");
    expect(parseTapeMm("49")).toBe("invalid");
    expect(parseTapeMm("301")).toBe("invalid");
    expect(parseTapeMm("abc")).toBe("invalid");
  });

  const filled: TapeDraft = {
    hand: "left",
    handLength: "188",
    palmWidth: "70.5",
  };

  it("builds the contract's tape from one reading each (flow v2)", () => {
    expect(buildTape(filled)).toEqual({
      ok: true,
      tape: {
        hand: "left",
        handLength: { a: { first: 188 } },
        palmWidth: { a: { first: 70.5 } },
      },
    });
  });

  it("reports what is missing or wrong, per field", () => {
    const built = buildTape(EMPTY_TAPE);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.errors).toEqual({
      hand: "handRequired",
      handLength: "required",
      palmWidth: "required",
    });
    const bad = buildTape({ ...filled, palmWidth: "7" });
    expect(bad.ok ? null : bad.errors).toEqual({ palmWidth: "invalid" });
  });

  it("a shown error goes once its field is fixed, and no new one appears", () => {
    const shown = { handLength: "required", palmWidth: "required" } as const;
    expect(
      errorsStillShown(shown, { ...EMPTY_TAPE, handLength: "185" }),
    ).toEqual({ palmWidth: "required" });
    expect(errorsStillShown({}, EMPTY_TAPE)).toEqual({});
  });

  it("hints when the two values look swapped, never otherwise", () => {
    expect(
      looksSwapped({ hand: "right", handLength: "70", palmWidth: "185" }),
    ).toBe(true);
    expect(looksSwapped(filled)).toBe(false);
    expect(looksSwapped({ ...filled, palmWidth: "" })).toBe(false);
  });

  it("a built tape can be edited again as typed", () => {
    const built = buildTape(filled);
    if (!built.ok) throw new Error("expected a tape");
    expect(draftOf(built.tape)).toEqual(filled);
  });

  it("averages every reading there is and prints a signed difference", () => {
    expect(
      tapeAverage({
        a: { first: 84, second: 85 },
        b: { first: 85, second: 86 },
      }),
    ).toBe(85);
    expect(tapeAverage({ a: { first: 70.5 } })).toBe(70.5);
    expect(formatDiffMm(190.24, 188.5)).toBe("+1.7");
    expect(formatDiffMm(188.5, 190)).toBe("−1.5");
    expect(formatDiffMm(188.52, 188.5)).toBe("0.0");
  });
});

describe("buildTesterRecord (flow v2)", () => {
  const tape = {
    hand: "right",
    handLength: { a: { first: 188.5 } },
    palmWidth: { a: { first: 70 } },
  } as const;
  const shot = {
    shotId: RECORD.shotId,
    tape,
    phoneModel: "  Pixel 8 ",
    reference: "a4",
  } as const;
  const measured = {
    handLengthMm: 190.2,
    palmWidthMm: 83.7,
    measurementModelVersion: "landmark-raw-v3",
    calibrationMethod: "paper-edge",
  };

  it("one measured attempt is a first-try success, under consent v3, with no conditions", () => {
    const r = buildTesterRecord({
      ...shot,
      attempts: [{ measured: true, captureMode: "camera", failureCodes: [] }],
      captureMode: "camera",
      measured,
      photo: { widthPx: 640, heightPx: 480 },
    });
    expect(r.consent).toBe(TESTER_CONSENT_V3);
    expect(r.firstTryOk).toBe(true);
    expect(r.attempts).toBe(1);
    expect(r.phoneModel).toBe("Pixel 8");
    expect(r.reference).toBe("a4");
    expect(r.photo).toEqual({ widthPx: 640, heightPx: 480 });
    expect(r.surface).toBeUndefined();
    expect(r.lighting).toBeUndefined();
    expect(r.cardType).toBeUndefined();
    expect(r.deliberatelyPoor).toBe(false);
  });

  it("collects every failure code in order and counts the attempts", () => {
    const r = buildTesterRecord({
      ...shot,
      reference: "card",
      attempts: [
        { measured: false, captureMode: "upload", failureCodes: ["NO_HAND"] },
        {
          measured: false,
          captureMode: "upload",
          failureCodes: ["PAPER_NOT_FOUND", "LOW_LIGHT"],
        },
        { measured: true, captureMode: "camera", failureCodes: [] },
      ],
      captureMode: "upload",
      measured,
    });
    expect(r.attempts).toBe(3);
    expect(r.firstTryOk).toBe(false);
    expect(r.failureCodes).toEqual(["NO_HAND", "PAPER_NOT_FOUND", "LOW_LIGHT"]);
    expect(r.reference).toBe("card");
  });

  it("giving up sends no measurement and no photo; with no analysis at all, zero attempts", () => {
    const r = buildTesterRecord({
      ...shot,
      attempts: [],
      captureMode: "camera",
      photo: { widthPx: 640, heightPx: 480 },
    });
    expect(r.gaveUp).toBe(true);
    expect(r.measured).toBeUndefined();
    expect(r.photo).toBeUndefined();
    expect(r.attempts).toBe(0);
    expect(r.firstTryOk).toBe(false);
    expect(r.failureCodes).toEqual([]);
  });
});

describe("phone model when the browser tells none (flow v2)", () => {
  it("records only the kind of device", () => {
    expect(
      genericPhoneModel(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
      ),
    ).toBe("iPhone");
    expect(
      genericPhoneModel("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)"),
    ).toBe("iPad");
    expect(
      genericPhoneModel(
        "Mozilla/5.0 (Linux; Android 15; K) AppleWebKit/537.36",
      ),
    ).toBe("Android");
    expect(genericPhoneModel("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
      "其他",
    );
    // iPadOS Safari reports a Mac; only the touch screen tells them apart.
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
    expect(genericPhoneModel(mac, 5)).toBe("iPad");
    expect(genericPhoneModel(mac, 0)).toBe("其他");
    for (const ua of ["iPhone", "iPad", "Android", "x"])
      expect(phoneModelAllowed(genericPhoneModel(ua))).toBe(true);
  });
});

describe("phone model filter", () => {
  it("keeps model names and refuses contact details and links", () => {
    for (const ok of [
      "Pixel 8",
      "iPhone 15 Pro Max",
      "SM-S9280",
      "Redmi Note 13 5G",
    ])
      expect(phoneModelAllowed(ok), ok).toBe(true);
    for (const bad of [
      "",
      "   ",
      "0912-345-678",
      "a@b.co",
      "www.example.com",
      "x".repeat(41),
    ])
      expect(phoneModelAllowed(bad), bad).toBe(false);
  });
});

describe("phone model from the browser", () => {
  const telling = (model: unknown) => ({
    userAgentData: { getHighEntropyValues: async () => ({ model }) },
  });

  it("asks only for the model and trims it", async () => {
    const asked: string[][] = [];
    const model = await detectPhoneModel({
      userAgentData: {
        getHighEntropyValues: async (hints) => {
          asked.push(hints);
          return { model: " SM-S9280 " };
        },
      },
    });
    expect(model).toBe("SM-S9280");
    expect(asked).toEqual([["model"]]);
  });

  it("is null when the browser tells nothing usable", async () => {
    expect(await detectPhoneModel({})).toBeNull();
    expect(await detectPhoneModel({ userAgentData: {} })).toBeNull();
    for (const model of ["", "   ", undefined, 42, "x".repeat(41), "a@b.co"])
      expect(await detectPhoneModel(telling(model)), String(model)).toBeNull();
    expect(
      await detectPhoneModel({
        userAgentData: {
          getHighEntropyValues: () => Promise.reject(new Error("blocked")),
        },
      }),
    ).toBeNull();
  });
});

describe("Taipei day", () => {
  it("is the calendar date in UTC+8", () => {
    expect(taipeiDay(new Date("2026-11-09T15:59:59Z"))).toBe("2026-11-09");
    expect(taipeiDay(new Date("2026-11-09T16:00:00Z"))).toBe("2026-11-10");
  });

  it("adds and subtracts calendar days across months and years", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(() => addDays("2026-1-1", 1)).toThrow(RangeError);
  });

  it("a photo from day D is kept through D + 180 and purged from D + 181", () => {
    const cutoff = testerPhotoCutoffDay(new Date("2027-05-08T04:00:00Z"), 180);
    expect(cutoff).toBe("2026-11-09");
    // Rows with day < cutoff go: 2026-11-08 yes, 2026-11-09 not yet.
    expect("2026-11-08" < cutoff).toBe(true);
    expect("2026-11-09" < cutoff).toBe(false);
    expect(() => testerPhotoCutoffDay(new Date(), 0)).toThrow(RangeError);
  });
});

describe("muted analytics on the tester page", () => {
  it("muteTracking stops every event until it is undone, and nests", async () => {
    const { createTrack, muteTracking, trackingMuted } =
      await import("../../src/client/analytics/track");
    const send = vi.fn();
    const track = createTrack({ enabled: () => true, send });
    const props = { flow: "easy", device: "phone" } as const;
    track("scan_entry_shown", props);
    expect(send).toHaveBeenCalledTimes(1);
    const undoA = muteTracking();
    const undoB = muteTracking();
    track("scan_entry_shown", props);
    undoA();
    undoA(); // a second call does nothing
    expect(trackingMuted()).toBe(true);
    track("scan_entry_shown", props);
    undoB();
    expect(trackingMuted()).toBe(false);
    track("scan_entry_shown", props);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("hand and capture mode", () => {
  it("a scan of the other hand does not match the tape", () => {
    expect(handMatches("right", "right")).toBe(true);
    expect(handMatches("right", "left")).toBe(false);
  });

  it("a give-up records the last analysed photo's capture mode, the camera when none", () => {
    expect(giveUpCaptureMode([])).toBe("camera");
    expect(
      giveUpCaptureMode([
        { measured: false, captureMode: "camera", failureCodes: [] },
        { measured: false, captureMode: "upload", failureCodes: [] },
      ]),
    ).toBe("upload");
  });
});

describe("the scan tour on the tester page", () => {
  it("leaves the reference step out when the reference is locked, and only then", () => {
    const ids = (locked?: boolean) =>
      buildTourSteps({
        reference: "a4",
        cardModeAvailable: true,
        ...(locked ? { referenceLocked: true } : {}),
      }).map((s) => s.id);
    expect(ids()).toEqual(["reference", "placement", "cue", "shutter"]);
    expect(ids(true)).toEqual(["placement", "cue", "shutter"]);
  });
});

describe("no page view on the tester page", () => {
  it("names exactly the contract's tester path", () => {
    expect(ANALYTICS_MUTED_PATHS).toEqual([TESTER_PAGE_PATH]);
  });

  it("mutes it in both locales and below it, nothing else", () => {
    for (const p of ["/scan/tester", "/en/scan/tester", "/scan/tester/demo"])
      expect(analyticsMutedPath(p), p).toBe(true);
    for (const p of [
      null,
      "/",
      "/scan/easy",
      "/scan/testers",
      "/en",
      "/en/scan",
    ])
      expect(analyticsMutedPath(p), String(p)).toBe(false);
  });
});

describe("the consent copy v3 (candidate)", () => {
  const all = [
    ...testerCopy.consent.points,
    ...testerCopy.consent.details,
  ].join("");

  it("three short points, the rest folded; one agreement that includes the photo", () => {
    expect(testerCopy.consent.points).toHaveLength(3);
    expect(Object.keys(testerCopy.consent)).not.toContain("photo");
    expect(testerCopy.consent.agree).toBe(
      "我已滿 18 歲，同意以上說明（包括附上照片）",
    );
    // The photo can still be turned off: the tape page's switch.
    expect(all).toContain("不想附照片的話，可以在下一頁關掉");
    expect(testerCopy.tape.photo).toBe("附上處理過的照片");
  });

  it("open mode: the anonymous id is shown with how to keep it, and the age rule is there", () => {
    const line = testerCopy.code.anonParticipant("WK7Q2M9XA");
    expect(line).toContain("WK7Q2M9XA");
    expect(line).toContain("要求刪除資料時需要它");
    expect(all).toContain("需年滿 18 歲");
    expect(all).not.toContain("P07");
  });

  it("still says everything v2 promised", () => {
    for (const phrase of [
      "IP 的雜湊值（不是原始 IP），約一天內清除",
      `存在不公開的地方，${TESTER_PHOTO_RETENTION_DAYS} 天後刪除`,
      `一樣 ${TESTER_PHOTO_RETENTION_DAYS} 天後刪除照片`,
      "拍照完成會直接送出",
      "資料可能匯出到專案負責人的電腦",
      "卡片會塗黑",
      `寄信到 ${TESTER_CONTACT_EMAIL}，附上你的代號`,
      "請只拍你自己的手",
      "資料只用來改善 Palmate 量手的準確度",
      "數值保留到我們刪除或你要求刪除",
      "掃描過程（嘗試次數、失敗原因）",
      "紀錄上只有你的代號和日期",
      "手機型號",
    ])
      expect(all, phrase).toContain(phrase);
  });
});

describe("open mode's anonymous id", () => {
  it("is W + 8 chars of the code alphabet, and different each time", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = newAnonId();
      expect(testerAnonIdSchema.safeParse(id).success).toBe(true);
      expect(testerParticipantSchema.safeParse(id).success).toBe(true);
      expect(participantOf(id)).toBe(id);
      ids.add(id);
    }
    expect(ids.size).toBe(200);
  });
});
