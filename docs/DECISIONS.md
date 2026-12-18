# 決策紀錄（Decision Log）

> 給下一次對話（人或 AI）快速接手用。每條決策都寫「決定了什麼」＋「為什麼／怎麼套用」。
> 細節規格看 `specs/`，實作計畫看 `plans/site-ops-expansion/`，澄清問答原文看 `specs/clarify/2026-11-16-1046.md`。
> 最後更新：2026-12-18（草稿報價單編輯＋MCP update_quote）

---

## 0. 目前狀態（先看這裡）

- 分支：`main`（2026-11-18 已上線；GitHub `s0985514623/site-manage`，push main 自動部署）
- 第 0～6 階段＋兩個追加功能已完成並 commit：
  | Commit | 內容 |
  |---|---|
  | `bee34b4` | 第 0 階段：Vitest 測試基礎 |
  | `9bcec8c` | 第 1 階段：migration 0001、報價單可不綁網站 |
  | `757e014` | 第 2 階段：專案、里程碑、專案管理日曆、轉維運、專案報價 |
  | `49d8218` | 第 3 階段：寄送模式、手動寄出、報價與收款追蹤 |
  | `ec6eade` | 第 4 階段：LINE 查詢與快速新增專案 |
  | `1006e28` | 第 5 階段：週報、8 支排程心跳、systemd timer |
  | `cd749bc` | 第 6 階段：PHP 外部監控腳本 |
  | `ff36bdd` | 追加：專案多段自訂時程（跨日事件同步日曆） |
  | `d7ae681` | 追加：報價單自動用印（乙方大小章） |
- 驗證狀態：219 個測試通過、規格範例覆蓋 139/139、`npm run verify`、build、lint 皆通過。
- **已上線（2026-11-18）**：https://site-manager.ren-codes.com ，版本 `0cbe4d4`。
  - 本機資料（20 客戶、23 網站、31 服務、22 聯絡人、19 帳密、大小章、設定、報價單 261118）已用 data-only pg_restore 匯入正式庫。
  - 正式環境的 `ENCRYPTION_KEY` 沿用本機的（才能解開匯入的帳密）；`AUTH_SECRET`、`CRON_SECRET` 為 VPS 新產生。
  - LINE 改用**新的官方帳號**（webhook 指向正式站，rich menu 已建立）。
  - 9 支 systemd timer 已啟用；`/api/cron/*` 由 Caddy 對外回 404。
  - **之後資料以正式環境為準**，本機只做開發測試，不會同步上去。

---

## 1. 產品方向（使用者原始目標）

1. 管理既有網站客戶，到期前自動建立報價單，由使用者手動寄出（未來可改為 LINE 確認後自動寄）。
2. 建立新專案並連結 Google Calendar 做專案管理。
3. 除網頁後台外，也能透過 LINE 查詢／新增／管理。
4. 盡可能自動化、減少人工遺漏。

**使用者只有一人**（單一使用者，不做多帳號權限）。

---

## 2. 功能決策

### 報價與寄送
- **寄送模式開關**：手動寄出 ↔ LINE 確認後自動寄。設定欄位 `settings.auto_send_enabled`。
  - D1：既有安裝升級後**維持自動寄**（migration 0001 末尾 `UPDATE settings SET auto_send_enabled = true`）。
- 手動模式下由後台按「寄出」，系統經 Resend 寄出（不是使用者自己用 Gmail 寄附件）。
- 寄送採「先搶佔（conditional UPDATE）再寄，失敗釋放」，防止重複寄送／重複收款。
- 專案也可以產生報價單 → `quotes.site_id`、`anchor_date` 改為 nullable，新增 `project_id`；CHECK 至少有網站或專案其一。
- **手動開立續約報價單**（2026-11-18 追加）：網站頁「服務項目」卡片右上、到期總表每個網站最早可報價那列有按鈕。
  - 與排程共用 `groupForSite`（視窗合併、售價、幣別檢查），但**不檢查觸發天數**；產生後停在 `draft`、**不推 LINE**，直接跳到報價單頁由管理者寄出。
  - 失敗：`NOT_FOUND`、`NO_RENEWABLE_SERVICE`（沒項目／沒售價／合計 0／已被涵蓋）、`MIXED_CURRENCY`。
  - `createQuoteForGroup` 認領服務改為條件式（`current_quote_id IS NULL`），連點或與排程同時跑不會開出重複報價單。
  - **開立表單**（2026-12-03 追加，分支 `feat/renewal-quote-options`）：按鈕改成打開表單，列出所有未被涵蓋的代管項目（沒售價的也列），預設勾選排程視窗會合併的那幾項。每項「續約期數」預設 1（年繳 = 1 年，上限 10）、單價預設售價，都可改；只影響這張報價單，不回寫服務項目售價。明細 `quantity` = 期數、`period_end` = 到期日 + 期數 × 週期。
  - 「標記已續約」改用明細的 `period_end` 當新到期日（多年報價才推得對），舊單沒有才退回推一個週期。排程擬草稿維持一期、不變。
- **手動建立報價單**（2026-12-17 追加，分支 `s0985514623/feat-manual-quote`）：報價單列表右上「新增報價單」→ `/quotes/new`（可帶 `?clientId=`／`?siteId=`／`?projectId=` 預選）。
  - **可以只掛客戶**（owner 決定 Q1）：migration 0012 移除 CHECK `quotes_site_or_project`。只掛客戶時「報價單標題」必填，PDF 檔名 `報價單v<單號>_<客戶>`、信件主旨與 LINE 確認訊息用標題（LINE 標籤「項目」）。掛專案時網站跟著專案。
  - 單號沿用 `YYMMDD`／`YYMMDD-2`，可自填，重複回 `QUOTE_NO_TAKEN`（Q2）；同時建立撞到唯一索引時自動重算編號。
  - 開立日、有效期限、稅別、幣別、交付方式、備註、條款可自訂（預設吃設定）；明細可增減列、可填規格說明、可從方案範本帶入（只補空白欄位）。
  - 合計 0 元允許（贈送項目），表單與報價單頁顯示提醒（Q6）。0 元報價單不進收款追蹤（`registerPayment` 不收 0 元，否則同意後會每 3 天提醒、永遠停不下來）。
  - **不涵蓋代管服務項目**、不碰 `current_quote_id`（Q5）；要續約用「開立續約報價單」。不做轉訂單（Q3）。草稿明細編輯原列下一期（Q4），2026-12-18 已做，見下方「編輯草稿報價單」。
  - 建立後停在草稿、不推 LINE、不寄信，稽核 `quote.created_manually`。「從專案產生報價草稿」改走同一套 `createGeneratedQuote`（行為不變，稽核仍為 `quote.created_from_project`）。
  - 「續約報價」判斷（`isRenewalQuote`）改為：綁網站、非專案，且有到期錨點或是上傳的 PDF。手動建立的報價單（沒有錨點）信件、PDF 檔名、LINE 訊息都不寫「續約」。
  - 未收款追蹤：沒有錨點的報價單（手動建立、只掛客戶、上傳在網站底下）比照專案報價，客戶同意後 14 天起提醒。
