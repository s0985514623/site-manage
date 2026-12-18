@query
Feature: AI 助理查詢網站清單

  管理者在外面用 AI 助理處理網站問題時，助理先呼叫 GET /api/agent/sites
  得知有哪些網站、放在哪家主機、有沒有測試站、有哪些登入入口。
  以設定頁產生的權杖驗證（Authorization: Bearer），唯讀，回應不含任何密碼。

  Background:
    Given 系統中有以下客戶：
      | name     | status |
      | 小森咖啡 | active |
    And 系統中有以下網站：
      | name         | client   | status | url                    | staging_url                    |
      | 小森咖啡官網 | 小森咖啡 | live   | https://komori.example | https://staging.komori.example |
      | 小森咖啡訂位 | 小森咖啡 | live   | https://book.example   |                                |

  Rule: 前置（狀態）- 必須帶正確的權杖，否則回應 HTTP 401

    Example: 未帶權杖時回應 401
      Given 管理者已產生 AI 助理權杖
      When AI 助理未帶權杖查詢網站清單
      Then 回應的 HTTP 狀態碼應為 401

    Example: 權杖錯誤時回應 401
      Given 管理者已產生 AI 助理權杖
      When AI 助理以權杖 "sm_agent_wrong" 查詢網站清單
      Then 回應的 HTTP 狀態碼應為 401

    Example: 尚未產生權杖時一律回應 401
      When AI 助理以權杖 "sm_agent_anything" 查詢網站清單
      Then 回應的 HTTP 狀態碼應為 401

  Rule: 後置（回應）- 權杖正確時回傳所有網站與其主機、登入入口

    Example: 帶正確權杖可取得網站清單
      Given 管理者已產生 AI 助理權杖
      And 系統中有以下服務項目：
        | site         | type    | identifier   | provider | expires_at |
        | 小森咖啡官網 | hosting | Kinsta 方案  | Kinsta   | 2027-06-30 |
        | 小森咖啡官網 | domain  | komori.example | Gandi  | 2027-03-01 |
      When AI 助理以正確權杖查詢網站清單
      Then 回應的 HTTP 狀態碼應為 200
      And 回應的網站清單應為：
        | name         | client   | url                    | hosting_provider |
        | 小森咖啡官網 | 小森咖啡 | https://komori.example | Kinsta           |
        | 小森咖啡訂位 | 小森咖啡 | https://book.example   |                  |

    Example: 沒有測試站的網站 stagingUrl 為空
      Given 管理者已產生 AI 助理權杖
      When AI 助理以正確權杖查詢網站清單
      Then 回應的網站清單應為：
        | name         | staging_url                    |
        | 小森咖啡官網 | https://staging.komori.example |
        | 小森咖啡訂位 |                                |

    Example: 有填主機 IP 的網站回傳 SFTP 連線資訊，沒填的為空
      Given 管理者已產生 AI 助理權杖
      And 網站 "小森咖啡官網" 的 SFTP 連線為主機 "203.0.113.10"、埠號 2222、帳號 "komori"
      When AI 助理以正確權杖查詢網站清單
      Then 回應的網站清單應為：
        | name         | sftp_host    | sftp_port | sftp_username |
        | 小森咖啡官網 | 203.0.113.10 | 2222      | komori        |
        | 小森咖啡訂位 |              |           |               |

  Rule: 後置（回應）- 登入憑證只回用途、網址與帳號，不含密碼

    Example: 回應列出登入入口但不含密碼
      Given 管理者已產生 AI 助理權杖
      And 系統中有以下服務項目：
        | site         | type    | identifier  | provider | expires_at |
        | 小森咖啡官網 | hosting | Kinsta 方案 | Kinsta   | 2027-06-30 |
      And 服務項目 "Kinsta 方案" 有以下登入憑證：
        | label   | url                             | username | secret       |
        | WP 後台 | https://komori.example/wp-admin | admin    | S3cret-P@ss! |
      When AI 助理以正確權杖查詢網站清單
      Then 網站 "小森咖啡官網" 的登入入口應為：
        | label   | url                             | username |
        | WP 後台 | https://komori.example/wp-admin | admin    |
      And 回應內容不應包含 "S3cret-P@ss!"
      And 回應內容不應包含任何憑證密文

  Rule: 後置（狀態）- 重新產生或撤銷後，舊權杖立即失效

    Example: 重新產生權杖後舊權杖失效
      Given 管理者已產生 AI 助理權杖
      When 管理者重新產生 AI 助理權杖
      Then 以舊權杖查詢網站清單的 HTTP 狀態碼應為 401
      And 以新權杖查詢網站清單的 HTTP 狀態碼應為 200

    Example: 撤銷權杖後回應 401
      Given 管理者已產生 AI 助理權杖
      When 管理者撤銷 AI 助理權杖
      Then 以舊權杖查詢網站清單的 HTTP 狀態碼應為 401

  Rule: 後置（狀態）- 資料庫只存權杖的雜湊

    Example: 資料庫不保存權杖明文
      When 管理者產生 AI 助理權杖
      Then 系統設定中不應出現權杖明文

  Rule: 前置（狀態）- 設定頁產生的 API 權杖（MCP 用）也能查詢，方便改用 MCP 前先換權杖

    Example: 以 API 權杖也能查詢網站清單
      Given 管理者已產生 API 權杖 "site-ops"（read）
      When AI 助理以該 API 權杖查詢網站清單
      Then 回應的 HTTP 狀態碼應為 200

    Example: 已撤銷的 API 權杖查詢網站清單回應 401
      Given 管理者已產生 API 權杖 "site-ops"（read）
      When 管理者撤銷 API 權杖 "site-ops"
      Then 以該 API 權杖查詢網站清單的 HTTP 狀態碼應為 401
