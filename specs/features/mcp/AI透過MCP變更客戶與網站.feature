@mcp
Feature: AI 透過 MCP 變更客戶與網站

  AI 助理以讀寫權杖呼叫寫入工具，新增或更新客戶、聯絡人、網站。
  工具一律呼叫服務層（與後台共用驗證），稽核紀錄的操作者為 mcp:<權杖名稱>。
  更新是 patch：沒傳的欄位維持原值，傳 null 代表清空。
  v1 不提供刪除；唯讀權杖看不到這些工具。

  工具：create_client、update_client、create_contact、update_contact、create_site、update_site

  Background:
    Given 管理者已產生 API 權杖 "Orca"（read_write）

  Rule: 前置（權限）- 只有讀寫權杖能使用

    Example: 唯讀權杖看不到客戶與網站的寫入工具
      Given 管理者已產生 API 權杖 "Orca 唯讀"（read）
      When AI 助理以 "Orca 唯讀" 列出 MCP 工具
      Then 工具清單不應包含 "create_client"、"update_client"、"create_contact"、"update_contact"、"create_site"、"update_site"

    Example: 讀寫權杖可看到客戶與網站的寫入工具
      When AI 助理以 "Orca" 列出 MCP 工具
      Then 工具清單應包含 "create_client"、"update_client"、"create_contact"、"update_contact"、"create_site"、"update_site"

  Rule: 後置（狀態）- 新增客戶

    Example: AI 新增客戶，回傳客戶 id 並以權杖名稱記稽核
      When AI 助理呼叫 "create_client"：
        | name     | shortName | taxId    | phone      |
        | 小森咖啡 | 小森      | 12345678 | 02-1234567 |
      Then 工具回傳應包含 clientId
      And 客戶 "小森咖啡" 應為：
        | shortName | taxId    | phone      | status |
        | 小森      | 12345678 | 02-1234567 | active |
      And 稽核紀錄應包含：
        | actor    | action         |
        | mcp:Orca | client.created |

    Example: 客戶名稱空白時無法新增
      When AI 助理呼叫 "create_client"，name 為 "  "
      Then 工具呼叫應失敗，原因為 INVALID_ARGUMENT
      And 不應有任何客戶

    Example: 統一編號不是 8 碼時無法新增
      When AI 助理呼叫 "create_client"，name 為 "小森咖啡"、taxId 為 "1234"
      Then 工具呼叫應失敗，原因為 INVALID_ARGUMENT

  Rule: 後置（狀態）- 更新客戶（patch）

    Example: 更新客戶只改有傳的欄位，其他維持原值
      Given 有客戶 "小森咖啡"，電話 "02-1234567"、備註 "老客戶"
      When AI 助理呼叫 "update_client" 更新 "小森咖啡"，phone 改為 "02-7654321"
      Then 客戶 "小森咖啡" 的電話應為 "02-7654321"、備註應為 "老客戶"
      And 稽核紀錄應包含：
        | actor    | action         |
        | mcp:Orca | client.updated |

    Example: 傳 null 清空欄位
      Given 有客戶 "小森咖啡"，電話 "02-1234567"、備註 "老客戶"
      When AI 助理呼叫 "update_client" 更新 "小森咖啡"，note 為 null
      Then 客戶 "小森咖啡" 的電話應為 "02-1234567"、備註應為空

    Example: 可以把客戶設為停用
      Given 有客戶 "小森咖啡"
      When AI 助理呼叫 "update_client" 更新 "小森咖啡"，status 為 "inactive"
      Then 客戶 "小森咖啡" 的狀態應為 "inactive"

    Example: 更新不存在的客戶
      When AI 助理呼叫 "update_client" 更新一個不存在的客戶
      Then 工具呼叫應失敗，原因為 NOT_FOUND

  Rule: 後置（狀態）- 新增與更新聯絡人

    Example: AI 新增聯絡人，回傳聯絡人 id
      Given 有客戶 "小森咖啡"
      When AI 助理呼叫 "create_contact" 為 "小森咖啡" 新增：
        | name   | role    | email           | receiveQuotes |
        | 王經理 | finance | wang@example.com | true          |
      Then 工具回傳應包含 contactId
      And "小森咖啡" 的聯絡人應為：
        | name   | role    | email            | isPrimary | receiveQuotes |
        | 王經理 | finance | wang@example.com | false     | true          |
      And 稽核紀錄應包含：
        | actor    | action          |
        | mcp:Orca | contact.created |

    Example: 勾接收報價單卻沒有 Email 時無法新增
      Given 有客戶 "小森咖啡"
      When AI 助理呼叫 "create_contact" 為 "小森咖啡" 新增 "王經理"，receiveQuotes 為 true、沒有 email
      Then 工具呼叫應失敗，原因為 INVALID_ARGUMENT
      And "小森咖啡" 不應有聯絡人

    Example: 為不存在的客戶新增聯絡人
      When AI 助理呼叫 "create_contact" 為一個不存在的客戶新增 "王經理"
      Then 工具呼叫應失敗，原因為 NOT_FOUND

    Example: 主要聯絡人只能有一位
      Given 有客戶 "小森咖啡"，主要聯絡人 "甲"
      When AI 助理呼叫 "create_contact" 為 "小森咖啡" 新增 "乙"，isPrimary 為 true
      Then "小森咖啡" 的主要聯絡人應只有 "乙"

    Example: 更新聯絡人只改有傳的欄位
      Given 有客戶 "小森咖啡"，聯絡人 "王經理"，email "wang@example.com"、電話 "0912000000"
      When AI 助理呼叫 "update_contact" 更新 "王經理"，phone 改為 "0922000000"
      Then 聯絡人 "王經理" 的 email 應為 "wang@example.com"、電話應為 "0922000000"
      And 稽核紀錄應包含：
        | actor    | action          |
        | mcp:Orca | contact.updated |

    Example: 清空接收報價單聯絡人的 Email 時無法更新
      Given 有客戶 "小森咖啡"，接收報價單的聯絡人 "王經理"，email "wang@example.com"
      When AI 助理呼叫 "update_contact" 更新 "王經理"，email 為 null
      Then 工具呼叫應失敗，原因為 INVALID_ARGUMENT
      And 聯絡人 "王經理" 的 email 應為 "wang@example.com"

    Example: 更新不存在的聯絡人
      When AI 助理呼叫 "update_contact" 更新一位不存在的聯絡人
      Then 工具呼叫應失敗，原因為 NOT_FOUND

  Rule: 後置（狀態）- 新增網站

    Example: 新增有網址的網站會自動開啟存活監控
      Given 有客戶 "小森咖啡"
      When AI 助理呼叫 "create_site" 為 "小森咖啡" 新增：
        | name     | primaryUrl               | sftpHost    | sftpPort | sftpUser |
        | 小森官網 | https://forest.example   | 203.0.113.5 | 2222     | forest   |
      Then 工具回傳應包含 siteId
      And 網站 "小森官網" 應為：
        | client   | primaryUrl             | status | monitorEnabled | sftpPort |
        | 小森咖啡 | https://forest.example | live   | true           | 2222     |
      And 稽核紀錄應包含：
        | actor    | action       |
        | mcp:Orca | site.created |

    Example: 沒有網址的網站不開監控
      Given 有客戶 "小森咖啡"
      When AI 助理呼叫 "create_site" 為 "小森咖啡" 新增 "小森官網"，狀態 "building"
      Then 網站 "小森官網" 的狀態應為 "building"、監控應為關閉

    Example: 網址格式錯誤時無法新增
      Given 有客戶 "小森咖啡"
      When AI 助理呼叫 "create_site" 為 "小森咖啡" 新增 "小森官網"，primaryUrl 為 "forest.example"
      Then 工具呼叫應失敗，原因為 INVALID_ARGUMENT
      And 不應有任何網站

    Example: 為不存在的客戶新增網站
      When AI 助理呼叫 "create_site" 為一個不存在的客戶新增 "小森官網"
      Then 工具呼叫應失敗，原因為 NOT_FOUND

  Rule: 後置（狀態）- 更新網站（patch）

    Example: 更新網站只改有傳的欄位，其他維持原值
      Given 有客戶 "小森咖啡" 的網站 "小森官網"，網址 "https://forest.example"、備註 "主機在 A2"
      When AI 助理呼叫 "update_site" 更新 "小森官網"，stagingUrl 改為 "https://staging.forest.example"
      Then 網站 "小森官網" 的測試站網址應為 "https://staging.forest.example"、備註應為 "主機在 A2"
      And 稽核紀錄應包含：
        | actor    | action       |
        | mcp:Orca | site.updated |

    Example: 沒有網址時不能開啟監控
      Given 有客戶 "小森咖啡" 的網站 "小森官網"，沒有網址
      When AI 助理呼叫 "update_site" 更新 "小森官網"，monitorEnabled 為 true
      Then 工具呼叫應失敗，原因為 INVALID_ARGUMENT

    Example: 清空網址時必須一併關閉監控
      Given 有客戶 "小森咖啡" 的網站 "小森官網"，網址 "https://forest.example"、監控開啟
      When AI 助理呼叫 "update_site" 更新 "小森官網"，primaryUrl 為 null、monitorEnabled 為 false
      Then 網站 "小森官網" 的網址應為空、監控應為關閉

    Example: 更新不存在的網站
      When AI 助理呼叫 "update_site" 更新一個不存在的網站
      Then 工具呼叫應失敗，原因為 NOT_FOUND