- 防漏四件套全做：報價追蹤（`quote_followup_days`）、收款追蹤（`paid_on`/`paid_amount`）、排程掛掉告警、每週週報。

### 編輯草稿報價單（2026-12-18 追加，分支 `s0985514623/feat-quote-edit`）
- 報價單頁「編輯」→ `/quotes/[id]/edit`；MCP `update_quote`。兩邊共用服務層 `updateQuote`（`src/server/quotes/edit.ts`，規則寫在檔頭），規格 `specs/features/quote/管理者編輯草稿報價單.feature`、`specs/features/mcp/AI透過MCP修改報價單.feature`。計畫與 owner 決定見 Orca 計畫檔 `plan-quote-edit.md`、`decisions-quote-edit.md`。
- **owner 決定**：
  - Q1 只有草稿、等你確認可以改（且沒寄出、沒收款、沒發票）。等你確認的單存檔時同一個交易退回草稿、`line_pushed_at` 清空、作廢未使用的 LINE token、涵蓋服務退回 `drafted`。
  - Q2 改完不重推 LINE、不寄信，由管理者在後台按寄出。
  - Q3 續約單移除續約明細 = 該服務放回待處理（同刪除報價單）；頁面提示排程之後可能再開草稿、客戶不續請停用服務。至少要留一列續約明細。
  - Q4 續約單可加非代管的自由明細；標記已續約只推進代管項目。
  - **Q5 上傳的 PDF 報價單不能編輯**（與計畫建議不同）：後台不顯示編輯、直接打網址導回報價單頁，服務層與 MCP 回 `INVALID_QUOTE_STATUS`。
  - Q6 已寄出的單不能改回草稿，取消後重開。
  - Q7 修改歷史只記稽核 `quote.updated`（`fields`、`totalBefore`、`total`、`itemsAdded/Removed/Changed`、`released`、`revertedToDraft`，皆在 MCP `list_activity` 白名單），不做版本還原、不顯示歷史卡片。
  - Q8 同一輪做 MCP `update_quote`。Q9 一般報價單可以換客戶，網站／專案要跟著換成新客戶的，頁面提示收件人會變。Q10 改開立日不自動重編單號。Q11 擋同時編輯。
- **兩種編輯模式**：一般單（手動、專案、MCP 建立）表頭與明細全部可改，驗證與手動建立共用 `src/server/quotes/validation.ts`；續約單（明細有 `service_id`）客戶／網站／專案／幣別鎖定，續約明細數量 = 期數（1～10 整數）、單位鎖定，`period_end` 與「使用期間」那行用 `renewalPeriod()` 重算（標記已續約靠它推到期日）；移除錨點那列時錨點改為剩下最早到期的，匯款期限若是系統原文就跟著重算。
- 明細整份取代：既有列帶 `itemId`（保留 id），新列不帶，順序即排序；`service_id` 不能從外部指定。金額用這張單自己的稅率重算。
  - **MCP 防漏傳**（Code Review S2）：`update_quote` 傳 `items` 時 `expectedUpdatedAt` 必填，要刪除的既有列必須列在 `removeItemIds`；既有列沒出現在 `items`、也不在 `removeItemIds` 時整個呼叫回 `INVALID_ARGUMENT`，不會默默刪除（AI 常只傳要改的那一列）。`removeItemIds` 只能和 `items` 一起傳；回傳 `itemsRemoved`。只改表頭時 `expectedUpdatedAt` 仍是選填。後台表單一定送整份明細，不需要這個保護。
- 文字欄位的換行一律統一成 `\n`（服務層 `updateQuote` 與兩個表單解析都做）：瀏覽器送出 textarea 是 `\r\n`，不統一的話原樣存檔也會被判定為有變更，等你確認的單被退回草稿（Code Review S1）。
- 續約明細改期數時，期間以這張單原本的起日推算（`period_start` 前一天當作到期日），開單後服務頁改過到期日也不會起訖對不上；編輯頁的預覽用同一個基準（Code Review L1）。
- **樂觀鎖**：版本 = `quotes.updated_at` 的 ISO 字串（不加欄位、**不需要 migration**）；交易內 `SELECT … FOR UPDATE` 後在 JS 比較，不符回新違規類型 `QUOTE_MODIFIED`。後台必帶，MCP 選填（`get_quote` 的 `updatedAt`）。
- PDF 本來就是即時渲染、不快取，改完檢視或寄出的就是新版。
- **與寄出／LINE 的併發**（Code Review M1、M2，`tests/regression/quote-edit-race.test.ts`）：
  - 寄出（`sendQuoteToClient`）的搶佔改成交易內 `SELECT … FOR UPDATE` 再改狀態，與編輯互斥；**搶佔成功之後才讀報價單與收件人**（之前是搶佔前讀，和換客戶的編輯同時發生時會寄給舊客戶、內文是舊合計）。搶佔後發現沒有收件人就還原狀態、回 `NO_RECIPIENT`。
  - LINE 的確認與取消只作用在 `pending_approval`：`sendQuoteToClient(…, { fromStatuses: ['pending_approval'] })`、`cancelQuote(…, { fromStatuses: ['pending_approval'] })`（條件式 UPDATE）。token 消耗之後、搶佔之前報價單若被編輯退回草稿，LINE 路徑撲空、回覆「狀態已經變更」，不寄出也不作廢草稿。後台寄出仍可從草稿或等你確認寄出；後台取消可取消草稿、等你確認、已寄出、已同意。
  - LINE 寄信失敗時「退回草稿」改成只在狀態仍是 `pending_approval` 時才做（之前會把已被後台寄出的單改回草稿）。
