/**
 * Words of the hidden data-tester page `/scan/tester` (contract
 * src/lib/contracts/tester.ts; spec
 * docs/design/touchpoint-2026-11-08/tester-page-spec.md, flow v2 of
 * 2026-12-08). zh-TW only: the page is for people in Taiwan (open to anyone
 * since Kirby 2026-11-10), so it lives here and not in src/lib/copy/ (whose
 * modules must carry zhTW and en tables).
 *
 * EVERY string here is a CANDIDATE (未拍板) until Kirby has read them on a
 * phone. Flow v2 follows the storyboard Kirby approved on 2026-12-08 (Claude
 * design canvas 測試者流程 v2). The consent text is `TESTER_CONSENT_V3`
 * ("tester-consent-v3-draft"): three short points with the rest behind
 * 完整說明, the same promises as v2; changing what it says means a new version
 * in the contract. No medical wording.
 */
import { TESTER_PHOTO_RETENTION_DAYS } from "../contracts/tester";

/** Where a tester asks for deletion (consent). */
export const TESTER_CONTACT_EMAIL = "palmate.tw@gmail.com";

export const testerCopy = {
  metaTitle: "資料測試者",
  heading: "資料測試者",
  back: "返回",
  /** The step counter: "1／3" shown, the full words read out. */
  step: (n: number, total: number) => `${n}／${total}`,
  stepLabel: (n: number, total: number) => `第 ${n} 步，共 ${total} 步`,
  leaveWarning: "離開這頁的話，填好的捲尺數值會不見。",

  code: {
    intro: "請輸入 Kirby 給你的測試者代碼。",
    label: "測試者代碼",
    placeholder: "例如 P07-K7Q2M9",
    submit: "下一步",
    checking: "確認中…",
    invalid: "代碼不對，請再確認一次。",
    tooMany: "嘗試太多次了，請過一小時再試。",
    network: "連不上伺服器，請確認網路後再試一次。",
    participant: (p: string) => `你的代號是 ${p}`,
    /** Open mode: the id is made by this browser, so say how to keep it. */
    anonParticipant: (p: string) =>
      `你的代號是 ${p}。要求刪除資料時需要它，請截圖保存。`,
  },

  consent: {
    eyebrow: "資料測試者・約 5 分鐘",
    title: "幫 Palmate 量得更準",
    lead: "用捲尺量一次你的手，再拍一張照片。我們比對兩者的差距，用來改善量測。",
    /** The three points shown; the rest is behind `more` (same promises as v2). */
    points: [
      "記下：你量的手長、掌寬、App 量到的數值、掃描過程（嘗試次數、失敗原因）和手機型號。紀錄上只有你的代號和日期，沒有姓名、Email 或帳號。",
      `附上處理過的照片：只留手和參考物，去掉拍攝資訊，卡片會塗黑，存在不公開的地方，${TESTER_PHOTO_RETENTION_DAYS} 天後刪除。`,
      `隨時可以要求刪除：寄信到 ${TESTER_CONTACT_EMAIL}，附上你的代號。`,
    ],
    more: "完整說明",
    details: [
      "請只拍你自己的手。需年滿 18 歲。",
      "資料只用來改善 Palmate 量手的準確度。",
      "為了防止濫用，伺服器會短暫保存 IP 的雜湊值（不是原始 IP），約一天內清除。",
      `資料可能匯出到專案負責人的電腦，一樣 ${TESTER_PHOTO_RETENTION_DAYS} 天後刪除照片，你要求刪除時也一起刪除。`,
      "數值保留到我們刪除或你要求刪除。",
      "拍照完成會直接送出。不想附照片的話，可以在下一頁關掉，其他紀錄照常送出。",
      "用紙張時請先移開其他卡片和文件。",
    ],
    agree: "我已滿 18 歲，同意以上說明（包括附上照片）",
    next: "開始",
    reenterCode: "換一個代碼",
  },

  tape: {
    title: "用捲尺量一次",
    intro: "手掌朝下平放。單位是公釐（mm）。",
    hand: "量的是哪一隻手",
    left: "左手",
    right: "右手",
    handLength: "手長",
    handLengthHelp: "手腕橫紋（最靠近手掌那條）到中指指尖",
    handLengthPlaceholder: "例如 185",
    palmWidth: "掌寬",
    palmWidthHelp: "食指指根到小指指根，量在指根下方",
    palmWidthPlaceholder: "例如 70",
    mm: "mm",
    note: "填一次就好，之後每張照片都沿用。",
    required: "請填這一格。",
    invalid: "請填 50 到 300 之間的數字，最多一位小數。",
    handRequired: "請選左手或右手。",
    swapped: "掌寬比手長還大，兩格是不是填反了？",
    photo: "附上處理過的照片",
    photoOn: `只留手和參考物，${TESTER_PHOTO_RETENTION_DAYS} 天後刪除。`,
    photoOff: "照片留在手機上，其他紀錄照常送出。",
    next: "下一步：拍照",
  },

  scan: {
    giveUp: "這次放棄",
    /** In place of "photos stay on the phone" when the photo is sent. */
    photoNotice: `這張會附上處理過的照片，${TESTER_PHOTO_RETENTION_DAYS} 天後刪除。`,
    /** In place of the camera's privacy line when the photo is not sent. */
    noPhotoNotice:
      "照片留在手機上。會送出你填的捲尺值、掃描過程（嘗試次數、失敗原因）和 App 的量測結果。",
  },

  giveUp: {
    title: "放棄這一張？",
    body: "會送出：這張的嘗試次數、失敗原因和你填的捲尺值。不會送出照片，也不會送出 App 量到的數值。",
    confirm: "送出放棄紀錄",
    back: "回到拍照",
  },

  result: {
    sentTitle: "已送出，謝謝你",
    workingTitle: "正在送出",
    failedTitle: "這張還沒送出",
    gaveUpTitle: "已放棄這一張",
    /** After a sent shot: which one it was and why another helps. */
    count: (n: number) =>
      `這是第 ${n} 張。換個參考物或光線再拍一張，資料會更有用。`,
    gaveUpLead: "沒關係，換個位置或光線再試一次。",
    item: "項目",
    app: "App",
    tape: "你量的",
    diff: "差距",
    handLength: "手長",
    palmWidth: "掌寬",
    unitNote: "單位 mm。差距是 App 減去你量的值。",
    preparing: "正在處理照片…",
    sending: "送出中…",
    noPhoto: "這張照片沒辦法處理，所以沒有附上照片，其他紀錄照常送出。",
    failed: "送出失敗了，請確認網路後再試一次。",
    failedTooMany: "送出太多次了，請過一小時再試。",
    failedInvalid: "這筆資料有問題，送不出去。請再拍一次。",
    handMismatch:
      "拍到的手和你填的不是同一隻，所以這張沒有送出。請點相機畫面上方的手別換成正確的那隻手，再拍一次。",
    noReference: "這張沒有用 A4、Letter 或卡片量，所以沒有送出。請再拍一次。",
    failedCode: "測試者代碼已失效，請重新輸入。",
    /** Open mode: the server no longer takes shots (the page was closed). */
    failedClosed: "測試頁目前沒有開放，這張沒有送出。",
    failedUnavailable: "照片儲存暫時不能用。",
    sendWithoutPhoto: "不附照片送出",
    retry: "再試一次",
    another: "再拍一張",
    retake: "再拍一次",
    done: "完成",
    editTape: "修改捲尺數值",
    /** The photo switch again, for the next shot (it is otherwise on the tape page only). */
    nextPhoto: "下一張附上處理過的照片",
    reenterCode: "重新輸入代碼",
  },
} as const;

export type TesterCopy = typeof testerCopy;
