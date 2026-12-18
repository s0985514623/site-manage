@command
Feature: 管理者手動建立報價單

  在報價單列表按「新增報價單」，自行輸入明細建立一張系統產生的報價單（source = generated）。
  可以只掛客戶（臨時加購、一次性諮詢費），也可以掛網站或專案。
  建立後停在草稿、不推 LINE、不寄信，之後走原本的寄出／收款／發票流程。
  手動報價不涵蓋代管服務項目（明細 service_id 一律為空），不影響續約排程。
  本期不做轉訂單。草稿可以編輯，見「管理者編輯草稿報價單.feature」。

  Background:
    Given 今天是 "2026-12-17"
    And 系統設定為：
      | auto_send_enabled | quote_valid_days | default_tax_mode | default_tax_rate | quote_terms |
      | false             | 14               | exclusive        | 0.05             | 匯款後開立發票 |
    And 系統中有以下客戶：
      | name   | status |
      | 小森咖啡 | active |
      | 青禾設計 | active |
    And 系統中有以下網站：
      | name     | client | status |
      | 小森咖啡官網 | 小森咖啡 | live   |
      | 青禾官網   | 青禾設計 | live   |
    And 系統中有以下專案：
      | name     | client | site     | category      | status      |
      | 會員集點外掛 | 小森咖啡 | 小森咖啡官網 | custom_plugin | in_progress |
      | 青禾新官網   | 青禾設計 |          | new_site      | not_started |

  Rule: 前置（參數）- 至少要有一個報價項目；說明必填，數量必須大於 0，單價必須大於等於 0

    Example: 沒有任何報價項目時操作失敗
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"，未填任何項目
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Scenario Outline: 報價項目不合法時操作失敗
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"：
        | description | quantity   | unit | unit_price   |
        | <desc>      | <quantity> | 式   | <unit_price> |
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

      Examples:
        | desc   | quantity | unit_price |
        |        | 1        | 3000       |
        | 顧問諮詢 | 0        | 3000       |
        | 顧問諮詢 | -1       | 3000       |
        | 顧問諮詢 | abc      | 3000       |
        | 顧問諮詢 | 1        | -1         |
        | 顧問諮詢 | 1        | abc        |

  Rule: 前置（參數）- 只掛客戶時必須填報價單標題

    Example: 只掛客戶且沒有標題時操作失敗
      When 管理者為客戶 "小森咖啡" 手動建立報價單 ""：
        | description | quantity | unit | unit_price |
        | 顧問諮詢     | 1        | 小時 | 3000       |
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

  Rule: 前置（參數）- 開立日必須是正確日期；有效期限不可早於開立日

    Example: 開立日格式錯誤時操作失敗
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"，開立日 "2026-13-40"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Example: 有效期限早於開立日時操作失敗
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"，開立日 "2026-12-17"，有效期限 "2026-12-10"
      Then 操作失敗，violation_type 為 "INVALID_DATE_RANGE"

  Rule: 前置（狀態）- 客戶必須存在；網站與專案必須屬於該客戶

    Example: 客戶不存在時操作失敗
      When 管理者為不存在的客戶手動建立報價單 "顧問諮詢"
      Then 操作失敗，violation_type 為 "NOT_FOUND"

    Example: 網站屬於別的客戶時操作失敗
      When 管理者為客戶 "小森咖啡" 手動建立報價單，網站 "青禾官網"
      Then 操作失敗，violation_type 為 "SITE_CLIENT_MISMATCH"

    Example: 專案屬於別的客戶時操作失敗
      When 管理者為客戶 "小森咖啡" 手動建立報價單，專案 "青禾新官網"
      Then 操作失敗，violation_type 為 "SITE_CLIENT_MISMATCH"

  Rule: 前置（狀態）- 自填的單號不可與既有報價單重複

    Example: 自填單號已被使用時操作失敗
      Given 已有報價單 "261217"
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"，單號 "261217"
      Then 操作失敗，violation_type 為 "QUOTE_NO_TAKEN"

  Rule: 後置（狀態）- 建立草稿報價單；單號留空時依開立日自動編號（YYMMDD，同日第二張起 -2）

    Example: 只掛客戶建立報價單
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"：
        | description | spec_note | quantity | unit | unit_price |
        | 顧問諮詢     | 線上會議   | 2        | 小時 | 3000       |
      Then 操作成功
      And 報價單 "261217" 應為：
        | source    | status | client | site | project | project_name | issue_date | valid_until | tax_mode  | subtotal | tax_amount | total   | terms     |
        | generated | draft  | 小森咖啡 |      |         | 顧問諮詢       | 2026-12-17 | 2026-12-31  | exclusive | 6000.00  | 300.00     | 6300.00 | 匯款後開立發票 |
      And 報價單 "261217" 應有以下項目：
        | description | spec_note | quantity | unit | unit_price | amount  | service |
        | 顧問諮詢     | 線上會議   | 2        | 小時 | 3000       | 6000    |         |

    Example: 掛網站建立報價單
      When 管理者為客戶 "小森咖啡" 手動建立報價單，網站 "小森咖啡官網"
      Then 操作成功
      And 報價單 "261217" 應為：
        | client | site     | project |
        | 小森咖啡 | 小森咖啡官網 |         |

    Example: 掛專案建立報價單時網站跟著專案
      When 管理者為客戶 "小森咖啡" 手動建立報價單，專案 "會員集點外掛"
      Then 操作成功
      And 報價單 "261217" 應為：
        | client | site     | project  | project_name |
        | 小森咖啡 | 小森咖啡官網 | 會員集點外掛 | 會員集點外掛   |

    Example: 自填單號與自訂日期
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"，單號 "A-2026-99"，開立日 "2026-12-20"，有效期限 "2027-01-31"
      Then 操作成功
      And 報價單 "A-2026-99" 應為：
        | issue_date | valid_until |
        | 2026-12-20 | 2027-01-31  |

    Example: 同日第二張單號加後綴
      Given 已有報價單 "261217"
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"
      Then 操作成功
      And 應有報價單 "261217-2"

    Example: 自訂開立日時用該日編號
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"，開立日 "2026-12-01"
      Then 操作成功
      And 應有報價單 "261201"

    Example: 同時建立兩張單號不重複
      When 管理者同時為客戶 "小森咖啡" 手動建立兩張報價單
      Then 兩次都操作成功
      And 應有報價單 "261217" 與 "261217-2"

  Rule: 後置（狀態）- 金額依稅別計算（未稅外加、含稅內含、免稅）

    Scenario Outline: 不同稅別的金額計算
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"，稅別 "<tax_mode>"：
        | description | quantity | unit | unit_price |
        | 顧問諮詢     | 2        | 小時 | 3000       |
        | 交通費       | 1        | 式   | 500        |
      Then 報價單 "261217" 應為：
        | tax_mode   | subtotal   | tax_amount | total   |
        | <tax_mode> | <subtotal> | <tax>      | <total> |

      Examples:
        | tax_mode  | subtotal | tax    | total   |
        | exclusive | 6500.00  | 325.00 | 6825.00 |
        | inclusive | 6190.48  | 309.52 | 6500.00 |
        | none      | 6500.00  | 0.00   | 6500.00 |

    Example: 合計 0 元允許建立
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "贈送健檢"：
        | description | quantity | unit | unit_price |
        | 網站健檢     | 1        | 次   | 0          |
      Then 操作成功
      And 報價單 "261217" 應為：
        | total |
        | 0.00  |

  Rule: 後置（狀態）- 可從方案範本帶入：說明、單價留空時帶範本，規格說明留空時帶範本；有填則以填的為準

    Example: 從方案範本帶入說明與單價
      Given 系統中有以下方案範本：
        | name   | type    | spec_note | price_amount |
        | 基本方案 | hosting | 空間 10GB | 6000         |
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "主機加購"：
        | description | quantity | unit | unit_price | from_plan |
        |             | 1        | 年   |            | 基本方案    |
        | 主機 進階    | 1        | 年   | 5400       | 基本方案    |
      Then 報價單 "261217" 應有以下項目：
        | description | spec_note | unit_price |
        | 基本方案      | 空間 10GB | 6000       |
        | 主機 進階    | 空間 10GB | 5400       |

  Rule: 後置（狀態）- 建立後停在草稿：不推 LINE、不寄信；留下稽核紀錄

    Example: 建立後不推 LINE 也不寄信
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"
      Then 不應推播任何 LINE 訊息
      And 不應寄出任何 Email

    Example: 建立時留下稽核紀錄
      When 管理者為客戶 "小森咖啡" 手動建立報價單 "顧問諮詢"
      Then 應有稽核紀錄 "quote.created_manually"，對象為報價單 "261217"

  Rule: 後置（狀態）- 手動報價走既有的寄出、登記收款、登記發票流程

    Example: 手動報價可以寄出
      Given 客戶 "小森咖啡" 的報價收件人為 "boss@morimori.tw"
      And 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者寄出報價單 "261217"
      Then 操作成功
      And 報價單 "261217" 的狀態應為 "sent"

    Example: 手動報價可以登記收款與發票
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"，並已寄出
      When 管理者登記報價單 "261217" 收款 "6300"，收款日 "2026-12-17"
      And 管理者登記報價單 "261217" 發票，開立日 "2026-12-17"
      Then 報價單 "261217" 應為已收款、已開發票

  Rule: 後置（連鎖）- 手動報價沒有到期錨點，未收款追蹤比照專案報價（客戶同意後 14 天起提醒）

    Example: 手動報價客戶同意 14 天後未收款時提醒
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      And 報價單 "261217" 於 "2026-12-17" 客戶已同意
      And 今天是 "2026-12-31"
      When 排程執行「payment-followup」
      Then LINE 應推播給管理者以下訊息：
        | kind     | contains |
        | 收款追蹤 | 261217   |

    Example: 合計 0 元的報價單客戶同意後不提醒收款
      Given 管理者為客戶 "小森咖啡" 手動建立了 0 元報價單 "贈送健檢"
      And 報價單 "261217" 於 "2026-12-17" 客戶已同意
      And 今天是 "2026-12-31"
      When 排程執行「payment-followup」
      Then 不應推播任何 LINE 訊息

  Rule: 後置（回應）- 只掛客戶的報價單，PDF、Email、LINE 確認訊息都以報價單標題為對象名稱，不寫「續約」

    Example: 只掛客戶的報價單以標題為對象名稱
      Given 客戶 "小森咖啡" 的報價收件人為 "boss@morimori.tw"
      And 管理者為客戶 "小森咖啡" 手動建立了報價單 "顧問諮詢"
      When 管理者寄出報價單 "261217"
      Then 寄給 "boss@morimori.tw" 的信主旨應為 "小森咖啡 顧問諮詢 報價單（261217）"
      And 報價單 "261217" 的 PDF 檔名應為 "報價單v261217_小森咖啡.pdf"
      And 報價單 "261217" 的 LINE 確認訊息應顯示 "項目" 為 "顧問諮詢"

    Example: 掛網站的手動報價不寫「續約」
      Given 管理者為客戶 "小森咖啡" 手動建立了報價單 "外掛加購"，網站 "小森咖啡官網"
      Then 報價單 "261217" 的 PDF 檔名應為 "外掛加購報價單v261217.pdf"

  Rule: 後置（狀態）- 從專案產生報價草稿改用同一套建立流程，既有行為不變

    Example: 從專案產生的報價草稿沿用專案設定
      When 管理者從專案 "青禾新官網" 產生報價草稿：
        | description | quantity | unit | unit_price |
        | 官網設計製作 | 1        | 式   | 50000      |
      Then 操作成功
      And 應有稽核紀錄 "quote.created_from_project"
      And 不應有稽核紀錄 "quote.created_manually"