- **與計畫的差異**：上傳單編輯（原 T4）不做（Q5）；`/quotes/new` 與編輯頁共用選單資料 `src/app/(dashboard)/quotes/_form-options.ts`；MCP 表頭欄位傳 `null` = 清空。
- **已知問題（未修）**：條款清空後 PDF 仍印設定頁的條款——`quote.terms` 空字串存成 `null`，而 PDF 是 `quote.terms ?? settings.quoteTerms`。手動建立也一樣，之後另案處理。先把表單提示改成符合實際行為（建立：「清空也會印設定頁的條款」；編輯：「留空 = 印設定頁的報價條款」），編輯頁條款欄不再預填設定頁條款，避免存一次就把設定頁條款快照進報價單（Code Review L2）。
- **Code Review 低優先未做**：L3 一般單換專案時標題維持舊專案名稱（存的是 `project_name`），需要時手動改標題；L4 續約單清空標題回到網站名稱，不是排程原本的「<網站>續約」。L5（編輯頁明細排序加 `id` 次序）已修。

### 報價單付款方式（2026-12-18 追加，分支 `s0985514623/feat-payment-terms`）
- 起因：艾連盟草稿 261218、261218-2 的條款寫「頭款 50%、尾款 50%」，PDF 付款方式卻印「一次付清」——原本是寫死在 `QuoteDocument.tsx`，`paymentNote`（匯款期限）、`deliveryMethod`（交付方式）、設定頁都控制不了。
- 新欄位 `quotes.payment_schedule jsonb`（migration 0014，只加可空欄位、不回填）：`null` = 一次付清（既有單據顯示不變），`[{label, percent}]` = 分期。規則與金額計算在 `src/lib/payment-schedule.ts`（前後端共用），驗證 `checkPaymentSchedule`（`src/server/quotes/validation.ts`，建立與編輯共用）：2～6 期、名稱必填（最多 20 字）、百分比 1～99 整數、合計 100。規格 `specs/features/quote/報價單付款方式.feature`。
- **owner 決定**（全部照建議）：
  - Q1 分期印「名稱 百分比%　金額」，金額 = 總額 × 百分比取整數元，**尾差依最大餘數法分配**（加總一定等於總額、每期不為負；一般情況等於四捨五入、最後一期吃尾差；Code Review 修正：原本「最後一期 = 總額減前面各期」在總額極小時會變負數）。PDF 標籤欄太窄，期別名稱放在值裡、標籤一律「付款」。
  - Q2 **不做分期收款追蹤**。Q3 不做設定頁預設範本，表單選「分期」時預填頭款 50／尾款 50。Q4 只能改還沒寄出的單（同編輯草稿規則）。
- **限制（owner 知情）**：登記收款仍是整張一次（`paid_on`／`paid_amount`）。**登記第一期收款即視為整張已收**：狀態變已同意、未收款提醒（`runPaymentFollowup` 只看 `paid_on IS NULL`）就停了，尾款不會再提醒，要自己記得追。需要逐期收款與提醒時另開功能（要改收款資料結構，估 1–2 天）。
- 入口：後台新增報價單與編輯草稿共用表單的「付款方式」區（一次付清／分期，可增刪期別、即時顯示合計與每期金額）；新增報價單也多了「匯款期限」欄。MCP `create_quote` 加 `paymentSchedule`、`paymentNote`；`update_quote` 加 `paymentSchedule`（省略不動、`null` 改回一次付清）；`get_quote` 回傳 `paymentSchedule`。編輯時改付款方式記在稽核 `quote.updated` 的 `fields`（`paymentSchedule`）。
- 比對變更時逐欄取值（jsonb 會重排物件鍵），表單原樣存檔不算變更、不會把等你確認的單退回草稿。

### 報價單狀態篩選（2026-11-26 追加）
- 報價單列表上方有狀態篩選（全部＋7 種狀態，各帶張數），用 `?status=` 網址參數，跟專案列表同一種做法。
- 「已完成」（2026-11-30 追加）：已同意＋已收款＋已開發票 = 已完成。**不存成狀態欄位**，由 `displayQuoteStatus`（`src/lib/quote-display.ts`）推導，清除發票紀錄就自動回到「已同意」。列表、報價單頁、專案頁、網站頁的狀態標籤都用它。
- 報價單列表預設「未完成」：排除已完成與已結束（拒絕、取消、逾期）。其他篩選：各狀態（含 `?status=completed`）、已收款未開發票、已開發票未收款、全部（`?view=all`）。
- 專案列表預設只顯示進行中與待驗收；待開始、已完成點狀態篩選看，「全部」為 `?view=all`。點類別篩選時顯示該類別所有狀態。

### 網站監控預設開啟（2026-11-26 追加）
- 新增網站（含專案轉維運建立的網站）有填網址就自動開存活監控；沒網址維持關閉。
- 使用者選擇**只套用新網站**，既有網站不批次打開。

### AI 助理 API（2026-12-01 追加）
- 目的：使用者在外面用 AI 助理（Orca / Claude Code）處理客戶網站時，助理先查「有哪些網站、哪家主機、有沒有測試站、有哪些登入入口」。
- `GET /api/agent/sites`，`Authorization: Bearer <權杖>`，**唯讀**。欄位逐一挑選（`src/server/agent/sites.ts`）：**不含密碼／密文、售價、報價、聯絡人、自由備註**（備註可能順手記了帳密）；只有 DNS 筆記例外。
- 權杖在設定頁「AI 助理 API」產生／重新產生／撤銷，**存資料庫不放環境變數**（不必連 VPS 改 `.env`）。只存 sha256（`settings.agent_token_hash`），明文只顯示一次；沒有權杖時端點一律 401。
- 每次查詢寫稽核紀錄 `agent.sites_listed`（actor = `agent`）。
- 不做 AI Gateway（使用者決定）：AI 的操作由本機 Orca 執行，這支 API 只提供清單。要讓 AI 取得密碼是另一個決定，目前**不開放**。
- 網站新增「測試站網址」（`sites.staging_url`，選填）：多數 A2 共享主機的網站沒有測試站，留空；API 回 `stagingUrl: null`，代表變更只能直接動正式站。

