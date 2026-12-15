/**
 * The hand-passport MCP server (2026-12-13, candidate, 未拍板): Streamable
 * HTTP, stateless, answering every POST with one JSON body (no SSE stream, no
 * session id). Enough of MCP for a claude.ai custom connector: `initialize`,
 * `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`,
 * `resources/templates/list`, and notifications (202, no body).
 *
 * MCP Apps (spec 5.2, `io.modelcontextprotocol/ui` 2026-01-26; candidate):
 * four tools point at one card resource (`./card/card-html.ts`) through
 * `_meta.ui.resourceUri`. Known gap with the spec's "Servers SHOULD check
 * client capabilities": this server is stateless and does not remember what
 * the client declared at `initialize`, so `_meta.ui` is ALWAYS attached. A
 * host without MCP Apps ignores it ("tool behaves as standard tool"), and
 * every tool keeps its full text `content` as the fallback.
 *
 * Pure apart from the injected `loadHand`, so the protocol and every tool can
 * be tested without a database. Identity is decided before this runs (the
 * signed link, `./link.ts`); this file never sees a key.
 */
import { z } from "zod";
import { GRIP_STYLES, type FitResponse } from "../../lib/contracts/fit";
import {
  MANUAL_ENTRY,
  type HandMeasurements,
} from "../../lib/contracts/measurement";
import { SITE_URL } from "../../lib/site";
import {
  PASSPORT_CARD_MIME,
  PASSPORT_CARD_URI,
  buildCardHtml,
} from "./card/card-html";
import {
  RECOMMEND_MAX_LIMIT,
  RESEARCH_GUIDANCE,
  buildCheckFit,
  buildHandProfile,
  buildRecommendation,
  type ScanFacts,
} from "./present";
import {
  GRIP_CHOICES,
  SCAN_WIDTH_HINT,
  TYPED_FLOW,
  TYPED_OFFER,
  parseTypedHand,
  typedNoteOf,
  type TypedHand,
} from "./typed";
import { commentText } from "../../lib/contracts/survey";
import {
  OUTCOMES,
  resolveOutcomeMouse,
  type CalibrationStatus,
  type OutcomeReport,
  type SaveOutcomeResult,
} from "./outcomes";

export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const SERVER_INFO = {
  name: "palmate-hand-passport",
  title: "Palmate 手型護照",
  version: "0.1.0-demo",
};

const INSTRUCTIONS = [
  "Palmate 手型護照：讀取使用者在 Palmate 網站掃描的手型，估算哪些滑鼠合手。",
  "回覆一律用繁體中文（台灣）。結果是依手型的估算，不是購買建議；使用者現在的滑鼠若已合手，請直接說不必換。",
  "不要自行推算或補上滑鼠尺寸、分數；只轉述工具給的分級與理由。",
  // Builder T 2026-12-15: no scan offers two ways, the scan or typed sizes.
  // candidate, 未拍板 (2026-12-15)
  "還沒有掃描時，給使用者兩個選擇：用 start_scan 取得掃描連結（提醒先在手機上用同一個 Google 帳號登入 Palmate 再掃描，否則讀不到結果），或直接說出自己量的手長、掌寬和握法，先估算一次。",
  // Demo prep: typed sizes (the flow, `TYPED_FLOW`, Builder T), and the
  // user's own AI researching non-size merits (see `RESEARCH_GUIDANCE`).
  // candidate, 未拍板 (2026-12-15)
  TYPED_FLOW,
  RESEARCH_GUIDANCE,
].join("\n");

export interface HandRecord {
  fit: FitResponse;
  measurements: HandMeasurements;
  /** null: scored from sizes typed for this call (`typed`), not a scan. */
  scan: ScanFacts | null;
  /**
   * The scan's id, for `report_outcome` (2026-12-15, candidate): a report is
   * stored against the scan the passport read. Absent for typed sizes.
   */
  scanId?: string;
}

export interface LoadHandOptions {
  gripStyle?: (typeof GRIP_STYLES)[number];
  /**
   * Sizes the person typed for this one call (demo prep 2026-12-15,
   * candidate): score these instead of the stored scan, store nothing.
   */
  typed?: TypedHand;
}

