/**
 * Words of the AI-assistant connection pages (hand-passport MCP OAuth, spec
 * 7.1 with decisions 2026-12-13): the sign-in step and the consent screen at
 * `/oauth/authorize`, and the redirect and error pages the consent POST
 * answers with (`src/server/passport-mcp/oauth/interstitial.ts`).
 *
 * 草稿，未拍板（candidate）: EVERY string here, zh-TW and en, is Claude's draft
 * until Kirby has read it; nothing is pushed before he does (decisions
 * 2026-12-13). Kept short on purpose (outward copy: as simple as possible),
 * no medical claims.
 *
 * Promises the consent text makes, checked against the code (spec 7.1):
 * the tools never output photos (photos stay on the phone, hard rule 5), the
 * e-mail (`toPublicSession`, `present.ts`) or other account data; only the
 * latest scan's hand facts and mouse suggestions leave. The consent list
 * (`canRead`), privacy item 三.9 / 3.9 (`legal.ts`) and the tool output
 * (`present.ts`: hand type, hand length, palm width, grip, which hand, scan
 * date, whether the sizes were typed, fit results) say the same thing; the
 * policy has the full list. Since 2026-12-15 `report_outcome` also writes
 * (a report row; comfort and size feel into that mouse's questionnaire
 * answer), so the screen names that too (`canSaveHeading` / `canSave`),
 * only when the request grants `passport:report` (2026-12-15, candidate).
 *
 * Words follow Pencil AU-2 / AU-3 (2026-12-13) except where the code says
 * otherwise: the profile page is 「我的檔案」 (not 「帳號頁」), the policy's
 * title is 《隱私權政策》 and the item is 三.9, and the requester line with
 * the host stays (anti-phishing).
 *
 * The client's name (`label`, e.g. 「Claude」) and its host (e.g.
 * 「claude.ai」) are passed in: they come from our own client table, never
 * from the client itself.
 */
import type { Locale } from "../contracts/locale";
import { pickCopy } from "../i18n/copy";

export type ErrorPageKind =
  "invalid_link" | "expired" | "forbidden" | "server_error";

/** The redirect page and the error pages (plain HTML, no React). */
export interface InterstitialCopy {
  /** `lang` of the plain HTML page. */
  htmlLang: string;
  redirectTitle: (label: string) => string;
  redirectBody: string;
  /** Link text back to the client, e.g. 「回到 Claude」. */
  backTo: (label: string) => string;
  errorTitles: Record<ErrorPageKind, string>;
  errorBodies: Record<ErrorPageKind, string>;
}

export interface OAuthCopy {
  metaTitle: string;
  /** Alt text of the Palmate mark at the top of the card. */
  logoAlt: string;
  /** Top bar, right (Pencil AU-2 / AU-3): 「連接 AI 助理」. */
  headerLabel: string;
  /**
   * Top bar, left: 「返回 Claude」 (the view draws the 「‹」). It answers the
   * client with `error=access_denied`, the same answer as 「不允許」.
   */
  backToClient: (label: string) => string;

  // Not signed in yet (Pencil AU-2).
  signInTitle: string;
  signInBody: (label: string) => string;
  continueWithGoogle: string;
  signingIn: string;
  signInFinePrint: string;

  // The consent screen (Pencil AU-3).
  consentTitle: (label: string) => string;
  /** 「以 <email> 登入」: the words before and after the bold address. */
  signedInBefore: string;
  signedInAfter: string;
  /** When neither the e-mail nor the name could be read. */
  signedIn: string;
  switchAccount: string;
  requestedBy: string;
  /** 「Claude（claude.ai）」 */
  requester: (label: string, host: string) => string;
  canHeading: (label: string) => string;
  /**
   * What the tools send (`present.ts`), short. Never narrower than privacy
   * item 三.9 / 3.9 in `legal.ts`, which has the full list; keep the three in
   * step.
   */
  canRead: readonly string[];
  /**
   * What the assistant can save when the person asks (`report_outcome`).
   * candidate, 未拍板 (2026-12-15).
   */
  canSaveHeading: (label: string) => string;
  canSave: readonly string[];
  cannotHeading: string;
  cannotRead: readonly string[];
  /** The store promise and where to disconnect. */
  promise: (label: string) => string;
  /** Red-team 6: the line just above 「允許」. */
  phishingWarning: (label: string) => string;
  allow: string;
  deny: string;
  /** The legal line under the buttons: before, the policy link, after. */
  legalBefore: string;
  legalLink: string;
  legalAfter: string;

  // Sign-in is switched off on this deployment.
  unavailableTitle: string;
  unavailableBody: string;

  interstitial: InterstitialCopy;
}