### MCP（2026-12-18 追加，分支 `s0985514623/feat-orca-mcp`，階段 0 地基）
- 目的：讓 Orca / Claude Code 的 AI 助理透過 MCP 讀寫系統資料。計畫與 owner 的 Q1–Q10 答案見 Orca 計畫檔 `plan-orca-mcp.md`。
- **端點**：正式站 `POST /api/mcp`（Streamable HTTP、stateless、JSON 回應，SDK `@modelcontextprotocol/sdk` 的 `WebStandardStreamableHTTPServerTransport`）；GET／DELETE 回 405；body 上限 256KB；`proxy.ts` 的 `isPublic()` 放行。
- **權杖**：新表 `api_tokens`（migration 0013）：可多支、`read`／`read_write`、只存 sha256、明文 `sm_api_*` 只顯示一次、撤銷 = 設 `revoked_at`（保留紀錄）、每次驗證更新 `last_used_at`。設定頁「MCP／API 權杖」卡片產生／撤銷。
  - 驗證失敗回 401，**不解析 body**。唯讀權杖**不註冊寫入工具**（tools/list 看不到），執行前再檢查一次。
  - 舊的 AI 助理權杖（`settings.agent_token_hash`）**不能**連 MCP；但 `/api/agent/sites` 也接受 API 權杖（Q10：site-ops skills 可先換權杖，之後改用 MCP；原端點這一輪不刪）。
- **v1 不提供任何刪除工具**（Q3）：工具名稱 `delete_` 開頭會在註冊時直接丟錯。
- **稽核**沿用 `activity_logs`（Q4）：讀取工具每次呼叫記 `mcp.read`（`{ tool, count }`，不記內容）；寫入由服務層記，actor = `mcp:<權杖名稱>`。
- **工具骨架**：`src/server/mcp/`。`registry.ts`（`defineTool`、權限、稽核、錯誤格式）、`server.ts`（instructions 帶今天日期）、`handler.ts`（驗證→建 server）、`tools/index.ts` 彙整 `tools/read.ts`（線 R）、`tools/write-clients-sites.ts`（線 W1）、`tools/write-projects.ts`（線 W2）。各線只改自己的檔案。
  - 業務失敗：服務層回 `ActionState` 用 `ensureOk()` 轉成 `ToolError` → `isError`「訊息（VIOLATION_TYPE）」；其他例外只回「系統錯誤，請稍後再試」。
- **客戶／網站服務層**：寫入邏輯從 server action 抽到 `src/server/clients.ts`、`src/server/sites.ts`（patch 語意：沒傳 = 維持原值、空字串 = 清空；網站不能換客戶）。action 只剩 FormData 解析＋revalidate／redirect，行為以 `tests/regression/client-site-actions.test.ts` 鎖住（舊版與新版 action 都通過同一組測試）。
- 讀取回傳（Q6）：客戶／網站自由備註、聯絡人 email／電話**要回傳**；帳密密文、EPP Code、權杖、檔案本體**永不回傳**（線 R 的 dto.ts 負責）。
- 報價（Q7）停草稿不寄出；範圍（Q8）含聯絡人、里程碑，不含服務項目／收款／發票／轉維運；新網站專案改完成（Q9）回 `handoverRequired: true` 並提示到後台。
- **工具清單（2026-12-18 三條線整合後共 29 支；加上 update_quote 後 30 支）**：唯讀權杖看得到 17 支讀取；讀寫權杖再加 13 支寫入；沒有 `delete_` 工具（`tests/features/mcp/MCP權杖與驗證.test.ts` 鎖住完整清單）。
  - 讀取（線 R，`tools/read-*.ts`）：`search`、`list_clients`、`get_client`、`list_contacts`、`list_sites`、`get_site`、`list_services`、`list_projects`、`get_project`、`list_milestones`、`list_updates`、`list_quotes`、`get_quote`、`get_invoice_period`、`list_reference_data`、`list_activity`；加上地基的 `whoami`。回傳都經過 `src/server/mcp/dto.ts` 白名單；「所有讀取工具不回傳敏感欄位」測試對照全部 access = read 的工具（含 `whoami`），新增讀取工具沒補參數會失敗。
  - 寫入 W1（`tools/write-clients-sites.ts`）：`create_client`、`update_client`、`create_contact`、`update_contact`、`create_site`、`update_site`。
  - 寫入 W2（`tools/write-projects.ts`）：`create_project`、`update_project`、`add_milestone`、`update_milestone`、`add_update`、`create_quote`、`update_quote`（2026-12-18 追加，見「編輯草稿報價單」）。
  - **與原計畫的差異**：W1 的 `save_contact` 拆成 `create_contact`／`update_contact`（服務層 `src/server/clients.ts` 新增 `createContact`／`updateContact`，`saveContact` 改回傳 id）；W2 的 `set_project_status` 併入 `update_project`（不能改客戶，見下方 P1；傳 `status`，new_site 改完成時回 `handoverRequired`），`toggle_milestone` 併入 `update_milestone`（傳 `done`）。讀取多了 `list_contacts`、`list_milestones`。
