@mcp @command
Feature: AI 透過 MCP 建立報價單

  AI 助理以「讀寫」權杖呼叫 create_quote 手動建立報價單，重用 createManualQuote（src/server/quotes/manual.ts），
  稽核動作 quote.created_manually，操作者為 mcp:<權杖名稱>。
  建立後一律停在草稿：不推 LINE、不寄信；MCP 不提供寄出、同意、收款、發票等後續操作，
  管理者到後台確認後再寄出。數量與單價用數字傳入，工具轉成服務層的字串。

  Background:
    Given 今天是 "2026-12-18"
    And 報價預設：有效天數 14、稅別 "exclusive"、稅率 5%
    And 管理者已產生 API 權杖 "Orca"（read_write）
    And 系統中有以下客戶：
      | name     | status |
      | 青禾設計 | active |
      | 藍海貿易 | active |
    And 系統中有以下網站：
      | name     | client   |
      | 青禾官網 | 青禾設計 |

  Rule: 後置（狀態）- 建立後停在草稿，不推 LINE、不寄信

    Example: AI 建立只掛客戶的報價單
      When AI 助理呼叫工具 "create_quote"，客戶 "青禾設計"、標題 "顧問諮詢"：
        | description | quantity | unit | unitPrice |
        | 顧問諮詢    | 2        | 小時 | 3000      |
      Then 工具呼叫成功，回應為：
        | quoteNo | status | total   | currency |
        | 261218  | draft  | 6300.00 | TWD      |
      And 回應附上報價單的後台網址
      And 報價單 "261218" 應為：
        | status | client   | projectName | issueDate  | validUntil | subtotal | taxAmount | total   |
        | draft  | 青禾設計 | 顧問諮詢    | 2026-12-18 | 2027-01-01 | 6000.00  | 300.00    | 6300.00 |
      And 不應推送 LINE、不應寄出任何信件
      And 稽核紀錄應包含：
        | actor    | action                 |
        | mcp:Orca | quote.created_manually |

    Example: AI 建立掛網站的報價單，標題預設為網站名稱
      When AI 助理呼叫工具 "create_quote"，客戶 "青禾設計"、網站 "青禾官網"、一項 "外掛更新" 1 式 2000
      Then 工具呼叫成功
      And 報價單 "261218" 的標題應為 "青禾官網"

  Rule: 前置（參數）- 只掛客戶時必須有標題

    Example: 只掛客戶又沒有標題時失敗
      When AI 助理呼叫工具 "create_quote"，客戶 "青禾設計"、一項 "顧問諮詢" 1 式 3000
      Then 工具呼叫失敗，原因為 INVALID_ARGUMENT
      And 不應建立任何報價單

  Rule: 前置（狀態）- 單號不可重複

    Example: 指定的單號已被使用時失敗
      Given 系統中有以下報價單：
        | quote_no | client   | status | valid_until | total |
        | Q-001    | 青禾設計 | sent   | 2027-01-01  | 1000  |
      When AI 助理呼叫工具 "create_quote"，客戶 "青禾設計"、標題 "加購"、單號 "Q-001"
      Then 工具呼叫失敗，原因為 QUOTE_NO_TAKEN

  Rule: 前置（狀態）- 網站與專案必須屬於該客戶

    Example: 網站不屬於該客戶時失敗
      When AI 助理呼叫工具 "create_quote"，客戶 "藍海貿易"、網站 "青禾官網"
      Then 工具呼叫失敗，原因為 SITE_CLIENT_MISMATCH

    Example: 專案不屬於該客戶時失敗
      Given 系統中有以下專案：
        | name     | client   | category |
        | 青禾改版 | 青禾設計 | other    |
      When AI 助理呼叫工具 "create_quote"，客戶 "藍海貿易"、專案 "青禾改版"
      Then 工具呼叫失敗，原因為 SITE_CLIENT_MISMATCH

  Rule: 後置（狀態）- 方案範本帶入

    Example: 只給方案範本時帶入範本的說明、單價與規格
      Given 系統中有方案範本 "基本維護"，單價 12000、規格 "每月備份\n外掛更新"
      When AI 助理呼叫工具 "create_quote"，客戶 "青禾設計"、標題 "年度維護"，明細只給方案範本 "基本維護"
      Then 工具呼叫成功
      And 報價單 "261218" 的明細應為：
        | description | specNote           | quantity | unitPrice | amount |
        | 基本維護    | 每月備份\n外掛更新 | 1        | 12000     | 12000  |

  Rule: 後置（狀態）- 付款方式與匯款期限

    Example: AI 建立分期付款的報價單
      When AI 助理呼叫工具 "create_quote"，客戶 "青禾設計"、標題 "官網改版"，付款方式為頭款 50%、尾款 50%，匯款期限 "簽約後 7 日內"
      Then 工具呼叫成功
      And 報價單 "261218" 的付款方式應為：
        | label | percent |
        | 頭款  | 50      |
        | 尾款  | 50      |
      And 報價單 "261218" 的匯款期限應為 "簽約後 7 日內"

    Example: AI 建立報價單時分期合計不是 100% 則失敗
      When AI 助理呼叫工具 "create_quote"，客戶 "青禾設計"、標題 "官網改版"，付款方式為頭款 50%、尾款 40%
      Then 工具呼叫失敗，原因為 INVALID_ARGUMENT