export interface PassportDeps {
  /** The user's latest scan with its fit, or null when they have none. */
  loadHand: (opts: LoadHandOptions) => Promise<HandRecord | null>;
  /** Origin of the site the links point at, e.g. https://example.com. */
  siteOrigin: string;
  /**
   * FIXED origin of card images and of the card's CSP `resourceDomains`
   * (red-team 12): the OAuth issuer on `/api/mcp`, never `request.url`.
   * Unset means `SITE_URL`, which is what the legacy `/api/mcp/[key]` route
   * gets, so a call through the old host still loads photos from an origin
   * the card's CSP allows.
   */
  assetOrigin?: string;
  now?: () => Date;
  /** Records a failed tool call: the tool name and the error's class, never its message or arguments. */
  onToolError?: (tool: string, error: unknown) => void;
  /**
   * Called after a tools/call that returned without `isError` (OAuth route:
   * the throttled `last_active_at` write, decisions 2026-12-13 #6; candidate).
   * Awaited; a throw is swallowed and never changes the answer. The legacy
   * signed-link route does not set it.
   */
  onToolSuccess?: (tool: string) => void | Promise<void>;
  /**
   * Keeps one `report_outcome` for this user against `scanId`
   * (`./outcomes.ts` `saveOutcome`; candidate, 未拍板 2026-12-15). Unset (the
   * legacy signed-link route) means nothing can be saved, and the tool says so.
   */
  saveOutcome?: (
    scanId: string,
    slug: string,
    report: OutcomeReport,
  ) => Promise<SaveOutcomeResult>;
  /**
   * The OAuth route's token lacks `passport:report` (2026-12-15, Kirby's
   * option B; candidate, 未拍板): `saveOutcome` is unset, and
   * `report_outcome` says to disconnect and reconnect instead of the legacy
   * route's message. The tool stays listed.
   */
  reportNeedsReconnect?: boolean;
}

// ---- tools ---------------------------------------------------------------

/** The fixed origin for card images and `resourceDomains`. */
export function assetOriginOf(deps: Pick<PassportDeps, "assetOrigin">): string {
  return deps.assetOrigin ?? SITE_URL;
}

/**
 * The MCP Apps pointer on a tool (spec 5.2). The flat `ui/resourceUri` key is
 * the older spelling, kept because hosts still read it ("will be removed
 * before GA").
 */
const CARD_META = {
  ui: { resourceUri: PASSPORT_CARD_URI, visibility: ["model", "app"] },
  "ui/resourceUri": PASSPORT_CARD_URI,
} as const;

// Builder T 2026-12-15: the scan's grip-page hints, and required with typed
// sizes. candidate, 未拍板 (2026-12-15).
const gripJson = {
  type: "string",
  enum: [...GRIP_STYLES],
  description: `握法：${GRIP_CHOICES}。不填就用掃描時的答案或推估；用輸入的手長、掌寬時一定要給。`,
} as const;

/**
 * `recommend`'s grip: the same, plus that another grip can change the mouse
 * type (Kirby item 4, 2026-12-14; candidate, 未拍板). `check_fit` keeps
 * `gripJson`: it never shows the type.
 */
const recommendGripJson = {
  ...gripJson,
  description: `${gripJson.description}換握法，適合的滑鼠型也可能跟著變。`,
} as const;

/**
 * Typed hand sizes (demo prep 2026-12-15; every description is candidate,
 * 未拍板). The limits are the site's manual-entry limits (`MANUAL_ENTRY`);
 * `parseTypedHand` checks them again, with the width / length band.
 */
// candidate, 未拍板 (2026-12-15): every description and limit below
// (Builder T 2026-12-15: centimetre conversion, left hand only when said).
const typedJson = {
  handLengthMm: {
    type: "number",
    minimum: MANUAL_ENTRY.handLengthRangeMm.min,
    maximum: MANUAL_ENTRY.handLengthRangeMm.max,
    description:
      "選填：使用者自己用尺量的手長（mm，手腕橫紋到中指指尖；公分請乘以 10 換成整數 mm）。和 palmWidthMm、grip 一起給時，改用這組數字估算，不用掃描結果；不會存檔。",
  },
  palmWidthMm: {
    type: "number",
    minimum: MANUAL_ENTRY.handWidthRangeMm.min,
    maximum: MANUAL_ENTRY.handWidthRangeMm.max,
    // candidate, 未拍板 (2026-12-15): `SCAN_WIDTH_HINT` added (option A).
    description: `選填：使用者自己用尺量的掌寬（mm，四指根部關節處，手掌最寬的地方；公分請乘以 10）。要和 handLengthMm、grip 一起給。${SCAN_WIDTH_HINT}`,
  },
  hand: {
    type: "string",
    enum: ["left", "right"],
    description:
      "選填，只在給了手長與掌寬時使用：使用者說用左手握滑鼠才給 left，不填當右手。",
  },
} as const;