/** 草稿，未拍板（candidate）. Pencil AU-2 / AU-3 text, 2026-12-13. */
export const zhTW: OAuthCopy = {
  metaTitle: "連接 AI 助理",
  logoAlt: "Palmate",
  headerLabel: "連接 AI 助理",
  backToClient: (label) => `返回 ${label}`,

  signInTitle: "登入 Palmate",
  signInBody: (label) =>
    `${label} 想讀取你的手型。先登入你的 Palmate 帳號，下一步會讓你確認要分享哪些資料。`,
  continueWithGoogle: "用 Google 繼續",
  signingIn: "登入中…",
  signInFinePrint:
    "還沒有帳號？用 Google 繼續就會建立。我們保存你的 email 和量測結果；照片預設不上傳。",

  consentTitle: (label) => `讓 ${label} 讀取你的手型？`,
  signedInBefore: "以 ",
  signedInAfter: " 登入",
  signedIn: "已登入",
  switchAccount: "切換帳號",
  requestedBy: "要求存取",
  requester: (label, host) => `${label}（${host}）`,
  canHeading: (label) => `${label} 會讀到`,
  canRead: [
    "適合你的滑鼠類型、手長和掌寬、握法、左右手",
    "掃描日期，以及尺寸是不是你自己輸入的",
    "哪些滑鼠合手、合手程度，以及為什麼",
  ],
  // candidate, 未拍板 (2026-12-15): report_outcome writes.
  canSaveHeading: (label) => `你要求時，${label} 可以存到你的帳號`,
  canSave: [
    "滑鼠使用回報，可在「我的檔案」頁刪除",
    "回報的舒適度和長寬高感覺，會更新你對這支滑鼠的問卷回答",
  ],
  cannotHeading: "不會讀到",
  cannotRead: ["照片、email", "其他人的資料"],
  promise: (label) =>
    `Palmate 不會把你的手型交給商店。隨時可以在 Palmate「我的檔案」頁或 ${label} 中斷連接。`,
  phishingWarning: (label) =>
    `如果不是你剛剛自己在 ${label} 按下連接，請按「不允許」。`,
  allow: "允許",
  deny: "不允許",
  legalBefore: "按「允許」即表示你同意",
  legalLink: "《隱私權政策》",
  legalAfter: "第三節第 9 項「連接 AI 助理」。",

  unavailableTitle: "暫時無法連接",
  unavailableBody: "這個網站目前沒有開放登入，請稍後再試。",

  interstitial: {
    htmlLang: "zh-Hant-TW",
    redirectTitle: (label) => `正在回到 ${label}`,
    redirectBody: "如果畫面沒有自動跳轉，請按下方連結。",
    backTo: (label) => `回到 ${label}`,
    errorTitles: {
      invalid_link: "這個連結無法使用",
      expired: "頁面已過期",
      forbidden: "無法完成這個要求",
      server_error: "暫時無法完成連接",
    },
    errorBodies: {
      invalid_link: "請回到 Claude 重新連接。",
      expired: "請回到 Claude 重新連接。",
      forbidden: "請回到 Claude 重新連接。",
      server_error: "請稍後回到 Claude 再試一次。",
    },
  },
};

/** Draft, candidate (未拍板), kept in step with zhTW. */
export const en: OAuthCopy = {
  metaTitle: "Connect an AI assistant",
  logoAlt: "Palmate",
  headerLabel: "Connect an AI assistant",
  backToClient: (label) => `Back to ${label}`,

  signInTitle: "Sign in to Palmate",
  signInBody: (label) =>
    `${label} would like to read your hand shape. Sign in to your Palmate account first; the next step lets you confirm what to share.`,
  continueWithGoogle: "Continue with Google",
  signingIn: "Signing in…",
  signInFinePrint:
    "No account yet? Continuing with Google creates one. We keep your email and your measurements; photos are not uploaded by default.",

  consentTitle: (label) => `Let ${label} read your hand shape?`,
  signedInBefore: "Signed in as ",
  signedInAfter: ".",
  signedIn: "Signed in",
  switchAccount: "Switch account",
  requestedBy: "Requested by",
  requester: (label, host) => `${label} (${host})`,
  canHeading: (label) => `${label} will see`,
  canRead: [
    "The mouse size that suits you, hand length and palm width, grip, which hand",
    "The scan date, and whether you typed the sizes in yourself",
    "Which mice fit, how well, and why",
  ],
  // candidate, 未拍板 (2026-12-15): report_outcome writes.
  canSaveHeading: (label) => `When you ask, ${label} can save to your account`,
  canSave: [
    "Mouse reports, which you can delete on your profile page",
    "The comfort and size feel you report, which update your questionnaire answer for that mouse",
  ],
  cannotHeading: "It will not see",
  cannotRead: ["Photos, your email", "Anyone else's data"],
  promise: (label) =>
    `Palmate does not hand your hand shape to shops. You can disconnect at any time on your Palmate profile page or in ${label}.`,
  phishingWarning: (label) =>
    `If you did not just press Connect in ${label} yourself, choose Don't allow.`,
  allow: "Allow",
  deny: "Don't allow",
  legalBefore:
    "By choosing Allow, you agree to item 3.9, “Connecting an AI assistant”, of our ",
  legalLink: "privacy notice",
  legalAfter: ".",

  unavailableTitle: "Can't connect right now",
  unavailableBody: "Sign-in is not open on this site yet. Please try later.",

  interstitial: {
    htmlLang: "en",
    redirectTitle: (label) => `Going back to ${label}`,
    redirectBody: "If nothing happens, use the link below.",
    backTo: (label) => `Back to ${label}`,
    errorTitles: {
      invalid_link: "This link can't be used",
      expired: "This page has expired",
      forbidden: "This request can't be completed",
      server_error: "Can't connect right now",
    },
    errorBodies: {
      invalid_link: "Go back to Claude and connect again.",
      expired: "Go back to Claude and connect again.",
      forbidden: "Go back to Claude and connect again.",
      server_error: "Go back to Claude and try again in a moment.",
    },
  },
};

export function oauthCopy(locale: Locale): OAuthCopy {
  return pickCopy(locale, { zhTW, en });
}
