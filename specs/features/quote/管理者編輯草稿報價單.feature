@command
Feature: 管理者編輯草稿報價單

  在報價單頁按「編輯」修改還沒寄出的報價單（服務層 updateQuote，src/server/quotes/edit.ts）。
  只有「草稿」與「等你確認」可以編輯；等你確認的單存檔後退回草稿，LINE 上的確認按鈕失效，
  不重推 LINE、不寄信，由管理者在後台按「寄出」。已寄出的單不能改回草稿，請取消後重開。
  上傳的 PDF 報價單不能編輯。PDF 每次即時渲染，存檔後檢視或寄出的就是新版。

  報價單分兩種編輯模式：
  - 一般報價單（手動建立、專案報價、MCP 建立；明細都沒有涵蓋代管服務）：表頭與明細都能改，可以換客戶，
    網站／專案必須屬於新客戶，掛專案時網站跟著專案；驗證規則與手動建立相同。
  - 續約報價單（排程或手動開立，明細涵蓋代管服務）：客戶、網站、專案、幣別鎖定；
    續約明細的數量 = 續約期數（1～10 的整數），期間迄日與「使用期間」說明跟著重算，單位鎖定；
    移除續約明細 = 該服務放回待處理；至少要留一個續約明細；可以新增非代管的自由明細。

  明細以整份清單送出：既有的列帶明細 id，新列不帶；順序即排序。服務項目不能從外部指定。
  表頭欄位沒傳 = 維持原值。改開立日不會自動重編單號。
  樂觀鎖：送出時帶上開啟編輯時的版本（報價單 updated_at，ISO 字串），版本不符代表剛被改過。
  每次有變更寫一筆稽核 quote.updated（改了哪些欄位、合計前後、明細增刪改數量、被釋放的服務）。

  Background:
    Given 今天是 "2026-12-18"
    And 系統設定為：
      | auto_send_enabled | quote_valid_days | default_tax_mode | default_tax_rate | quote_terms    |
      | false             | 14               | exclusive        | 0.05             | 匯款後開立發票 |
    And 系統中有以下客戶：
      | name     | status |
      | 小森咖啡 | active |
      | 青禾設計 | active |
    And 系統中有以下網站：
      | name         | client   | status |
      | 小森咖啡官網 | 小森咖啡 | live   |
      | 青禾官網     | 青禾設計 | live   |
    And 系統中有以下專案：
      | name         | client   | site         | category      | status      |
      | 會員集點外掛 | 小森咖啡 | 小森咖啡官網 | custom_plugin | in_progress |
      | 青禾新官網   | 青禾設計 |              | new_site      | not_started |

  Rule: 前置（狀態）- 只有草稿與等你確認可以編輯；已寄出、已收款、已開發票一律不能

    Example: 草稿報價單可以編輯
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，標題改為 "顧問諮詢（12 月）"
      Then 操作成功
      And 報價單 "261218" 應為：
        | status | project_name      |
        | draft  | 顧問諮詢（12 月） |

    Scenario Outline: 已寄出或已結束的報價單不能編輯
      Given 系統中有以下報價單：
        | quote_no | client   | status   | valid_until | total |
        | Q-001    | 小森咖啡 | <status> | 2027-01-01  | 1000  |
      When 管理者編輯報價單 "Q-001"，標題改為 "改標題"
      Then 操作失敗，violation_type 為 "INVALID_QUOTE_STATUS"

      Examples:
        | status    |
        | sent      |
        | accepted  |
        | rejected  |
        | cancelled |
        | expired   |

    Example: 上傳的報價單不能編輯
      Given 管理者在網站 "小森咖啡官網" 上傳了報價單 PDF，單號 "U-001"、合計 5000、未寄出
      When 管理者編輯報價單 "U-001"，標題改為 "改標題"
      Then 操作失敗，violation_type 為 "INVALID_QUOTE_STATUS"

    Scenario Outline: 已收款或已開發票的草稿不能編輯
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      And 報價單 "261218" 仍是草稿但已登記 <紀錄>
      When 管理者編輯報價單 "261218"，標題改為 "改標題"
      Then 操作失敗，violation_type 為 "INVALID_QUOTE_STATUS"

      Examples:
        | 紀錄 |
        | 收款 |
        | 發票 |

    Example: 有寄出時間殘留的草稿不能編輯
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      And 報價單 "261218" 仍是草稿但有寄出時間
      When 管理者編輯報價單 "261218"，標題改為 "改標題"
      Then 操作失敗，violation_type 為 "INVALID_QUOTE_STATUS"

    Example: 報價單不存在時操作失敗
      When 管理者編輯不存在的報價單
      Then 操作失敗，violation_type 為 "NOT_FOUND"

  Rule: 前置（狀態）- 樂觀鎖：開啟編輯後報價單被別人改過，存檔失敗

    Example: 版本不符時操作失敗且內容不變
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      And 管理者記下報價單 "261218" 目前的版本
      And 管理者在另一個分頁把報價單 "261218" 的標題改為 "分頁 A"
      When 管理者用先前記下的版本編輯報價單 "261218"，標題改為 "分頁 B"
      Then 操作失敗，violation_type 為 "QUOTE_MODIFIED"
      And 報價單 "261218" 的標題應為 "分頁 A"

    Example: 同時用同一個版本存檔只有一個成功
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      And 管理者記下報價單 "261218" 目前的版本
      When 管理者同時用該版本編輯報價單 "261218" 兩次
      Then 一次操作成功，另一次 violation_type 為 "QUOTE_MODIFIED"

  Rule: 前置（參數）- 表頭欄位格式與手動建立相同

    Example: 單號格式不正確時操作失敗
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，單號改為 "有 空 白"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Example: 開立日不是正確日期時操作失敗
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，開立日改為 "2026-02-30"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Example: 有效期限早於開立日時操作失敗
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，有效期限改為 "2026-12-10"
      Then 操作失敗，violation_type 為 "INVALID_DATE_RANGE"

    Example: 幣別不是三碼時操作失敗
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，幣別改為 "NTD$"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Example: 只掛客戶的報價單清空標題時操作失敗
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，標題改為 ""
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

  Rule: 前置（狀態）- 單號不可與其他報價單重複；維持原單號不算重複

    Example: 單號改成別張報價單的單號時操作失敗
      Given 已有報價單 "261217"
      And 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，單號改為 "261217"
      Then 操作失敗，violation_type 為 "QUOTE_NO_TAKEN"

    Example: 送出原本的單號不算重複
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，單號改為 "261218"，標題改為 "顧問諮詢 v2"
      Then 操作成功

    Example: 改開立日不會自動重編單號
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，開立日改為 "2026-12-20"，有效期限改為 "2027-01-03"
      Then 操作成功
      And 報價單 "261218" 應為：
        | issue_date | valid_until |
        | 2026-12-20 | 2027-01-03  |

  Rule: 前置（參數）- 明細至少一列；說明必填、數量大於 0、單價大於等於 0；明細 id 必須屬於這張報價單且不可重複

    Example: 明細清空時操作失敗
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，明細改為空清單
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Scenario Outline: 明細內容不合法時操作失敗
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，明細改為：
        | description | quantity   | unit | unit_price   |
        | <desc>      | <quantity> | 式   | <unit_price> |
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

      Examples:
        | desc     | quantity | unit_price |
        |          | 1        | 3000       |
        | 顧問諮詢 | 0        | 3000       |
        | 顧問諮詢 | abc      | 3000       |
        | 顧問諮詢 | 1        | -1         |

    Example: 明細 id 不屬於這張報價單時操作失敗
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      And 管理者為客戶 "青禾設計" 手動建立了報價單 "設計費"
      When 管理者編輯報價單 "261218"，明細帶入報價單 "261218-2" 的明細 id
      Then 操作失敗，violation_type 為 "NOT_FOUND"

    Example: 同一個明細 id 出現兩次時操作失敗
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，同一列明細送出兩次
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

  Rule: 後置（狀態）- 一般報價單可以換客戶，網站與專案必須跟著換成新客戶的

    Example: 換客戶並改掛新客戶的網站
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，客戶改為 "青禾設計"、網站改為 "青禾官網"
      Then 操作成功
      And 報價單 "261218" 應為：
        | client   | site     |
        | 青禾設計 | 青禾官網 |

    Example: 換客戶但網站仍是舊客戶的時操作失敗
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "外掛加購"，網站 "小森咖啡官網"
      When 管理者編輯報價單 "261218"，客戶改為 "青禾設計"
      Then 操作失敗，violation_type 為 "SITE_CLIENT_MISMATCH"

    Example: 改掛專案時網站跟著專案
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，專案改為 "會員集點外掛"
      Then 操作成功
      And 報價單 "261218" 應為：
        | site         | project      |
        | 小森咖啡官網 | 會員集點外掛 |

  Rule: 後置（狀態）- 明細整份取代：保留列 id 不變、移除的列刪除、新列新增，順序即排序；金額依這張單的稅率重算

    Example: 改單價、刪一列、新增一列並調整順序
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"：
        | description | quantity | unit | unit_price |
        | 顧問諮詢    | 2        | 小時 | 3000       |
        | 交通費      | 1        | 式   | 500        |
      When 管理者編輯報價單 "261218"，明細改為：
        | keep     | description | quantity | unit | unit_price |
        |          | 網站健檢    | 1        | 次   | 2000       |
        | 顧問諮詢 | 顧問諮詢    | 2        | 小時 | 3500       |
      Then 操作成功
      And 報價單 "261218" 應有以下項目：
        | description | quantity | unit | unit_price | amount |
        | 網站健檢    | 1        | 次   | 2000       | 2000   |
        | 顧問諮詢    | 2        | 小時 | 3500       | 7000   |
      And 報價單 "261218" 的 "顧問諮詢" 明細 id 應與編輯前相同
      And 報價單 "261218" 應為：
        | subtotal | tax_amount | total   |
        | 9000.00  | 450.00     | 9450.00 |

    Scenario Outline: 改稅別後重算金額
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"：
        | description | quantity | unit | unit_price |
        | 顧問諮詢    | 2        | 小時 | 3000       |
        | 交通費      | 1        | 式   | 500        |
      When 管理者編輯報價單 "261218"，稅別改為 "<tax_mode>"
      Then 報價單 "261218" 應為：
        | tax_mode   | subtotal   | tax_amount | total   |
        | <tax_mode> | <subtotal> | <tax>      | <total> |

      Examples:
        | tax_mode  | subtotal | tax    | total   |
        | inclusive | 6190.48  | 309.52 | 6500.00 |
        | none      | 6500.00  | 0.00   | 6500.00 |

    Example: 改成合計 0 元允許
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，明細改為：
        | description | quantity | unit | unit_price |
        | 贈送健檢    | 1        | 次   | 0          |
      Then 操作成功
      And 報價單 "261218" 應為：
        | total |
        | 0.00  |

  Rule: 前置（參數）- 續約報價單的客戶、網站、專案、幣別鎖定；續約明細的期數為 1～10 的整數、單位不可改

    Example: 續約報價單換客戶時操作失敗
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      When 管理者編輯報價單 "261218"，客戶改為 "青禾設計"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Example: 續約報價單換網站時操作失敗
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      And 客戶 "小森咖啡" 另有網站 "小森分店"
      When 管理者編輯報價單 "261218"，網站改為 "小森分店"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Example: 續約報價單改掛專案時操作失敗
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      When 管理者編輯報價單 "261218"，專案改為 "會員集點外掛"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Example: 續約報價單換幣別時操作失敗
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      When 管理者編輯報價單 "261218"，幣別改為 "USD"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Scenario Outline: 續約期數不合法時操作失敗
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      When 管理者編輯報價單 "261218"，"morimori.com.tw" 的數量改為 "<quantity>"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

      Examples:
        | quantity |
        | 0        |
        | 1.5      |
        | 11       |

    Example: 續約明細改單位時操作失敗
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      When 管理者編輯報價單 "261218"，"morimori.com.tw" 的單位改為 "月"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

  Rule: 後置（狀態）- 續約明細改期數時重算期間迄日、使用期間說明與金額；標記已續約用新的迄日

    Example: 續約期數改為 3 年
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      When 管理者編輯報價單 "261218"，"morimori.com.tw" 的數量改為 "3"
      Then 操作成功
      And 報價單 "261218" 應有以下項目：
        | description              | period_start | period_end | quantity | unit | unit_price | amount |
        | morimori.com.tw 網域續約 | 2027-01-11   | 2030-01-10 | 3        | 年   | 1200       | 3600   |
      And 報價單 "261218" 的 "morimori.com.tw" 規格說明應包含 "2030"

    Example: 開單後服務到期日被改過，改期數仍以這張單原本的起日推算
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      And 服務項目 "morimori.com.tw" 的到期日被改為 "2027-03-01"
      When 管理者編輯報價單 "261218"，"morimori.com.tw" 的數量改為 "2"
      Then 報價單 "261218" 應有以下項目：
        | description              | period_start | period_end |
        | morimori.com.tw 網域續約 | 2027-01-11   | 2029-01-10 |

    Example: 改期數後標記已續約推進到新的迄日
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      And 管理者編輯報價單 "261218"，"morimori.com.tw" 的數量改為 "2"
      And 報價單 "261218" 已寄出
      When 管理者將報價單 "261218" 標記已續約
      Then 服務項目 "morimori.com.tw" 的到期日應為 "2029-01-10"

  Rule: 後置（狀態）- 移除續約明細時該服務放回待處理；至少要留一個續約明細；移除錨點時錨點改為剩下最早到期的

    Example: 移除一個續約明細後該服務放回待處理
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋：
        | type    | identifier      | expires_at | price_amount |
        | domain  | morimori.com.tw | 2027-01-10 | 1200         |
        | hosting | 小森主機        | 2027-02-01 | 6000         |
      When 管理者編輯報價單 "261218"，移除 "小森主機" 那一列
      Then 操作成功
      And 服務項目 "小森主機" 應為：
        | renewal_state | current_quote |
        | upcoming      |               |
      And 服務項目 "morimori.com.tw" 應為：
        | renewal_state | current_quote |
        | drafted       | 261218        |

    Example: 移除全部續約明細時操作失敗
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      When 管理者編輯報價單 "261218"，明細改為：
        | description | quantity | unit | unit_price |
        | SSL 憑證    | 1        | 年   | 800        |
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"
      And 服務項目 "morimori.com.tw" 應為：
        | renewal_state | current_quote |
        | drafted       | 261218        |

    Example: 移除錨點明細後錨點改為剩下最早到期的項目
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋：
        | type    | identifier      | expires_at | price_amount |
        | domain  | morimori.com.tw | 2027-01-10 | 1200         |
        | hosting | 小森主機        | 2027-02-01 | 6000         |
      When 管理者編輯報價單 "261218"，移除 "morimori.com.tw" 那一列
      Then 操作成功
      And 報價單 "261218" 應為：
        | anchor_date |
        | 2027-02-01  |
      And 報價單 "261218" 的匯款期限應包含 "2027/02/01"

    Example: 管理者改過的匯款期限在錨點變動時保留
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋：
        | type    | identifier      | expires_at | price_amount |
        | domain  | morimori.com.tw | 2027-01-10 | 1200         |
        | hosting | 小森主機        | 2027-02-01 | 6000         |
      When 管理者編輯報價單 "261218"，匯款期限改為 "請於收到報價後一週內匯款"，並移除 "morimori.com.tw" 那一列
      Then 報價單 "261218" 的匯款期限應為 "請於收到報價後一週內匯款"

  Rule: 後置（狀態）- 續約報價單可以新增非代管的自由明細；標記已續約只推進代管項目

    Example: 續約報價單新增自由明細
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      When 管理者編輯報價單 "261218"，保留原明細並新增：
        | description | quantity | unit | unit_price |
        | SSL 憑證    | 1        | 年   | 800        |
      Then 操作成功
      And 報價單 "261218" 應有以下項目：
        | description              | quantity | unit_price | amount | service         |
        | morimori.com.tw 網域續約 | 1        | 1200       | 1200   | morimori.com.tw |
        | SSL 憑證                 | 1        | 800        | 800    |                 |

    Example: 加了自由明細後標記已續約只推進代管項目
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      And 管理者編輯報價單 "261218"，保留原明細並新增 "SSL 憑證" 1 年 800
      And 報價單 "261218" 已寄出
      When 管理者將報價單 "261218" 標記已續約
      Then 服務項目 "morimori.com.tw" 的到期日應為 "2028-01-10"
      And 稽核紀錄 "quote.renewed" 只推進 "morimori.com.tw"

  Rule: 後置（狀態）- 等你確認的報價單存檔後退回草稿、作廢 LINE 確認按鈕；不重推 LINE、不寄信

    Example: 等你確認的報價單編輯後退回草稿
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      And 報價單 "261218" 已推播 LINE 等待確認
      When 管理者編輯報價單 "261218"，"morimori.com.tw" 的單價改為 "1500"
      Then 操作成功
      And 報價單 "261218" 的狀態應為 "draft"
      And 服務項目 "morimori.com.tw" 應為：
        | renewal_state |
        | drafted       |

    Example: 編輯後按 LINE 上原本的確認按鈕不會寄信
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      And 系統設定為：
        | auto_send_enabled |
        | true              |
      And 報價單 "261218" 已推播 LINE 等待確認
      And 管理者編輯報價單 "261218"，"morimori.com.tw" 的單價改為 "1500"
      When 管理者在 LINE 按下報價單 "261218" 原本的「確認寄出」
      Then 不應寄出任何 Email
      And 報價單 "261218" 的狀態應為 "draft"

    Example: 編輯後不推 LINE 也不寄信
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，標題改為 "顧問諮詢 v2"
      Then 不應推播任何 LINE 訊息
      And 不應寄出任何 Email

  Rule: 後置（回應）- 存檔後 PDF 即時反映新內容

    Example: 編輯後 PDF 檔名與內容跟著更新
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，單號改為 "A-99"，標題改為 "年度顧問"
      Then 報價單 "A-99" 的 PDF 檔名應為 "報價單vA-99_小森咖啡.pdf"

  Rule: 後置（狀態）- 有變更時留下稽核紀錄 quote.updated；沒有任何變更不寫

    Example: 編輯時留下稽核紀錄
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"：
        | description | quantity | unit | unit_price |
        | 顧問諮詢    | 2        | 小時 | 3000       |
      When 管理者編輯報價單 "261218"，標題改為 "年度顧問"，明細改為：
        | keep     | description | quantity | unit | unit_price |
        | 顧問諮詢 | 顧問諮詢    | 2        | 小時 | 3500       |
        |          | 交通費      | 1        | 式   | 500        |
      Then 應有稽核紀錄 "quote.updated"，對象為報價單 "261218"，內容為：
        | quoteNo | fields          | totalBefore | total   | itemsAdded | itemsRemoved | itemsChanged |
        | 261218  | title,items     | 6300.00     | 7875.00 | 1          | 0            | 1            |

    Example: 移除續約明細時稽核紀錄列出被釋放的服務
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋：
        | type    | identifier      | expires_at | price_amount |
        | domain  | morimori.com.tw | 2027-01-10 | 1200         |
        | hosting | 小森主機        | 2027-02-01 | 6000         |
      When 管理者編輯報價單 "261218"，移除 "小森主機" 那一列
      Then 應有稽核紀錄 "quote.updated"，內容的 released 為 "小森主機"

    Example: 原樣存檔續約報價單不算變更
      Given 網站 "小森咖啡官網" 有一張續約草稿 "261218"，涵蓋網域 "morimori.com.tw"（2027-01-10 到期，年繳 1200）
      And 報價單 "261218" 已推播 LINE 等待確認
      When 管理者從後台表單原樣存檔報價單 "261218"（瀏覽器送出的換行是 CRLF）
      Then 操作成功，沒有變更
      And 報價單 "261218" 的狀態應為 "pending_approval"
      And 不應有稽核紀錄 "quote.updated"

    Example: 沒有任何變更時不寫稽核紀錄
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者編輯報價單 "261218"，所有欄位都送出原值
      Then 操作成功
      And 不應有稽核紀錄 "quote.updated"