export const TOOLS = [
  {
    name: "get_hand_profile",
    title: "讀取手型",
    description:
      // 2026-12-14 (Kirby item 4), candidate (未拍板): the label is the
      // mouse type for the grip, not a grade of the hand.
      // Builder T: last sentence names the typed-size way in. candidate, 未拍板 (2026-12-15).
      "讀取使用者最近一次在 Palmate 掃描的手型：適合你的滑鼠型（依握法推算，例：中型滑鼠・抓握・寬身）、手長與掌寬（mm）、掃描日期。沒有掃描時回傳掃描連結，也說明可以改用自己量的尺寸。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: CARD_META,
  },
  {
    name: "recommend",
    title: "推薦合手的滑鼠",
    description:
      // 2026-12-14, candidate (未拍板); typed-size sentence (reworded by
      // Builder T): candidate, 未拍板 (2026-12-15).
      "依使用者的手型列出最合手的滑鼠：名稱、分級、合手理由、要注意的地方（含小提醒）、同款殼的其他版本。換握法，適合的滑鼠型也可能跟著變。沒有掃描，或使用者想用自己量的數字時，可以給手長、掌寬和握法（三項都要）估算。不回傳滑鼠尺寸或分數。",
    inputSchema: {
      type: "object",
      properties: {
        grip: recommendGripJson,
        ...typedJson,
        limit: {
          type: "integer",
          minimum: 1,
          maximum: RECOMMEND_MAX_LIMIT,
          description: "要幾支，預設 3。",
        },
        connectivity: {
          type: "string",
          enum: ["wired", "wireless"],
          description: "只看有線或無線。",
        },
        shape: {
          type: "string",
          enum: ["symmetrical", "ergonomic"],
          description: "只看對稱或人體工學形狀。",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: CARD_META,
  },
  {
    name: "check_fit",
    title: "檢查一支滑鼠合不合手",
    description:
      // 2026-12-14, candidate (未拍板); typed-size sentence (reworded by
      // Builder T): candidate, 未拍板 (2026-12-15).
      "檢查使用者點名的一支滑鼠（例如正在考慮的、或現在用的）合不合手：分級、理由與要注意的地方（含小提醒）；不太適合時給替代款；找不到時列出相近名稱。沒有掃描，或使用者想用自己量的數字時，可以給手長、掌寬和握法（三項都要）估算。",
    inputSchema: {
      type: "object",
      properties: {
        mouse: {
          type: "string",
          minLength: 2,
          maxLength: 120,
          description: "滑鼠名稱，例如「Logitech G703」或「DeathAdder V3」。",
        },
        grip: gripJson,
        ...typedJson,
      },
      required: ["mouse"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: CARD_META,
  },
  {
    name: "report_outcome",
    title: "回報使用結果",
    // candidate, 未拍板 (2026-12-15): it now saves (Kirby 2026-12-14 (a), (b)).
    description:
      // Fixer 2026-12-15: says the questionnaire answer for that mouse is
      // replaced, and that low comfort does not fine-tune. candidate, 未拍板 (2026-12-15).
      // Builder S 2026-12-15: last sentence names the passport:report
      // condition. candidate, 未拍板 (2026-12-15).
      "使用者用過（或決定不買）一支滑鼠後回報結果：留著、退貨、還在考慮、沒買，可加舒適度、長寬高的感覺、握法和一句備註。會存到使用者的 Palmate 帳號（連到最近一次掃描），使用者可在「我的檔案」頁查看或刪除。留著或退貨時，如果舒適度和長、寬、高三項感覺都有回答，而且使用者在結果頁填過問卷，舒適度和長寬高感覺也會寫進這支滑鼠的問卷回答（取代之前對它的滿意度和長寬高回答）；舒適度偏低的回答目前不用來微調結果。名稱對不到滑鼠，或連接時沒有允許存回報，都不會存。",
    inputSchema: {
      type: "object",
      properties: {
        mouse: {
          type: "string",
          minLength: 2,
          maxLength: 120,
          // candidate, 未拍板 (2026-12-15)
          description:
            "滑鼠名稱，比對方式和 check_fit 相同；對不到或對到好幾支時不存，會回傳相近名稱。",
        },
        outcome: {
          type: "string",
          enum: [...OUTCOMES],
          description:
            "kept 留著、returned 退貨、deciding 還在考慮、did_not_buy 沒買。",
        },
        comfort: {
          type: "integer",
          minimum: 1,
          maximum: 5,
          description: "舒適度 1（很不舒服）到 5（很舒服），選填。",
        },
        // candidate, 未拍板 (2026-12-15): the three feel fields and grip.
        length: {
          type: "integer",
          enum: [-1, 0, 1],
          description: "選填：長度的感覺，-1 太短、0 剛好、1 太長。",
        },
        width: {
          type: "integer",
          enum: [-1, 0, 1],
          description: "選填：寬度的感覺，-1 太窄、0 剛好、1 太寬。",
        },
        height: {
          type: "integer",
          enum: [-1, 0, 1],
          description: "選填：高度的感覺，-1 太低、0 剛好、1 太高。",
        },
        grip: {
          type: "string",
          enum: [...GRIP_STYLES],
          // candidate, 未拍板 (2026-12-15); no-ai-slop pass: one colon.
          description:
            "選填：用這支滑鼠時的握法，palm 趴握、claw 抓握、fingertip 指握。",
        },
        note: {
          type: "string",
          maxLength: 500,
          // candidate, 未拍板 (2026-12-15)
          description: "選填：一句備註，500 字內；不要寫 email 或電話。",
        },
      },
      required: ["mouse", "outcome"],
      additionalProperties: false,
    },
    // It writes: each call adds one row (not idempotent), never deletes.
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "start_scan",
    title: "取得掃描連結",
    description:
      "給使用者 Palmate 手型掃描的連結和步驟（約五分鐘，用手機與一張 A4 紙）。使用者要先在手機上用同一個 Google 帳號登入 Palmate 再掃描，結果才會存到帳號、讀得到。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: CARD_META,
  },
] as const;

/** Typed sizes: range checks are `parseTypedHand`'s, for a clearer message. */
const typedArgs = {
  handLengthMm: z.number().finite().optional(),
  palmWidthMm: z.number().finite().optional(),
  hand: z.enum(["left", "right"]).optional(),
};
const recommendArgs = z.strictObject({
  grip: z.enum(GRIP_STYLES).optional(),
  limit: z.number().int().min(1).max(RECOMMEND_MAX_LIMIT).optional(),
  connectivity: z.enum(["wired", "wireless"]).optional(),
  shape: z.enum(["symmetrical", "ergonomic"]).optional(),
  ...typedArgs,
});
const checkFitArgs = z.strictObject({
  mouse: z.string().trim().min(2).max(120),
  grip: z.enum(GRIP_STYLES).optional(),
  ...typedArgs,
});
const feelArg = z.union([z.literal(-1), z.literal(0), z.literal(1)]).optional();
const outcomeArgs = z.strictObject({
  mouse: z.string().trim().min(2).max(120),
  outcome: z.enum(OUTCOMES),
  comfort: z.number().int().min(1).max(5).optional(),
  length: feelArg,
  width: feelArg,
  height: feelArg,
  grip: z.enum(GRIP_STYLES).optional(),
  // The survey comment's own rules (no control characters, no email or
  // phone number); a blank note is no note.
  note: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    commentText.optional(),
  ),
});
const noArgs = z.strictObject({});

/**
 * What `report_outcome` says about the survey side (`CalibrationStatus`).
 * null: nothing to say (no feel given, or a mouse never held).
 * candidate, 未拍板 (2026-12-15): every sentence.
 */
// Fixer 2026-12-15: comfort is named (it becomes the survey's satisfaction),
// a replaced rating says so, and a low comfort does not promise fine-tuning
// (calibration skips satisfaction under FIT_SATISFACTION_MIN). No digits:
// the connector output carries no numbers. candidate, 未拍板 (2026-12-15).
const TUNED = "之後會用來微調結果。";
const UNTUNED = "舒適度偏低的回答目前不用來微調結果，這筆不會用到。";
const CALIBRATION_NOTE: Record<CalibrationStatus, string | null> = {
  saved: `舒適度和長寬高的感覺也存進了你的問卷回答，${TUNED}`,
  saved_untuned: `舒適度和長寬高的感覺也存進了你的問卷回答；${UNTUNED}`,
  replaced: `舒適度和長寬高的感覺已取代你之前對這支滑鼠的問卷回答（滿意度和長寬高），${TUNED}`,
  replaced_untuned: `舒適度和長寬高的感覺已取代你之前對這支滑鼠的問卷回答（滿意度和長寬高）；${UNTUNED}`,
  // Fixer 2026-12-15 (review): the skip notes name comfort too (nothing is
  // written in these cases), and needs_survey gives the next step, not a
  // cause (no_contribution also covers a withdrawn questionnaire).
  // candidate, 未拍板 (2026-12-15).
  needs_survey: "舒適度和長寬高的感覺沒有存進問卷，要先在結果頁填問卷。",
  partial_feel:
    "舒適度和長寬高的感覺沒有存進問卷，因為長度、寬度、高度三項都要回答。",
  no_comfort: "長寬高的感覺沒有存進問卷，因為還少了舒適度。",
  too_many: "舒適度和長寬高的感覺沒有存進問卷，因為問卷裡的滑鼠已達上限。",
  failed:
    "舒適度和長寬高的感覺這次沒有存進問卷。可以稍後再回報一次，或到「我的檔案」的問卷區直接修改。",
  not_held: null,
  no_feel: null,
};

// candidate, 未拍板 (2026-12-15): the report_outcome answers.
const OUTCOME_SAVED =
  "已存到你的 Palmate 帳號，可以在「我的檔案」頁查看或刪除。";
const OUTCOME_UNAVAILABLE = "目前還不能存檔，這筆回報沒有存下來，請稍後再試。";
// A connection made without passport:report (before 2026-12-15, or a client
// that asked for read only): reconnecting asks for it. Fixer 2026-12-15
// (review): disconnecting inside the assistant never reaches Palmate (no
// revocation endpoint), so the old grant stays listed; disconnecting on
// 我的檔案 removes it. candidate, 未拍板 (2026-12-15).
const OUTCOME_NO_SCOPE =
  "這個連接沒有允許存回報，這筆回報沒有存下來。請到 Palmate「我的檔案」中斷這個連接，再回到 AI 助理重新連接一次，就能存回報。";
// The legacy signed-link route can never save, so "try later" would mislead.
// candidate, 未拍板 (2026-12-15).
const OUTCOME_LEGACY =
  "這個舊的連接方式不能存回報，這筆回報沒有存下來。請在 AI 助理裡重新連接 Palmate（登入 Palmate 帳號的方式）後再回報。";
const OUTCOME_NO_SCAN =
  "還沒有手型掃描紀錄，這筆回報沒有存下來。回報要連到一次掃描。";
const OUTCOME_AMBIGUOUS =
  "這個名稱對到好幾支滑鼠，請問是哪一支？這筆回報還沒存。";
const OUTCOME_NOT_FOUND =
  "目錄裡找不到這支滑鼠，這筆回報沒有存下來。可能是名稱不同，或還沒收錄。";

const OUTCOME_ZH = {
  kept: "留著",
  returned: "退貨",
  deciding: "還在考慮",
  did_not_buy: "沒買",
} as const;

/**
 * Pencil AU-5 (candidate, 未拍板): a scan made while signed out is anonymous
 * (deleted after 24 hours) and reaches the account the assistant reads only
 * if that same browser signs in later (`claimOnSignIn`), hence 「可能」. The
 * safe advice comes first: sign in on the phone with the SAME Google account,
 * then scan. Strings and a boolean only (no numbers
 * in new fields, hard rule 2).
 */
export const SCAN_SIGN_IN_FIRST =
  "掃描前，先在手機上用同一個 Google 帳號登入 Palmate（就是連接這個助理時登入的帳號）。沒登入就掃描，結果可能不會存到你的帳號，助理就讀不到。";

/**
 * The scan link stays `/scan/easy` (candidate): no sign-in entry on the site
 * takes a return target (`/account` signs in back to `/account`). `/scan/easy`
 * has no sign-in entry of its own, so `signInUrl` points at 「我的檔案」
 * (`/account`), where the Google sign-in is; the steps say to open it first.
 */
function scanLink(deps: PassportDeps) {
  return {
    url: `${deps.siteOrigin}/scan/easy`,
    signInFirst: true as const,
    signIn: SCAN_SIGN_IN_FIRST,
    signInUrl: `${deps.siteOrigin}/account`,
    steps: [
      "用手機先打開「我的檔案」頁，用同一個 Google 帳號登入，再打開掃描連結。",
      "準備一張 A4 白紙，把手平放在紙上、手指併攏，從正上方拍照。",
      "掃描完成後回到這裡說「好了」，助理會再讀一次手型。",
    ],
    note: "照片留在手機上處理，網站只收到算好的尺寸。",
  };
}

/** No scan: the scan link, and the typed sizes as the other way in (`orTyped`, Builder T 2026-12-15, candidate). */
function noProfile(deps: PassportDeps) {
  return {
    hasProfile: false as const,
    message: "還沒有手型掃描紀錄。",
    scan: scanLink(deps),
    orTyped: TYPED_OFFER,
  };
}

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent: Record<string, unknown>;
  isError: boolean;
};

function ok(body: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
    isError: false,
  };
}

/**
 * The loader's options for `recommend` / `check_fit`: the grip, and the typed
 * sizes when the call gave them. A string is a tool error to send back.
 */
function handOptions(args: {
  grip?: (typeof GRIP_STYLES)[number];
  handLengthMm?: number;
  palmWidthMm?: number;
  hand?: "left" | "right";
}): LoadHandOptions | string {
  const typed = parseTypedHand(args);
  if (typed.status === "error") return typed.message;
  return {
    ...(args.grip ? { gripStyle: args.grip } : {}),
    ...(typed.status === "ok" ? { typed: typed.typed } : {}),
  };
}

/** `typedNote` for a tool answer: the typed-size line, or null for a scan. */
function typedNoteFor(opts: LoadHandOptions): string | null {
  return opts.typed ? typedNoteOf(opts.typed) : null;
}

function toolError(message: string): ToolResult {
  return {
    content: [{ type: "text", text: message }],
    structuredContent: { error: message },
    isError: true,
  };
}

export async function callTool(
  name: string,
  rawArgs: unknown,
  deps: PassportDeps,
): Promise<ToolResult> {
  const now = (deps.now ?? (() => new Date()))();
  const args = rawArgs ?? {};
  switch (name) {
    case "get_hand_profile": {
      if (!noArgs.safeParse(args).success)
        return toolError("這個工具不需要參數。");
      const hand = await deps.loadHand({});
      if (!hand?.scan) return ok(noProfile(deps));
      return ok(
        buildHandProfile(
          hand.fit,
          hand.measurements,
          hand.scan,
          now,
          deps.siteOrigin,
        ),
      );
    }
    case "recommend": {
      const parsed = recommendArgs.safeParse(args);
      if (!parsed.success)
        return toolError(
          // candidate, 未拍板 (2026-12-15): typed fields added.
          "參數不正確：grip、limit（1–5）、connectivity、shape、handLengthMm、palmWidthMm、hand。",
        );
      const opts = handOptions(parsed.data);
      if (typeof opts === "string") return toolError(opts);
      const hand = await deps.loadHand(opts);
      if (!hand) return ok(noProfile(deps));
      return ok({
        ...buildRecommendation(
          hand.fit,
          parsed.data,
          deps.siteOrigin,
          assetOriginOf(deps),
        ),
        typedNote: typedNoteFor(opts),
      });
    }
    case "check_fit": {
      const parsed = checkFitArgs.safeParse(args);
      if (!parsed.success)
        return toolError(
          // candidate, 未拍板 (2026-12-15)
          "請給一個滑鼠名稱（2–120 字）；選填 grip、handLengthMm、palmWidthMm、hand。",
        );
      const opts = handOptions(parsed.data);
      if (typeof opts === "string") return toolError(opts);
      const hand = await deps.loadHand(opts);
      if (!hand) return ok(noProfile(deps));
      return ok({
        ...buildCheckFit(
          hand.fit,
          parsed.data.mouse,
          deps.siteOrigin,
          assetOriginOf(deps),
        ),
        typedNote: typedNoteFor(opts),
      });
    }
    case "report_outcome": {
      const parsed = outcomeArgs.safeParse(args);
      if (!parsed.success)
        return toolError(
          // candidate, 未拍板 (2026-12-15)
          "請給滑鼠名稱和結果（kept、returned、deciding、did_not_buy）；選填 comfort（1–5）、length／width／height（-1、0、1）、grip、note（500 字內，不要寫 email 或電話）。",
        );
      const a = parsed.data;
      const said = {
        received: true as const,
        outcome: OUTCOME_ZH[a.outcome],
      };
      if (!deps.saveOutcome) {
        // The OAuth route without passport:report, or the legacy signed-link
        // route; neither stores anything.
        return ok({
          ...said,
          stored: false,
          mouse: a.mouse,
          message: deps.reportNeedsReconnect
            ? OUTCOME_NO_SCOPE
            : OUTCOME_LEGACY,
        });
      }
      const hand = await deps.loadHand({});
      if (!hand?.scan || !hand.scanId) {
        return ok({
          ...said,
          stored: false,
          mouse: a.mouse,
          message: OUTCOME_NO_SCAN,
          scan: scanLink(deps),
        });
      }
      const mouse = resolveOutcomeMouse(hand.fit, a.mouse);
      if (mouse.status !== "found") {
        return ok({
          ...said,
          stored: false,
          mouse: a.mouse,
          message:
            mouse.status === "ambiguous"
              ? OUTCOME_AMBIGUOUS
              : OUTCOME_NOT_FOUND,
          didYouMean:
            mouse.status === "ambiguous" ? mouse.names : mouse.didYouMean,
        });
      }
      const saved = await deps.saveOutcome(hand.scanId, mouse.slug, {
        outcome: a.outcome,
        ...(a.comfort !== undefined ? { comfort: a.comfort } : {}),
        ...(a.grip !== undefined ? { grip: a.grip } : {}),
        ...(a.note !== undefined ? { note: a.note } : {}),
        feel: {
          ...(a.length !== undefined ? { length: a.length } : {}),
          ...(a.width !== undefined ? { width: a.width } : {}),
          ...(a.height !== undefined ? { height: a.height } : {}),
        },
      });
      if (saved.status !== "saved") {
        return ok({
          ...said,
          stored: false,
          mouse: mouse.name,
          message:
            saved.status === "unavailable"
              ? OUTCOME_UNAVAILABLE
              : saved.status === "scan_gone"
                ? OUTCOME_NO_SCAN
                : OUTCOME_NOT_FOUND,
        });
      }
      // No number goes back (house rule): the comfort is not echoed.
      return ok({
        ...said,
        stored: true,
        mouse: mouse.name,
        message: OUTCOME_SAVED,
        calibrationNote: CALIBRATION_NOTE[saved.calibration],
      });
    }
    case "start_scan": {
      if (!noArgs.safeParse(args).success)
        return toolError("這個工具不需要參數。");
      return ok(scanLink(deps));
    }
    default:
      return toolError(`沒有這個工具：${name}`);
  }
}

// ---- JSON-RPC ------------------------------------------------------------

const requestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).nullish(),
});

