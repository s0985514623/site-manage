@mcp @command
Feature: AI 透過 MCP 修改報價單

  AI 助理以「讀寫」權杖呼叫 update_quote 修改還沒寄出的報價單，重用後台的 updateQuote（src/server/quotes/edit.ts），
  規則與後台完全相同：只有草稿與等你確認可改（等你確認改完退回草稿、LINE 確認按鈕失效）、上傳的 PDF 報價單不能改、
  續約報價單鎖定客戶／網站／專案／幣別、續約明細數量為 1～10 的整數期數。
  稽核動作 quote.updated，操作者為 mcp:<權杖名稱>。不推 LINE、不寄信；MCP 不提供寄出。
  表頭欄位沒傳 = 維持原值；items 有傳就是整份新清單，既有的列帶 get_quote 回傳的明細 id（itemId），新列不帶。
  防漏傳（AI 常只傳要改的那一列）：傳 items 時 expectedUpdatedAt 必填，要刪除的既有列必須列在 removeItemIds；
  既有列沒出現在 items、也不在 removeItemIds 時整個呼叫失敗，不會默默刪除。
  只改表頭時 expectedUpdatedAt 選填：帶了就做樂觀鎖檢查（get_quote 回傳的 updatedAt）。數量與單價用數字傳入。

  Background:
    Given 今天是 "2026-12-18"
    And 報價預設：有效天數 14、稅別 "exclusive"、稅率 5%
    And 管理者已產生 API 權杖 "Orca"（read_write）
    And 系統中有以下客戶：
      | name     | status |
      | 青禾設計 | active |
    And 管理者為客戶 "青禾設計" 手動建立了報價單 "顧問諮詢"：
      | description | quantity | unit | unit_price |
      | 顧問諮詢    | 2        | 小時 | 3000       |

  Rule: 前置（權限）- 只有讀寫權杖看得到也呼叫得了 update_quote

    Example: 唯讀權杖看不到 update_quote
      Given 管理者已產生 API 權杖 "唯讀"（read）
      When AI 助理用權杖 "唯讀" 列出工具
      Then 工具清單不應包含 "update_quote"

  Rule: 前置（參數）- 至少要有一個要更新的欄位；不接受未定義的參數；id 格式錯誤一律視為找不到

    Example: 沒有任何要更新的欄位時失敗
      When AI 助理呼叫工具 "update_quote"，只給報價單 "261218" 的 id
      Then 工具呼叫失敗，原因為 INVALID_ARGUMENT

    Example: 傳入未開放的參數時失敗
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，多傳參數 status = "sent"
      Then 工具呼叫失敗
      And 報價單 "261218" 的狀態應為 "draft"

    Example: 明細 id 不是 UUID 時回應找不到
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，明細 itemId 為 "abc"
      Then 工具呼叫失敗，原因為 NOT_FOUND

  Rule: 前置（參數）- 防漏傳：傳 items 時必須帶 expectedUpdatedAt，既有列要嘛保留、要嘛列在 removeItemIds

    Example: 傳 items 沒帶 expectedUpdatedAt 時失敗
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，明細保留 "顧問諮詢" 並新增 "交通費" 1 式 500，沒帶 expectedUpdatedAt
      Then 工具呼叫失敗，原因為 INVALID_ARGUMENT
      And 報價單 "261218" 的明細不變

    Example: 漏傳既有列又沒列在 removeItemIds 時失敗
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，帶上 updatedAt，明細只有新的一列 "網站健檢" 1 次 2000
      Then 工具呼叫失敗，原因為 INVALID_ARGUMENT
      And 報價單 "261218" 的明細不變

    Example: 用 removeItemIds 明確刪除既有列
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，帶上 updatedAt，明細只有新的一列 "網站健檢" 1 次 2000，removeItemIds 為 "顧問諮詢" 那一列
      Then 工具呼叫成功，回應的 itemsRemoved 為 1
      And 報價單 "261218" 的明細只有 "網站健檢"

  Rule: 前置（狀態）- 已寄出的報價單與上傳的報價單不能修改

    Example: 已寄出的報價單不能修改
      Given 系統中有以下報價單：
        | quote_no | client   | status | valid_until | total |
        | Q-001    | 青禾設計 | sent   | 2027-01-01  | 1000  |
      When AI 助理呼叫工具 "update_quote"，報價單 "Q-001"，標題 "改標題"
      Then 工具呼叫失敗，原因為 INVALID_QUOTE_STATUS

    Example: 上傳的報價單不能修改
      Given 管理者為客戶 "青禾設計" 上傳了報價單 PDF，單號 "U-001"、標題 "外部報價"、合計 5000、未寄出
      When AI 助理呼叫工具 "update_quote"，報價單 "U-001"，標題 "改標題"
      Then 工具呼叫失敗，原因為 INVALID_QUOTE_STATUS

    Example: 帶了過期的 expectedUpdatedAt 時失敗
      Given AI 助理記下報價單 "261218" 的 updatedAt
      And 管理者在後台把報價單 "261218" 的標題改為 "後台改的"
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，標題 "AI 改的"，帶上先前記下的 updatedAt
      Then 工具呼叫失敗，原因為 QUOTE_MODIFIED

  Rule: 後置（狀態）- 修改後仍是草稿；明細整份取代並重算金額

    Example: AI 修改表頭
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，標題 "年度顧問"、有效期限 "2027-01-15"
      Then 工具呼叫成功，回應為：
        | quoteNo | status | total   | currency | revertedToDraft |
        | 261218  | draft  | 6300.00 | TWD      | false           |
      And 回應附上報價單的後台網址
      And 報價單 "261218" 應為：
        | project_name | valid_until |
        | 年度顧問     | 2027-01-15  |

    Example: AI 用明細 id 改單價並新增一列
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，帶上 updatedAt，明細為：
        | keep     | description | quantity | unit | unitPrice |
        | 顧問諮詢 | 顧問諮詢    | 2        | 小時 | 3500      |
        |          | 交通費      | 1        | 式   | 500       |
      Then 工具呼叫成功
      And 報價單 "261218" 應為：
        | subtotal | tax_amount | total   |
        | 7500.00  | 375.00     | 7875.00 |

    Example: 等你確認的報價單修改後退回草稿
      Given 報價單 "261218" 已推播 LINE 等待確認
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，標題 "年度顧問"
      Then 工具呼叫成功，回應的 revertedToDraft 為 true
      And 報價單 "261218" 的狀態應為 "draft"

  Rule: 後置（狀態）- 不推 LINE、不寄信；稽核紀錄的操作者為權杖

    Example: AI 修改報價單留下稽核紀錄且不推 LINE
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，標題 "年度顧問"
      Then 不應推送 LINE、不應寄出任何信件
      And 稽核紀錄應包含：
        | actor    | action        |
        | mcp:Orca | quote.updated |

  Rule: 後置（狀態）- 付款方式：省略不動、null 改回一次付清、陣列為分期

    Example: AI 把報價單改為分期付款並由 get_quote 讀回
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，付款方式為頭款 50%、尾款 50%
      Then 工具呼叫成功
      And AI 助理呼叫工具 "get_quote" 讀到報價單 "261218" 的 paymentSchedule 為：
        | label | percent |
        | 頭款  | 50      |
        | 尾款  | 50      |

    Example: AI 傳 null 把付款方式改回一次付清
      Given 報價單 "261218" 的付款方式為頭款 50%、尾款 50%
      When AI 助理呼叫工具 "update_quote"，報價單 "261218"，paymentSchedule 為 null
      Then 工具呼叫成功
      And AI 助理呼叫工具 "get_quote" 讀到報價單 "261218" 的 paymentSchedule 為 null
