# 掃描追蹤補洞（2026-12-10，Claude 起草，未拍板 candidate）

**目的**：讓 PostHog 回答三個現在答不出來的問題：

1. 人是不是因為「手邊沒有 A4」而離開？
2. 卡片模式有沒有人用、成功率多少？
3. 從電腦和 App 內建瀏覽器（Threads、IG、LINE）進來的人，最後有沒有換到手機量完？

只改 `src/lib/contracts/analytics.ts`（Claude）和送事件的那幾行（builder）。不送任何手的數值、照片或個資，所有新欄位都是固定的選項值。

## 現況數據（PostHog，2026-10-11 到 12-10，含 Kirby 自己的掃描）

**流量**：

| 時間           | 每週訪客 | 每週量測成功 |
| -------------- | -------- | ------------ |
| 10/12 上線那週 | 410      | 61           |
| 11/16 起       | 約 40    | 3–4          |

- 11/09 那週有 492 個「直接進站、只看一頁 `/en/compare/*`」的訪客，幾乎可以確定是爬蟲，不算真實流量。
- 近 30 天流量來源：直接進站 222、Google 34、社群 17、其他搜尋引擎 7、AI 1。

**進到量測頁（`scan_entry_shown`）之後，依裝置分：**

| 裝置           | 人數 | 有開相機的人                                    |
| -------------- | ---- | ----------------------------------------------- |
| 手機           | 322  | 280（87%）                                      |
| 電腦           | 117  | 0（只顯示 QR code，之後去向不明）               |
| App 內建瀏覽器 | 109  | 0（Threads 約 59、IG 45、LINE 5；之後去向不明） |

**被拒絕的原因（`scan_rejected.codes`，依人數）：**

| 原因                       | 人數 |
| -------------------------- | ---- |
| `PAPER_NOT_FOUND`          | 122  |
| `PAPER_EDGE_HIDDEN`        | 54   |
| `PAPER_CURLED`             | 47   |
| `HAND_NOT_DETECTED`        | 27   |
| `MEASUREMENT_OUT_OF_RANGE` | 14   |
| `CARD_NOT_FOUND`           | 6    |

從這些數字可以看出：

- 手機使用者幾乎都會開相機，所以「沒 A4 就走」**在開相機前看不到**。
- 真正卡住人的是**拍照時找不到紙或紙不完整**，這類問題遠多於手的問題。
- 電腦和 App 內建瀏覽器加起來有 226 人（佔 41%），全部在追蹤上消失了。

## 缺口與提案

### G1：卡片模式量測成功時沒有送 `scan_measured`

**現況**：`EasyScanCamera.tsx` 卡片模式成功的那段寫著「No `scan_measured` event: its `paper` enum has no card value」。所以卡片模式的成功完全看不到，只看得到失敗（`CARD_NOT_FOUND`）。

**提案（contract）**：

- 在 `scan_capture_attempted`、`scan_measured`、`scan_rejected` 三個事件加上 optional 欄位 `reference: "a4" | "letter" | "card"`。
- `paper` 維持原本的意思，表示紙的四個角怎麼來的。卡片模式送 `paper: "detected"`（卡片外框是自動找到的）或 `"manual"`（手動放的）。

**要 Kirby 決定**：卡片模式的 `paper` 要沿用 detected/manual，還是另外加一個值。

### G2：選參照物這一步沒有事件

**提案**：新增事件 `reference_selected`。

- 欄位：`{ flow, from: ScanReference, to: ScanReference, device: AnalyticsDevice }`。
- 在 `selectReference` 真的切換時送出。被擋下的切換不送，例如拍照中切換，或測試者已宣告參照物。

這樣能看出有多少人從 A4 換成卡片，以及換了之後成功率有沒有變。

### G3：電腦和 App 內建瀏覽器的入口畫面沒有任何事件

**提案**：新增事件 `device_entry_action`。

- 欄位：`{ kind: "desktop" | "in-app", action: "open_external" | "copy_link" | "upload" | "manual_use" }`。
- 觸發時機：在 `DeviceEntry.tsx` 按下「用外部瀏覽器開啟」（目前只有 LINE 有這個按鈕）、複製連結、選照片上傳，或在電腦上手動輸入數值。

### G4：換到手機的人接不回來

**提案**：

- QR code 和外部瀏覽器連結的網址加上 `handoff=qr` 或 `handoff=inapp`。
- `scan_entry_shown` 加上 optional 欄位 `handoff: "qr" | "inapp"`，從網址讀取，讀完就從網址列移除。

這樣能算出電腦到手機、App 內建瀏覽器到一般瀏覽器各自的接續率。不需要 cookie，也不用把兩支裝置綁成同一個人。

### G5（可選）：排除內部流量

測試頁已經靜音（`ANALYTICS_MUTED_PATHS`），但 Kirby 和團隊在正式頁面上的掃描仍會算進去。

**提案**：網址帶 `?internal=1` 時，把旗標存進 localStorage，之後每個事件都帶 `internal: true`。PostHog 的「排除內部帳號」設定就用這個欄位。

## 驗收

- contract 的 zod schema 有單元測試：新欄位缺省時，舊事件照樣通過；不在選項內的值會被拒絕。
- `ga4.ts` 的欄位白名單同步更新，避免新欄位被 GA4 丟掉，或洩漏不該送的欄位。
- 卡片模式量測成功時，PostHog 能收到帶 `reference: "card"` 的 `scan_measured`（用 preview 環境手動驗證一次）。
- 隱私權政策提到的「使用流程事件」範圍不變：沒有新增任何數值、照片或識別資料。

## 不做

- 不改量測流程、文案和 UI。
- 不送任何毫米數值。
- 不加 session replay。

## 數據引出的產品問題（不在本規格範圍，列給 Kirby）

1. **App 內建瀏覽器流失**：109 人，主要從 Threads 和 IG 進來。對社群導流來說這是最大的漏洞。
   - 可行方向：入口畫面把「從相簿選一張照片」放到最前面（上傳已經支援）。
   - 另一個方向：Threads 和 IG 也提供外部瀏覽器的引導，目前只有 LINE 有。
2. **紙張偵測失敗是被拒絕的主因**（122 人）。這比 TrueDepth 更直接支持「降低參照物門檻」（卡片、或不需要參照物）的方向。G1 和 G2 上線兩週後，就能用數據比較 A4 和卡片的成功率。