- **Code Review 後補強（2026-12-18）**：
  - 權杖名稱不可和任何既有權杖（含已撤銷）重複：稽核 actor 是 `mcp:<名稱>`，重名就追不到是哪一支。
  - body 上限改成邊讀邊累計，超過 256KB 立即中止回 413（Content-Length 謊報或 chunked 都擋得住）。
  - `list_activity` 的 `detail` 只回白名單欄位、值只收字串／數字／布林（或其陣列）；`gcal.*` 整筆不回（日曆 ID）、`error`／`errors` 不回、`quote.send_failed` 的 `reason` 不回。新記的 detail 欄位要加進 `dto.ts` 的 `ACTIVITY_DETAIL_KEYS` 才會回給 AI。
  - id 統一：registry 在執行工具前檢查 `ID_LABEL` 列的 id 參數（含巢狀 `items[].planId`），不是 UUID 一律回「找不到這個…（NOT_FOUND）」，所有工具一致。
  - 工具參數一律 strict：多傳沒定義的參數（打錯字、或刻意不開放的欄位）直接參數錯誤，不默默忽略。
  - **owner 決定（P1）：MCP 不能改專案所屬客戶**。`update_project` 沒有 `clientId` 參數，傳了就是參數錯誤；後台編輯專案照舊可以改客戶。
  - 讀取失敗不記 `mcp.read`（L3）維持現狀，之後再評估。
- 連線：`claude mcp add --transport http --scope user site-manager https://site-manager.ren-codes.com/api/mcp --header "Authorization: Bearer <權杖>"`；Orca bot 沿用 Claude Code 的 MCP。

### AI 連 Kinsta 網站（2026-12-01 追加）
- `kinsta-site-ops` skill（`.claude/skills/kinsta-site-ops/`）：SSH + WP-CLI 做列網站、唯讀健檢、自行打包備份、更新、清快取。
- **只用 SSH，不用 Kinsta API**（使用者決定）：使用者在 MyKinsta 是被授權的網站層級帳號，沒有 Company settings，建不了 API key。所以 MyKinsta 後台的備份／還原點、正式站 ↔ 測試站推送、自動列出網站都不做，需要時使用者自己到後台操作。`.env.local` 的 `KINSTA_API_KEY`／`KINSTA_COMPANY_ID` 留空，之後拿到 key 才用得上。
- 專用金鑰 `~/.ssh/id_ed25519_kinsta`（**無 passphrase**，只給 Kinsta；外流時到 MyKinsta 刪公鑰）。原本的 `id_ed25519`（VPS）不共用。
- Kinsta 每個網站、每個環境各一組連線，記在 `~/.ssh/config`，別名 `kinsta-<站名>`（測試站加 `-stg`）。新增網站＝使用者貼 MyKinsta 的 SSH 指令。已接：時時醫美（`kinsta-shishibeauty`）、築苗園區（`kinsta-newdream`）、晶好購（`kinsta-silkslife`、`kinsta-silkslife-stg`）、無限創意測試站（`kinsta-williamwong5-stg`）。**無限創意正式站（`kinsta-williamwong5`）只有 SFTP**：對方只給帳號密碼，登入後不能跑指令（實測 `exec request failed`），所以只能傳檔，健檢／備份／WP-CLI／清快取都做不到，這類工作先在它的測試站做。使用者決定把密碼存在主 checkout 的 `.env.local`（`KINSTA_SSH_PASSWORD_WILLIAMWONG5`，明文、git 忽略），由 `kinsta-askpass.sh` 交給 ssh；臨時指令一律走 `kinsta-ssh.sh`／`kinsta-sftp.sh`。
- 攔截 hook 沿用 `.claude/hooks/a2-guard.mjs`（檔名沒改），靠指令裡的 `kinsta` 字樣辨認，所以連 Kinsta 一律用別名、不直接打 IP。

### 只有 SFTP 的網站：路可（2026-12-03 追加）
- 路可主機只開放 SFTP（能傳檔、不能跑指令），而且**每個網站的 IP 不一定相同**，所以連線資訊記在「網站」上而不是主機商上。
- 網站新增三個選填欄位（migration 0009）：`sites.sftp_host`（主機 IP）、`sftp_port`、`sftp_user`。表單驗證：填了埠號或帳號就要有 IP；埠號 1–65535。
- `/api/agent/sites` 每個網站多回 `sftp: { host, port, username } | null`。**密碼仍然不進 API**（使用者決定，維持先前「API 不含任何密碼」）：放主 checkout 的 `.env.local`，一站一行 `SFTP_PASSWORD_<網域大寫，非英數換成 _>`。
- `sftp-site-ops` skill（`.claude/skills/sftp-site-ops/`）：`sftp-sites.sh` 列出有填 SFTP 的網站與密碼是否已設定（自動放行、不連主機）；`sftp-run.sh <網域> '<指令>'` 執行 SFTP 批次（每次確認，`rm` 搭配萬用字元直接拒絕）。新增路可網站＝在系統填三個欄位＋`.env.local` 加一行密碼，不用改 `~/.ssh/config`。
- **路可各站統一一組密碼**（使用者決定，2026-12-03）：`.env.local` 的 `LUKE_SERVICE_SFTP_PASSWORD`。腳本先找該網站專用的 `SFTP_PASSWORD_<網域>`，沒有才用主機商共用的；靠 site-manager 的主機商名稱「路可」比對，所以路可網站的主機服務項目要把主機商填對。已實測 BCST-BLOG（`ren@45.250.255.229`，網站根目錄 `/html`）可連。
- 沒有測試站也沒有還原點：改檔前先下載原檔留底，要換掉的資料夾先改名成 `.bak-<日期>`。
- 無限創意正式站（Kinsta、同樣只有 SFTP）沒有併過來，仍走 `kinsta-sftp.sh`。

### 供應商下拉選單（2026-12-03 追加，分支 `feat/service-providers`）
- 服務項目的「供應商」從自由輸入改成下拉選單，選項在設定頁「供應商」卡片新增／改名／排序／設定適用類型／刪除（`providers` 表，migration 0010）。
- 預設：主機 A2、Kinsta、路可（**鎖定**），網域 Gandi、GoDaddy、Cloudflare（網域＋CDN）、HiNet、精立。migration 同時把既有名稱的大小寫統一（`kinsta`→`Kinsta`、`godaddy`→`GoDaddy`…）。上線前查過正式站主機供應商只有 A2／路可／kinsta，全部對得上。
- `services.provider` **仍存名稱文字、不改 FK**：AI 助理 API 與三個 site-ops skill 靠名稱判斷主機商。改名時同一個 transaction 更新服務項目上的名稱；名稱不分大小寫不可重複。
- **鎖定**（`providers.locked`）：A2、Kinsta、路可不能改名、不能刪除（`PROVIDER_LOCKED`），因為 skill 靠名稱辨認，路可的共用 SFTP 密碼也靠「路可」對應。排序與適用類型仍可改。
- **適用類型**（`providers.service_types`，空 = 全部）：服務項目表單依目前選的類型只列出適用的供應商（`ProviderSelect` client 元件，跟著類型選單切換）。
- 還有服務項目在用的供應商不能刪除（錯誤訊息帶項目數）。
- 目前的值不在清單或不適用該類型時，選單仍列出它（不在清單的標「（不在清單）」），存檔不會被清掉。
- 轉維運表單每一列也有供應商選單（依該列類型過濾），建立的服務項目帶上供應商。