/** A JSON-RPC response or error sent TO the server: accepted and ignored (202). */
const clientResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]),
});

type JsonRpcId = string | number | null;

function rpcResult(id: JsonRpcId, result: unknown) {
  return { jsonrpc: "2.0" as const, id, result };
}

function rpcError(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: "2.0" as const, id, error: { code, message } };
}

// ---- resources (MCP Apps card) ------------------------------------------

/** The one resource this server offers (spec 5.2). Title is a zh-TW draft (candidate). */
export const CARD_RESOURCE = {
  uri: PASSPORT_CARD_URI,
  name: "passport_card",
  title: "手型護照卡片",
  mimeType: PASSPORT_CARD_MIME,
} as const;

/** MCP base spec 2025-11-25, resources: "Resource not found: -32002". */
export const RESOURCE_NOT_FOUND = -32002;

/**
 * `resources/read` for the card. `_meta.ui` sits on the content item (where
 * the host reads it): `csp.resourceDomains` lists the fixed asset origin with
 * its scheme; no `connectDomains`, the card makes no request. No
 * `_meta.ui.domain` (decisions: not needed, one more failure point).
 */
export function readCardResource(assetOrigin: string) {
  return {
    contents: [
      {
        uri: PASSPORT_CARD_URI,
        mimeType: PASSPORT_CARD_MIME,
        text: buildCardHtml(assetOrigin),
        _meta: {
          ui: { csp: { resourceDomains: [assetOrigin] }, prefersBorder: false },
        },
      },
    ],
  };
}

