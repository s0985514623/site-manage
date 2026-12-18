@mcp @query
Feature: AI 透過 MCP 查詢資料

  AI 助理以 API 權杖（唯讀或讀寫）呼叫 MCP 讀取工具，查詢客戶、聯絡人、網站、服務項目、
  專案、里程碑、近況、報價單（含收款與發票）、發票期別、參考資料與稽核紀錄。
  列表一律分頁：limit（預設 20、上限 100）＋ offset，回 { items, total, nextOffset }。
  回傳只含逐欄挑選的欄位：自由備註與聯絡人 email／電話會回傳，
  但帳密密文、EPP Code、權杖、檔案本體永不回傳。
  網站讀取工具涵蓋 GET /api/agent/sites 回傳的全部資訊（該端點保留不動）。

  Background:
    Given 系統中有以下客戶：
      | name     | status   | note           |
      | 小森咖啡 | active   | 老闆偏好 LINE  |
      | 大河診所 | active   |                |
      | 舊客戶   | inactive |                |
    And 系統中有以下網站：
      | name         | client   | status | url                    | staging_url                    |
      | 小森咖啡官網 | 小森咖啡 | live   | https://komori.example | https://staging.komori.example |
      | 大河診所官網 | 大河診所 | paused | https://river.example  |                                |
    And 管理者已產生 API 權杖 "Orca"（read）

  Rule: 前置（參數）- 查詢的對象必須存在

    Example: 查詢不存在的客戶回 NOT_FOUND
      When AI 助理以 id "00000000-0000-4000-8000-000000000000" 呼叫 get_client
      Then 工具呼叫應失敗
      And 錯誤訊息應包含 "NOT_FOUND"

    Example: 查詢格式錯誤的 id 回 NOT_FOUND
      When AI 助理以 id "not-a-uuid" 呼叫 get_site
      Then 工具呼叫應失敗
      And 錯誤訊息應包含 "NOT_FOUND"

  Rule: 前置（參數）- 每頁筆數上限 100

    Example: 每頁筆數超過 100 時查詢失敗
      When AI 助理以 limit 101 呼叫 list_clients
      Then 工具呼叫應失敗

  Rule: 後置（回應）- 列表分頁與篩選

    Example: 客戶列表依名稱排序並分頁
      When AI 助理以 limit 2 呼叫 list_clients
      Then 回傳 total 應為 3、nextOffset 應為 2
      When AI 助理以 limit 2、offset 2 呼叫 list_clients
      Then 回傳 1 筆，nextOffset 應為 null

    Example: 客戶列表可依狀態與關鍵字篩選
      When AI 助理以 status "inactive" 呼叫 list_clients
      Then 回傳的客戶應只有 "舊客戶"
      When AI 助理以 query "小森" 呼叫 list_clients
      Then 回傳的客戶應只有 "小森咖啡"

    Example: 聯絡人列表回傳 email 與電話
      Given 客戶 "小森咖啡" 有聯絡人 "林小姐"，email "lin@komori.example"、電話 "0912-000-111"
      When AI 助理以客戶 "小森咖啡" 呼叫 list_contacts
      Then 回傳的聯絡人應包含 email "lin@komori.example" 與電話 "0912-000-111"

    Example: 網站列表可依客戶與狀態篩選
      When AI 助理以 status "paused" 呼叫 list_sites
      Then 回傳的網站應只有 "大河診所官網"
      When AI 助理以客戶 "小森咖啡" 呼叫 list_sites
      Then 回傳的網站應只有 "小森咖啡官網"

    Example: 服務項目列表依到期日排序並可篩選到期日
      Given 網站 "小森咖啡官網" 有服務項目：
        | type    | identifier    | expires_at |
        | domain  | komori.com    | 2027-03-01 |
        | hosting | A2 基本方案   | 2027-01-10 |
      When AI 助理以 expiresBefore "2027-02-01" 呼叫 list_services
      Then 回傳的服務項目應只有 "A2 基本方案"

    Example: 專案列表可依狀態篩選並分頁
      Given 系統中有以下專案：
        | name     | client   | category | status      | due_date   |
        | 官網改版 | 小森咖啡 | new_site | in_progress | 2026-12-01 |
        | 修購物車 | 小森咖啡 | bug_fix  | completed   | 2026-11-01 |
      When AI 助理以 status "in_progress" 呼叫 list_projects
      Then 回傳的專案應只有 "官網改版"，且標示已逾期

    Example: 搜尋可跨客戶、網站、專案、報價單
      Given 系統中有專案 "小森咖啡會員系統"
      And 系統中有報價單 "261201"，標題 "小森咖啡年度維護"
      When AI 助理以 query "小森" 呼叫 search
      Then 命中應包含類型 client、site、project、quote

    Example: 稽核紀錄可依對象篩選
      Given 專案 "官網改版" 有 2 筆稽核紀錄，其他對象有 1 筆
      When AI 助理以專案 "官網改版" 呼叫 list_activity
      Then 回傳 2 筆稽核紀錄，由新到舊

  Rule: 後置（回應）- 報價單列表的篩選對齊報價單列表頁

    Example: 報價單列表預設只列未完成
      Given 系統中有以下報價單：
        | quote_no | client   | status   | paid_on    | invoiced_on |
        | 261101   | 小森咖啡 | sent     |            |             |
        | 261102   | 小森咖啡 | accepted | 2026-11-10 | 2026-11-11  |
        | 261103   | 大河診所 | rejected |            |             |
      When AI 助理呼叫 list_quotes
      Then 回傳的報價單應只有 "261101"

    Example: 報價單列表可篩選已完成
      Given 同上的報價單
      When AI 助理以 status "completed" 呼叫 list_quotes
      Then 回傳的報價單應只有 "261102"，顯示狀態為 completed

    Example: 報價單列表可篩選已收款未開發票
      Given 報價單 "261104" 已收款但未開發票
      When AI 助理以 invoice "pending" 呼叫 list_quotes
      Then 回傳的報價單應只有 "261104"

  Rule: 後置（回應）- 詳情

    Example: 客戶詳情包含聯絡人、網站、專案、最近報價單與備註
      Given 客戶 "小森咖啡" 有聯絡人 "林小姐"、專案 "官網改版"、報價單 "261101"
      When AI 助理以客戶 "小森咖啡" 呼叫 get_client
      Then 回傳應包含備註 "老闆偏好 LINE"、聯絡人、網站、專案與報價單

    Example: 網站詳情包含服務項目、登入入口與近況
      Given 網站 "小森咖啡官網" 有服務項目 "komori.com"，含登入入口 "WP 後台"（帳號 admin）
      And 網站 "小森咖啡官網" 有近況 "已更新外掛"
      When AI 助理以網站 "小森咖啡官網" 呼叫 get_site
      Then 回傳應包含服務項目 "komori.com"、登入入口 "WP 後台" 與近況 "已更新外掛"

    Example: 專案詳情包含里程碑並標示需要轉維運
      Given 專案 "官網改版"（new_site）狀態為 completed、尚未轉維運，有里程碑 "設計稿確認"
      When AI 助理以專案 "官網改版" 呼叫 get_project
      Then 回傳 handoverRequired 應為 true，並包含里程碑 "設計稿確認"

    Example: 里程碑列表依時間排序
      Given 專案 "官網改版" 有里程碑 "上線"（2026-12-20）與 "設計稿確認"（2026-12-05）
      When AI 助理以專案 "官網改版" 呼叫 list_milestones
      Then 回傳的里程碑依序為 "設計稿確認"、"上線"

    Example: 近況由新到舊並可限制筆數
      Given 專案 "官網改版" 依序有近況 "第一則"、"第二則"、"第三則"
      When AI 助理以專案 "官網改版"、limit 2 呼叫 list_updates
      Then 回傳的近況依序為 "第三則"、"第二則"

    Example: 報價單詳情包含明細、收款、發票與作廢紀錄
      Given 報價單 "261102" 已收款、已開發票 "AB12345678"，有一筆作廢號碼 "AB12345677"
      When AI 助理以單號 "261102" 呼叫 get_quote
      Then 回傳應包含明細、收款日、發票號碼 "AB12345678" 與作廢紀錄 "AB12345677"

    Example: 上傳的報價單標示來源且不含檔案內容
      Given 報價單 "261105" 是上傳的 PDF "對方報價.pdf"
      When AI 助理以單號 "261105" 呼叫 get_quote
      Then 回傳 source 應為 "uploaded"，檔案只有檔名與大小

    Example: 發票期別列出字軌、已用與空白號碼
      Given 2026-11 期有字軌 "AB" 12345670–12345679，已開 "AB12345678"
      When AI 助理以 periodStart "2026-11-01" 呼叫 get_invoice_period
      Then 回傳空白號碼應為 9 個

    Example: 參考資料只含報價會用到的設定
      Given 系統設定有公司銀行帳號
      When AI 助理呼叫 list_reference_data
      Then 回傳應包含方案範本、供應商與報價預設
      And 回傳不應包含銀行帳號

  Rule: 後置（回應）- 涵蓋原 /api/agent/sites 的資訊

    Example: 網站列表涵蓋 AI 助理網站清單的所有欄位
      Given 網站 "小森咖啡官網" 有 SFTP、DNS 筆記、主機服務項目與登入入口
      When AI 助理呼叫 list_sites 與 GET /api/agent/sites
      Then list_sites 每個網站都應包含 /api/agent/sites 對應網站的全部欄位與值

  Rule: 後置（回應）- 永不回傳機密

    Example: 所有讀取工具都不回傳密碼、EPP Code、權杖與檔案內容
      Given 網站 "小森咖啡官網" 有帳密（密碼 "pw-PLAINTEXT"）與 EPP Code "EPP-PLAINTEXT"
      And 有上傳的報價單檔案、匯款證明與近況圖片
      When AI 助理呼叫所有讀取工具
      Then 回應都不應包含密碼明文或密文、EPP Code 明文或密文、權杖雜湊、檔案內容

    Example: 稽核紀錄的細節只回傳白名單欄位
      Given 稽核紀錄中有 Google 日曆連結（含日曆 ID）、連結失敗（含原始錯誤文字）與新增客戶的紀錄
      When AI 助理呼叫 list_activity
      Then 回應不應包含日曆 ID 與原始錯誤文字
      And 新增客戶紀錄的細節應只有 name

  Rule: 後置（狀態）- 稽核

    Example: 讀取工具記錄回傳筆數
      When AI 助理呼叫 list_clients
      Then 稽核紀錄應包含：
        | actor    | action   | tool         | count |
        | mcp:Orca | mcp.read | list_clients | 3     |