### A2 網站安全強化（2026-12-04 追加）
- 每個 A2 網站放 mu-plugin `wp-content/mu-plugins/ren-hardening.php`（母檔在主機 `~/backups/_hardening/`）：`DISALLOW_FILE_EDIT`、關閉 xmlrpc 與 pingback、未登入時移除 `/wp/v2/users`、`?author=` 轉回首頁。刪檔即復原；新網站上線也放一份。
- 選 mu-plugin 而非改 `wp-config.php`：不動設定檔、可一次復原、所有站同一份。
- Elementor Pro 沒授權的站，Elementor 本體不超過 Pro 版本（舊 Pro 配新本體會壞版面）；要升級需先續購 Pro。
- 九如、ren-codes 已關 `WP_DEBUG`／`WP_DEBUG_LOG`（Deprecated 洗出 400MB+），舊 log 封存在 `~/backups/<站>/debug-*.log.gz`。
- 不在範圍：sonax（已轉址到 shop.sonax.com.tw）、Livacademy（closed）、digiyouth（外部連不到）。

### 近況（2026-11-24 追加）
- 專案頁與網站頁各有「近況」對話串：每則文字＋最多 10 張圖片（合計 10MB），依時間由舊到新、最新在最下面。
- 圖片只收 JPG／PNG／WebP（瀏覽器能直接顯示）；送出前在瀏覽器把大圖縮到長邊 1920px 的 JPEG。可貼上、拖曳圖片，Ctrl+Enter 送出。
- 存資料庫（`updates`、`update_images`，bytea），隨資料庫備份；圖片走 `/api/update-images/[id]`，需登入。
- 只能新增與刪除，不做編輯。刪除專案或網站時近況一併刪除。

### 上傳報價單（2026-11-24 追加）
- 專案頁「報價」卡片、網站頁「報價單」卡片可上傳自己做好的 PDF，建成正式報價單（`quotes.source = 'uploaded'`，檔案在 `quote_files`）。
- 沒有明細，只記合計（`tax_mode = none`、subtotal = total）。單號留空自動編號，自填重複回 `QUOTE_NO_TAKEN`；有效期限留空依 `quote_valid_days`。
- 「檢視 PDF」與寄信附件都用上傳的原檔（`renderQuotePdf` 開頭分流）。
- 可勾「我已經自己寄給客戶」→ 直接 `sent`＋`sent_at`，進入追蹤未回覆；不勾則是草稿，走原本寄送流程。
- 上傳的報價單不涵蓋服務項目。綁網站的上傳單在報價單頁有獨立的「標記已續約」：由管理者勾選該網站要推進的項目（我方代管、未停用、未被其他單涵蓋），一張單只能標記一次（以 activity_logs 的 quote.renewed 判斷）。（2026-11-30 修正）

### 發票（2026-11-30 追加）
- 「已開發票」與收款各自登記、順序不限（2026-11-30 修正：有些客戶要先開發票才能請款）。報價單是已寄出／客戶已同意／已收款就能登記：開立日（必填、不可晚於今天）＋發票號碼（選填）。存在 `quotes.invoiced_on`／`invoice_no`，號碼統一存成 `AB12345678`（顯示 `AB-12345678`）。打錯可「清除發票紀錄」，只清系統紀錄不作廢發票。
- 一期 = 兩個月（1–2 … 11–12 月），以單月 1 日表示。新頁面 `/invoices` 登記每期字軌（`invoice_tracks`，同期同字軌號碼不可重疊，一段最多 10,000 張）。
- 號碼唯一性以**同一期**判斷，不設全域唯一：字軌每年會重複配發。該期有登記字軌時，號碼必須落在字軌內；沒登記字軌就不檢查。
- 空白未使用號碼 = 該期字軌範圍 − 該期報價單上登記的號碼（以開立日判斷期別）。報價單頁登記時自動帶入本期下一個空白號碼。
- 內建排程 `invoice-blank` 每週一 09:00 跑（migration 0007 種下），只有**單月的第一個週一**才推上一期的空白號碼（LINE，失敗改 Email），同一天不重複。上一期沒登記字軌也照推，提醒去補登記。
- 「已收款未開發票」出現在：報價單列表篩選（`?invoice=pending`）、列表上的標籤、每週週報。
- 「已開發票未收款」：報價單列表篩選（`?invoice=unpaid`）與標籤；未收款追蹤與週報的未收款清單在單號後加「（已開發票）」。登記發票不改報價單狀態。
- **作廢發票號碼**（2026-12-17 追加，分支 `feat-invoice-void`，migration `0011_invoice_voids`，規格 `specs/features/invoice/作廢發票號碼.feature`）：
  - 不呼叫外部電子發票 API（使用者決定），發票在系統外作廢，系統只登記到 `invoice_voids`（號碼、期別、原開立日、作廢日、原因、報價單快照：單號／客戶名稱／金額）。
  - 報價單頁「收款與發票」：有號碼的發票才有「作廢發票」（原因必填；作廢日 ≤ 今天、≥ 開立日）。作廢後報價單 `invoiced_on`／`invoice_no` 清空回到「未開發票」，可用**新號碼**重新登記；同一張單可以作廢多次，頁面列出作廢紀錄。只有開立日沒號碼的紀錄不能作廢，請用「清除發票紀錄」。
  - **作廢期限**：作廢日晚於次期第一個月 15 日（營業稅申報期限）硬性擋下 `VOID_PERIOD_CLOSED`，提示改開折讓（`voidDeadline`，`src/lib/invoice.ts`）。
  - 作廢過的號碼同一期**永遠不能再用**（`recordInvoice` 擋「已作廢」）、不算空白號碼（`periodSummary`、`suggestInvoiceNo`、`invoice-blank` 都排除）。不同期（字軌重配）可以用。同期同號碼只能作廢一次（唯一索引，`INVOICE_ALREADY_VOIDED`）；連點／兩分頁同時送出靠條件式 UPDATE（`invoice_no = 原號碼`）只會成功一次。
  - 沒有對應報價單的號碼（印壞、開錯）在 `/invoices` 頁「登記作廢號碼」：必須在該期字軌內、沒登記在報價單上。`/invoices` 每期多一張「作廢」卡片。
  - `invoice-blank` 提醒有作廢時多一行「本期作廢 N 張（不是空白號碼，不要上傳）：號碼…」；沒有作廢就不加這行。週報不加。
  - 「清除發票紀錄」保留，文案改為「登記打錯（沒有真的開出這張）才用」：不留紀錄、號碼回到空白。
  - 有作廢紀錄的報價單仍依原規則可刪，作廢紀錄保留（`quote_id` 變 NULL，靠快照查）。

