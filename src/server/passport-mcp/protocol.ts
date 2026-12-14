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
import { parseTypedHand, typedNoteOf, type TypedHand } from "./typed";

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
  "還沒有掃描時，用 start_scan 給使用者掃描連結，並提醒先在手機上用同一個 Google 帳號登入 Palmate 再掃描，否則讀不到結果。",
  // Demo prep: typed sizes, and the user's
  // own AI researching non-size merits (see `RESEARCH_GUIDANCE`).
  // candidate, 未拍板 (2026-12-15)
  "使用者沒有掃描、但自己用尺量過手長與掌寬時，可以把數字（mm）和握法傳給 recommend 或 check_fit；只用在這一次，不會存檔。回覆時說明是依輸入的尺寸估算，不是掃描。",
  RESEARCH_GUIDANCE,
].join("\n");

export interface HandRecord {
  fit: FitResponse;
  measurements: HandMeasurements;
  /** null: scored from sizes typed for this call (`typed`), not a scan. */
  scan: ScanFacts | null;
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

const gripJson = {
  type: "string",
  enum: [...GRIP_STYLES],
  description:
    "握法：palm 趴握、claw 抓握、fingertip 指握。不填就用掃描時的答案或推估。",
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
// candidate, 未拍板 (2026-12-15): every description and limit below.
const typedJson = {
  handLengthMm: {
    type: "number",
    minimum: MANUAL_ENTRY.handLengthRangeMm.min,
    maximum: MANUAL_ENTRY.handLengthRangeMm.max,
    description:
      "選填：使用者自己用尺量的手長（mm，手腕橫紋到中指指尖）。和 palmWidthMm、grip 一起給時，改用這組數字估算，不用掃描結果；不會存檔。",
  },
  palmWidthMm: {
    type: "number",
    minimum: MANUAL_ENTRY.handWidthRangeMm.min,
    maximum: MANUAL_ENTRY.handWidthRangeMm.max,
    description:
      "選填：使用者自己量的掌寬（mm，四指根部關節處，手掌最寬的地方）。要和 handLengthMm 一起給。",
  },
  hand: {
    type: "string",
    enum: ["left", "right"],
    description:
      "選填，只在給了手長與掌寬時使用：left 左手、right 右手，不填當右手。",
  },
} as const;

export const TOOLS = [
  {
    name: "get_hand_profile",
    title: "讀取手型",
    description:
      // 2026-12-14 (Kirby item 4), candidate (未拍板): the label is the
      // mouse type for the grip, not a grade of the hand.
      "讀取使用者最近一次在 Palmate 掃描的手型：適合你的滑鼠型（依握法推算，例：中型滑鼠・抓握・寬身）、手長與掌寬（mm）、掃描日期。沒有掃描時回傳掃描連結。",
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
      // 2026-12-14, candidate (未拍板); typed-size sentence:
      // candidate, 未拍板 (2026-12-15).
      "依使用者的手型列出最合手的滑鼠：名稱、分級、合手理由、要注意的地方（含小提醒）、同款殼的其他版本。換握法，適合的滑鼠型也可能跟著變。沒有掃描時，也可以用使用者自己量的手長、掌寬和握法估算。不回傳滑鼠尺寸或分數。",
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
      // 2026-12-14, candidate (未拍板); typed-size sentence:
      // candidate, 未拍板 (2026-12-15).
      "檢查使用者點名的一支滑鼠（例如正在考慮的、或現在用的）合不合手：分級、理由與要注意的地方（含小提醒）；不太適合時給替代款；找不到時列出相近名稱。沒有掃描時，也可以用使用者自己量的手長、掌寬和握法估算。",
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
    description:
      "使用者買了（或沒買）推薦的滑鼠一段時間後，回報結果：留著、退貨、還在考慮、沒買，以及舒適度。Demo 階段只確認收到，不會存檔。",
    inputSchema: {
      type: "object",
      properties: {
        mouse: { type: "string", minLength: 2, maxLength: 120 },
        outcome: {
          type: "string",
          enum: ["kept", "returned", "deciding", "did_not_buy"],
          description:
            "kept 留著、returned 退貨、deciding 還在考慮、did_not_buy 沒買。",
        },
        comfort: {
          type: "integer",
          minimum: 1,
          maximum: 5,
          description: "舒適度 1（很不舒服）到 5（很舒服），選填。",
        },
        note: { type: "string", maxLength: 500 },
      },
      required: ["mouse", "outcome"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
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
const outcomeArgs = z.strictObject({
  mouse: z.string().trim().min(2).max(120),
  outcome: z.enum(["kept", "returned", "deciding", "did_not_buy"]),
  comfort: z.number().int().min(1).max(5).optional(),
  note: z.string().max(500).optional(),
});
const noArgs = z.strictObject({});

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

function noProfile(deps: PassportDeps) {
  return {
    hasProfile: false as const,
    message: "還沒有手型掃描紀錄。",
    scan: scanLink(deps),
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
          "請給滑鼠名稱和結果（kept、returned、deciding、did_not_buy）。",
        );
      // Demo (candidate, 未拍板): nothing is stored. Keeping outcomes needs a
      // privacy-policy update and fresh consent first (memory 2026-12-13).
      return ok({
        received: true,
        stored: false,
        mouse: parsed.data.mouse,
        outcome: OUTCOME_ZH[parsed.data.outcome],
        comfort: parsed.data.comfort ?? null,
        message: "收到，謝謝。目前是 Demo，這筆回報不會存檔。",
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