export function negotiateVersion(requested: unknown): string {
  return typeof requested === "string" &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : LATEST_PROTOCOL_VERSION;
}

/**
 * One JSON-RPC message in, one JSON-RPC message out, or null for a
 * notification (the HTTP layer answers 202 with no body).
 */
export async function handleMessage(
  message: unknown,
  deps: PassportDeps,
): Promise<Record<string, unknown> | null> {
  const parsed = requestSchema.safeParse(message);
  if (!parsed.success) {
    const id =
      typeof message === "object" && message !== null && "id" in message
        ? (message as { id: unknown }).id
        : null;
    return rpcError(
      typeof id === "string" || typeof id === "number" ? id : null,
      -32600,
      "Invalid Request",
    );
  }
  const { id, method, params } = parsed.data;
  if (id === undefined) return null; // notification

  switch (method) {
    case "initialize":
      return rpcResult(id, {
        protocolVersion: negotiateVersion(params?.protocolVersion),
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOLS });
    case "resources/list":
      return rpcResult(id, { resources: [CARD_RESOURCE] });
    case "resources/templates/list":
      return rpcResult(id, { resourceTemplates: [] });
    case "resources/read": {
      const uri = params?.uri;
      if (typeof uri !== "string")
        return rpcError(id, -32602, "Missing resource uri");
      if (uri !== PASSPORT_CARD_URI)
        return rpcError(id, RESOURCE_NOT_FOUND, "Resource not found");
      return rpcResult(id, readCardResource(assetOriginOf(deps)));
    }
    case "tools/call": {
      const name = params?.name;
      if (typeof name !== "string")
        return rpcError(id, -32602, "Missing tool name");
      if (!TOOLS.some((t) => t.name === name)) {
        return rpcError(id, -32602, `Unknown tool: ${name}`);
      }
      let result: ToolResult;
      try {
        result = await callTool(name, params?.arguments, deps);
      } catch (error) {
        deps.onToolError?.(name, error);
        return rpcResult(id, toolError("暫時讀不到手型資料，請稍後再試。"));
      }
      if (!result.isError && deps.onToolSuccess) {
        try {
          await deps.onToolSuccess(name);
        } catch {
          // Activity bookkeeping never breaks a tool answer.
        }
      }
      return rpcResult(id, result);
    }
    default:
      return rpcError(id, -32601, "Method not found");
  }
}