### 刪除報價單（2026-11-30 追加）
- 報價單頁最下方「刪除」卡片，確認後永久刪除（明細、PDF、附件、提醒紀錄 cascade），稽核紀錄留 `quote.deleted`。成功後回報價單列表。
- 只有草稿、待確認、已取消、已過期、客戶不續約可以刪；已寄出／客戶已同意請用「取消」；已收款或已開發票一律不能刪（帳與空白發票號碼會對不上）。
- 涵蓋的續約項目放回待處理（`current_quote_id = null`、`upcoming`），排程會重新擬草稿——等同這張單沒存在過（使用者選的）。

### 企業信箱檢查（2026-11-24 追加）
- 對象：使用中的「企業信箱」服務項目（網站已結案的略過）。網站頁有「信箱檢查」卡片＋「立即檢查」；內建排程 `mail-check` 每天 08:30（migration 0006 種下）。
- 只做**外部探測**（使用者選的，不存信箱密碼、不真的寄信）：
  - 收信：MX 紀錄＋連 MX 25 port 走 SMTP 到 `RCPT TO`（`MAIL FROM:<>`）就 QUIT。
  - 寄信：SPF（沒有／多筆／+all = fail）、DKIM（指定 selector 查不到 = fail；沒指定時試常見 selector，都沒有 = warn）、DMARC（沒有 = warn）。
- 信箱預設 `service@<網域>`；網域取「偵測目標」→ 項目名稱（若像網域）→ 網站網址，去掉 `www.`。服務項目可填「檢查信箱」「DKIM selector」覆蓋。
- 結果 ok／warn／fail，整體取最差，存 `mail_checks`（保留 30 天）。25 port 全部逾時只算 warn（多半是本機或 VPS 擋 25 port），被拒才算 fail。
- 排程只在**變成 fail**與**從 fail 恢復**時發 LINE＋Email；warn 不告警。
- 找不到網域回 `NO_MAIL_DOMAIN`。

### 專案
- 類別固定四種：`new_site`（新網站製作）、`custom_plugin`（客製外掛）、`bug_fix`（BUG 排除）、`other`。
- 所有類別共用狀態：待開始 → 進行中 → 待驗收 → 已完成（共用流程＋類別標籤，不做各類別不同流程）。
- 專案**可以不綁網站**。
- 里程碑：多個自訂里程碑。
- 時程：可自由新增多段（例如「前端開發」「後端開發」），各自有開始日（選填）與結束日，開始 > 結束時回 `INVALID_DATE_RANGE`；開始日＝結束日或沒填開始日時視為單日里程碑。
- 只有 `new_site` 完成時跳出「轉維運」表單：勾選服務、填到期日與價格 → 建立 services（`source_project_id` 記來源）。

### Google Calendar
- 另開一個「專案管理」日曆（`settings.gcal_project_calendar_id`），**單向寫入**（系統 → 日曆，不讀回）。
- 事件標題前綴：【專案截止】、【時程】（跨日事件）、【里程碑】。

### LINE
- 支援查詢＋快速新增（**只做新增專案**），用按鈕一步一步選（quick reply）。
- Quick reply 上限 13 顆：12 個客戶＋搜尋＋取消會超過，所以 12 個客戶時省略取消鈕；任何步驟輸入「取消」都能取消。
- Rich Menu 用一次性腳本建立：`npm run line:richmenu`（圖檔 `scripts/assets/richmenu.png`）。

### 監控
- 排程（cron）成功時 ping 心跳（`runCronJob` 包裝，`HEARTBEAT_URL` / `HEARTBEAT_TOKEN`）。
- 外部監控放在使用者**另一台 PHP 主機**：`tools/php-monitor/`，心跳逾時就用 LINE＋email 告警；兩者都失敗時取消已告警標記，下次重試。
- **排程任務改由資料庫管理**（2026-11-19）：設定頁「排程任務」可調整 8 支內建任務的時間／停用，並可新增三種任務：LINE 提醒（額度不足改寄 Email）、呼叫網址（GET/POST，30 秒逾時）、替內建任務多加時段。
  - 時間用選單式（每 N 分鐘／每天／每週幾／每月幾號 + HH:MM，台北時間），不開放 cron 表達式。每月 29–31 號遇小月改在月底。
  - VPS 只剩一支每分鐘的 `site-manager-cron-tick.timer` → `/api/cron/tick` → `runDueTasks()`（`src/server/ops/scheduled-tasks.ts`）。
  - 執行前先條件式更新 `next_run_at`（搶佔），重疊的 tick 不會重複執行；停機錯過多次只補跑一次；`next_run_at` 為 NULL 的任務第一次 tick 只排定不執行（migration 種下的任務上線時不會補跑）。
  - 內建任務（`system = true`）不可刪除（`SYSTEM_TASK_NOT_DELETABLE`），只能改名稱、時間、啟用；執行時直接呼叫原本的 route handler，心跳行為不變。
  - 停用或拉長內建任務間隔時，PHP 監控的 `jobs` 門檻要手動同步調整。
