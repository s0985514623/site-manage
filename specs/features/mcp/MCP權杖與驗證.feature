@mcp
Feature: MCP 權杖與驗證

  管理者在設定頁產生 API 權杖，交給 AI 助理（Orca / Claude Code）連線 POST /api/mcp
  （MCP Streamable HTTP、stateless）。權杖分「唯讀」與「讀寫」，可同時有多支、可撤銷，
  資料庫只存雜湊。唯讀權杖連工具清單都看不到寫入工具。
  所有讀取呼叫各記一筆 mcp.read；寫入由服務層記稽核，操作者為 mcp:<權杖名稱>。
  v1 不提供任何刪除工具。

  Rule: 前置（參數）- 產生權杖必須有名稱與合法權限

    Example: 權杖名稱空白時無法產生
      When 管理者產生 API 權杖，名稱 "  "、權限 "read"
      Then 操作失敗，原因為 INVALID_ARGUMENT

    Example: 權限不是唯讀或讀寫時無法產生
      When 管理者產生 API 權杖，名稱 "Orca"、權限 "admin"
      Then 操作失敗，原因為 INVALID_ARGUMENT

    Example: 權杖名稱與既有權杖相同時無法產生
      Given 管理者已產生 API 權杖 "Orca"（read）
      When 管理者產生 API 權杖，名稱 "Orca"、權限 "read_write"
      Then 操作失敗，原因為 INVALID_ARGUMENT

    Example: 權杖名稱與已撤銷的權杖相同時也無法產生
      Given 管理者已產生 API 權杖 "Orca"（read）
      And 管理者撤銷 API 權杖 "Orca"
      When 管理者產生 API 權杖，名稱 "Orca"、權限 "read"
      Then 操作失敗，原因為 INVALID_ARGUMENT
      # 稽核 actor 是 mcp:<名稱>，重名就分不出是哪一支做的

  Rule: 後置（狀態）- 明文只回傳一次，資料庫只存雜湊

    Example: 產生權杖後只回傳一次明文，資料庫不保存明文
      When 管理者產生 API 權杖，名稱 "Orca 讀寫"、權限 "read_write"
      Then 回傳的權杖應以 "sm_api_" 開頭
      And 資料庫中不應出現權杖明文
      And API 權杖清單應為：
        | name      | scope      | revoked |
        | Orca 讀寫 | read_write | false   |

    Example: 可以同時有多支權杖且各自有效
      Given 管理者已產生 API 權杖 "Orca 唯讀"（read）
      And 管理者已產生 API 權杖 "Orca 讀寫"（read_write）
      When AI 助理分別以兩支權杖列出 MCP 工具
      Then 兩次回應的 HTTP 狀態碼都應為 200

  Rule: 前置（狀態）- 必須帶有效的權杖，否則回應 HTTP 401

    Example: 未帶權杖時回應 401
      Given 管理者已產生 API 權杖 "Orca"（read）
      When AI 助理未帶權杖列出 MCP 工具
      Then 回應的 HTTP 狀態碼應為 401

    Example: 權杖錯誤時回應 401
      Given 管理者已產生 API 權杖 "Orca"（read）
      When AI 助理以權杖 "sm_api_wrong" 列出 MCP 工具
      Then 回應的 HTTP 狀態碼應為 401

    Example: 權杖錯誤時不解析請求內容
      When AI 助理以權杖 "sm_api_wrong" 送出不是 JSON 的請求
      Then 回應的 HTTP 狀態碼應為 401

    Example: 舊的 AI 助理權杖不能連線 MCP
      Given 管理者已產生 AI 助理權杖
      When AI 助理以 AI 助理權杖列出 MCP 工具
      Then 回應的 HTTP 狀態碼應為 401

  Rule: 前置（參數）- 只接受 POST

    Example: 以 GET 連線回應 405
      Given 管理者已產生 API 權杖 "Orca"（read）
      When AI 助理以 GET 連線 MCP
      Then 回應的 HTTP 狀態碼應為 405

  Rule: 前置（參數）- 請求內容上限 256KB，邊讀邊算，超過立即中止

    Example: Content-Length 超過 256KB 時回應 413
      Given 管理者已產生 API 權杖 "Orca"（read）
      When AI 助理送出 Content-Length 為 300KB 的請求
      Then 回應的 HTTP 狀態碼應為 413

    Example: 未帶 Content-Length 的分段請求超過 256KB 時回應 413
      Given 管理者已產生 API 權杖 "Orca"（read）
      When AI 助理以分段傳送送出 300KB 的請求
      Then 回應的 HTTP 狀態碼應為 413
      And 伺服器不應讀完整個請求內容

    Example: Content-Length 謊報時以實際讀到的內容計算
      Given 管理者已產生 API 權杖 "Orca"（read）
      When AI 助理送出 Content-Length 寫 100、實際 300KB 的請求
      Then 回應的 HTTP 狀態碼應為 413

  Rule: 前置（參數）- id 格式不正確一律視為找不到

    Example: 所有工具的 id 參數格式不正確時都回應 NOT_FOUND
      Given 管理者已產生 API 權杖 "Orca"（read_write）
      When AI 助理以格式不正確的 id 呼叫每一支有 id 參數的工具
      Then 每次工具呼叫都應失敗，原因為 NOT_FOUND

  Rule: 後置（回應）- 工具清單依權杖權限過濾

    Example: 有效權杖可取得工具清單
      Given 管理者已產生 API 權杖 "Orca"（read）
      When AI 助理以該權杖列出 MCP 工具
      Then 回應的 HTTP 狀態碼應為 200
      And 工具清單應包含 "whoami"

    Example: 唯讀權杖的工具清單沒有寫入工具
      Given MCP 有讀取工具 "test_read" 與寫入工具 "test_write"
      When AI 助理以唯讀權杖列出 MCP 工具
      Then 工具清單應包含 "test_read"
      And 工具清單不應包含 "test_write"

    Example: 讀寫權杖的工具清單包含寫入工具
      Given MCP 有讀取工具 "test_read" 與寫入工具 "test_write"
      When AI 助理以讀寫權杖列出 MCP 工具
      Then 工具清單應包含 "test_read"
      And 工具清單應包含 "test_write"

    Example: 唯讀權杖呼叫寫入工具會失敗
      Given MCP 有讀取工具 "test_read" 與寫入工具 "test_write"
      When AI 助理以唯讀權杖呼叫工具 "test_write"
      Then 工具呼叫應失敗
      And 寫入工具不應被執行

    Example: 工具清單沒有任何刪除工具
      Given 管理者已產生 API 權杖 "Orca"（read_write）
      When AI 助理以該權杖列出 MCP 工具
      Then 工具清單中不應有名稱以 "delete_" 開頭的工具

  Rule: 後置（狀態）- 撤銷後立即失效，保留紀錄

    Example: 撤銷權杖後回應 401
      Given 管理者已產生 API 權杖 "Orca"（read）
      When 管理者撤銷 API 權杖 "Orca"
      Then 以該權杖列出 MCP 工具的 HTTP 狀態碼應為 401
      And API 權杖清單應為：
        | name | scope | revoked |
        | Orca | read  | true    |

    Example: 撤銷一支權杖不影響其他權杖
      Given 管理者已產生 API 權杖 "Orca 唯讀"（read）
      And 管理者已產生 API 權杖 "Orca 讀寫"（read_write）
      When 管理者撤銷 API 權杖 "Orca 唯讀"
      Then 以 "Orca 讀寫" 列出 MCP 工具的 HTTP 狀態碼應為 200

    Example: 撤銷不存在的權杖
      When 管理者撤銷一支不存在的 API 權杖
      Then 操作失敗，原因為 NOT_FOUND

  Rule: 後置（狀態）- 每次驗證成功都記錄最後使用時間

    Example: 呼叫後記錄最後使用時間
      Given 管理者已產生 API 權杖 "Orca"（read）
      And 現在時間是 "2026-12-18T10:00:00+08:00"
      When AI 助理以該權杖列出 MCP 工具
      Then API 權杖 "Orca" 的最後使用時間應為 "2026-12-18T10:00:00+08:00"

  Rule: 後置（狀態）- 稽核紀錄

    Example: 產生與撤銷權杖寫入稽核紀錄
      When 管理者產生 API 權杖，名稱 "Orca"、權限 "read"
      And 管理者撤銷 API 權杖 "Orca"
      Then 稽核紀錄應包含：
        | actor             | action            |
        | owner@example.com | api_token.created |
        | owner@example.com | api_token.revoked |

    Example: 讀取工具每次呼叫記一筆 mcp.read
      Given MCP 有讀取工具 "test_read"，回傳 3 筆資料
      When AI 助理以權杖 "Orca"（read）呼叫工具 "test_read"
      Then 稽核紀錄應包含：
        | actor    | action   | tool      | count |
        | mcp:Orca | mcp.read | test_read | 3     |
      And 稽核紀錄不應包含回傳的資料內容

    Example: 寫入工具以 mcp:<權杖名稱> 為操作者
      Given MCP 有寫入工具 "test_write"，會寫一筆稽核紀錄
      When AI 助理以權杖 "Orca 讀寫"（read_write）呼叫工具 "test_write"
      Then 稽核紀錄的操作者應為 "mcp:Orca 讀寫"

  Rule: 後置（回應）- 工具錯誤的回傳格式

    Example: 工具回傳領域錯誤時標示失敗並附上原因
      Given MCP 有讀取工具 "test_fail"，回傳失敗 NOT_FOUND「找不到這個客戶」
      When AI 助理以唯讀權杖呼叫工具 "test_fail"
      Then 工具呼叫應失敗
      And 錯誤訊息應為 "找不到這個客戶（NOT_FOUND）"

    Example: 工具發生非預期例外時只回傳系統錯誤
      Given MCP 有讀取工具 "test_crash"，執行時拋出含內部細節的例外
      When AI 助理以唯讀權杖呼叫工具 "test_crash"
      Then 工具呼叫應失敗
      And 錯誤訊息應為 "系統錯誤，請稍後再試"