function jsonResponse(
  status: number,
  body: unknown,
  extra?: HeadersInit,
): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      "cache-control": "no-store",
      ...extra,
    },
  });
}

export const MAX_BODY_BYTES = 64 * 1024;

export type ReadMcpBodyResult =
  { ok: true; message: unknown } | { ok: false; response: Response };

/**
 * Reads and parses the body of one POST, once (red-team 2: the OAuth route
 * looks at the JSON-RPC method before the limiter, so the body must not be
 * read twice). Size check (413) and JSON parse (400) only.
 */
export async function readMcpBody(
  request: Request,
): Promise<ReadMcpBodyResult> {
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return {
      ok: false,
      response: jsonResponse(413, rpcError(null, -32600, "Request too large")),
    };
  }
  try {
    return { ok: true, message: JSON.parse(text) };
  } catch {
    return {
      ok: false,
      response: jsonResponse(400, rpcError(null, -32700, "Parse error")),
    };
  }
}

/** One already-parsed message → response: batch, protocol version, then JSON-RPC. */
export async function handleParsedMcp(
  message: unknown,
  headers: Headers,
  deps: PassportDeps,
): Promise<Response> {
  if (Array.isArray(message)) {
    return jsonResponse(
      400,
      rpcError(null, -32600, "Batches are not supported"),
    );
  }
  const version = headers.get("mcp-protocol-version");
  if (
    version !== null &&
    !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version)
  ) {
    return jsonResponse(
      400,
      rpcError(null, -32600, "Unsupported MCP-Protocol-Version"),
    );
  }
  const isRequestOrNote =
    typeof message === "object" && message !== null && "method" in message;
  if (!isRequestOrNote && clientResponseSchema.safeParse(message).success) {
    return jsonResponse(202, undefined);
  }
  const reply = await handleMessage(message, deps);
  if (reply === null) return jsonResponse(202, undefined);
  // An invalid message is the client's fault (400); a valid request whose
  // method or tool we do not offer is still a normal JSON-RPC answer (200).
  const invalid =
    "error" in reply && (reply.error as { code: number }).code === -32600;
  return jsonResponse(invalid ? 400 : 200, reply);
}

/** The HTTP side of one POST: body → JSON-RPC → response. */
export async function handleMcpPost(
  request: Request,
  deps: PassportDeps,
): Promise<Response> {
  const body = await readMcpBody(request);
  if (!body.ok) return body.response;
  return handleParsedMcp(body.message, request.headers, deps);
}