- 網站存活監控（uptime）每 15 分鐘一次（2026-11-19 從每小時改）：連續 2 次失敗才告警，約 30 分鐘內通知；負擔可忽略。PHP 心跳門檻同步改 1 小時。

### 報價單用印（大小章）
- 使用者在後台「設定 → 報價單用印」自行上傳大章（公司章）與小章（負責人章），PNG/JPEG、2MB 以內。
- 圖檔存資料庫（`stamps` 表，bytea），**不進 git、不交給 AI**；預覽 API 需登入。
- 有「自動用印」開關（`settings.stamp_enabled`）；甲方用印欄永遠留白給客戶蓋。
- PDF：大章 66pt、小章 34pt，甲乙方用印欄高度都是 72pt。

---

## 3. 技術與流程決策

- **規格驅動（AIBDD）**：`specs/` 裡有 activities、19 個 `.feature`（130 個 Examples）、`entity/erm.dbml`、`api/api.yml`。新功能先寫 `.feature` 再實作。
- **測試**：手寫 Vitest（D2），獨立測試資料庫 `TEST_DATABASE_URL`（必須是本機、DB 名稱以 `_test` 結尾）；外部 API（LINE / Resend / Google / 心跳）以 fake fetch 攔截；`今天是()` 固定時間。
  - `npm run test:coverage-map`（`scripts/check-feature-coverage.ts --all`）比對 Example 名稱與測試名稱，必須 100%。
- **CI 失敗擋住部署**（D3）。
- 服務層：`src/server/<domain>` 回傳 `ActionState { ok?, error?, violationType? }`；server action 只是薄包裝。
- 通知去重靠 partial unique index。
- Next.js 16：middleware 改名為 proxy（`src/proxy.ts`）；新增路由後要跑 `npx next typegen` 才有 `PageProps<'/route'>` 型別。
- 原生 SQL 模板內不要直接放 `Date` 物件，要用 `.toISOString()`（postgres.js 會炸）。

---

## 4. 部署決策（已上線）

- 依 `D:\Dev\line-accounting\deploy\SHARED-VPS-SPEC.md` 共用 VPS 規格：VPS 已有 Docker＋Caddy＋共用 Postgres。
- App 代號 `site-manager`，image `ghcr.io/s0985514623/site-manage`。
- 排程用 **systemd timer**：每分鐘一支 tick＋每日備份（2026-11-19 前是 8 支寫死時間的 timer），在容器內執行 `scripts/run-cron.mjs`。換 timer 的步驟見 `deploy/README.md`「從 8 支 timer 換成 tick」。
- Caddy 擋掉外部存取 `/api/cron/*`；健康檢查 `/healthz`。
- 部署步驟見 `deploy/README.md`（A～I）。
- VPS 管理用 `root@139.162.95.207`（金鑰 `~/.ssh/id_ed25519` 有 passphrase；Windows ssh-agent 被停用，改用 Git Bash 的 ssh-agent + 彈窗輸入）。
- VPS 上的網路名稱是底線：`proxy_site_manager`、`db_site_manager`。
- **手動重啟容器必須帶 `APP_IMAGE`**（`.env` 沒有存映像版本，直接 `docker compose up` 會退回 whoami 佔位映像）：
  `sudo -u deploy env APP_IMAGE="ghcr.io/s0985514623/site-manage:$(cat .last_good_tag)" docker compose -p site-manager -f docker-compose.yml up -d --no-deps app`
- 正式 `.env` 必須有 `AUTH_URL=https://site-manager.ren-codes.com`：沒有的話 Auth.js 把回呼網址算成 `https://0.0.0.0:3000`，Google 登入失敗（error=Configuration）。
- CI 的 `typecheck` 會先跑 `next typegen`（乾淨環境沒有 `.next/types`）。

---

## 5. Email 架構（已設定完成，使用者確認可用）

- 寄信：Resend（`MAIL_FROM` = 冠澄數位行銷 <service@ren-codes.com>），VPS **不需要 mail server**。
- 收信：Cloudflare Email Routing 把 service@ren-codes.com 轉到使用者的 Gmail。
- 回信：Gmail「以這個地址寄信」走 smtp.resend.com:465。
- 報價信的 Reply-To ＝ 設定頁「公司 Email」（service@ren-codes.com）。
- 不要建議架 mail server 或改根網域 MX。

---

## 6. 資料與安全約定

- 使用者的 Google Sheet 網站資料已匯入**本機開發資料庫**（19 客戶、23 網站、31 服務、19 聯絡人；之後使用者自行加到 21 客戶）。
  - 網域到期日是推算的，備註「待 WHOIS 確認」；網域價格空白。
  - 帳密 19 筆以 AES-256-GCM 加密存入（同 `src/lib/crypto.ts` 格式），明文檔已刪除。
- 帳密只能加密儲存；章的圖檔只由使用者自己上傳。
- 使用者 email 等個資不可送到外部服務。
- 開發 DB 沒有 migrations 表，schema 變更用 `drizzle-kit push --force`；`npm run verify` 用獨立 DB `site_support_verify`。
- 不要在使用者的 Chrome 寫入測試 session cookie（曾覆蓋掉使用者登入）。

---

## 7. 已知非問題

- 刪除時 console 出現 `e?.startsWith is not a function`：來自 Chrome 擴充功能，不影響操作，不用修。
- 新增客戶一直轉圈：dev 重新編譯後舊分頁失效造成，重整即可（已確認）。

---

## 8. 協作偏好

- 需要使用者做決定時，用**互動式選單**（AskUserQuestion）給選項。
- 回覆用繁體中文、ADHD 友善格式（第一行就是行動、步驟編號、具體時間估計）。

---

## 9. 待辦（使用者端）

1. Google Cloud Console 的 OAuth 用戶端加兩個重新導向 URI（正式站登入、Google Calendar）。
2. 正式站登入後台 → 設定 → 重新連結 Google Calendar。
3. LINE 新帳號 Console 按 Webhook「Verify」；後台「設定」視需要改報價單上印的公司 LINE ID。
4. 需要監控的網站在網站頁打開「監控」開關（預設關閉）。
5. 異地備份：VPS 的 `backups/` 只存在同一台機器上。
