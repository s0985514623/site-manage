@mcp @command
Feature: AI 透過 MCP 新增專案與近況

  AI 助理以「讀寫」權杖呼叫 MCP 寫入工具，管理專案、里程碑與近況：
    create_project、update_project（含狀態）、add_milestone、update_milestone、add_update。
  工具只做參數型別轉換，驗證與寫入全走既有服務層（src/server/projects、src/server/updates.ts），
  稽核紀錄的操作者為 mcp:<權杖名稱>。
  update_* 是 patch：省略 = 不動、null = 清空、給值 = 設定。
  近況只能新增一則、只收文字（v1 不收圖片）。v1 不提供任何刪除。
  「新網站」專案改成已完成時允許，回 handoverRequired: true，轉維運請管理者到後台填寫。

  Background:
    Given 今天是 "2026-12-18"
    And 管理者已產生 API 權杖 "Orca"（read_write）
    And 系統中有以下客戶：
      | name     | status   |
      | 青禾設計 | active   |
      | 舊客戶   | inactive |
      | 藍海貿易 | active   |
    And 系統中有以下網站：
      | name       | client   |
      | 青禾官網   | 青禾設計 |
      | 藍海購物站 | 藍海貿易 |

  Rule: 前置（權限）- 只有讀寫權杖能使用寫入工具

    Example: 唯讀權杖看不到專案寫入工具
      Given 管理者已產生 API 權杖 "Orca 唯讀"（read）
      When AI 助理以 "Orca 唯讀" 列出 MCP 工具
      Then 工具清單不應包含 "create_project"、"update_project"、"add_milestone"、"update_milestone"、"add_update"、"create_quote"

    Example: 讀寫權杖可以看到專案寫入工具
      When AI 助理以 "Orca" 列出 MCP 工具
      Then 工具清單應包含 "create_project"、"update_project"、"add_milestone"、"update_milestone"、"add_update"、"create_quote"

  Rule: 新增專案 - 驗證沿用服務層

    Example: AI 新增專案
      When AI 助理呼叫工具 "create_project"：
        | clientId | name       | category | siteId   | startDate  | dueDate    | estimatedAmount |
        | 青禾設計 | 青禾新官網 | new_site | 青禾官網 | 2026-12-20 | 2027-02-28 | 120000          |
      Then 工具呼叫成功，回傳 projectId
      And 專案 "青禾新官網" 應為：
        | client   | site     | category | status      | startDate  | dueDate    | estimatedAmount |
        | 青禾設計 | 青禾官網 | new_site | not_started | 2026-12-20 | 2027-02-28 | 120000.00       |
      And 稽核紀錄應包含：
        | actor    | action          |
        | mcp:Orca | project.created |

    Example: 客戶已停用時無法新增專案
      When AI 助理呼叫工具 "create_project"，客戶 "舊客戶"、名稱 "舊案"、類別 "other"
      Then 工具呼叫失敗，原因為 CLIENT_INACTIVE

    Example: 網站不屬於該客戶時無法新增專案
      When AI 助理呼叫工具 "create_project"，客戶 "青禾設計"、網站 "藍海購物站"
      Then 工具呼叫失敗，原因為 SITE_CLIENT_MISMATCH

    Example: 截止日早於開始日時無法新增專案
      When AI 助理呼叫工具 "create_project"，開始日 "2027-01-10"、截止日 "2027-01-01"
      Then 工具呼叫失敗，原因為 INVALID_DATE_RANGE

    Example: 客戶不存在時無法新增專案
      When AI 助理呼叫工具 "create_project"，客戶 id "00000000-0000-4000-8000-000000000000"
      Then 工具呼叫失敗，原因為 NOT_FOUND

  Rule: 更新專案 - patch 語意，可同時改狀態

    Example: 只更新有給的欄位，null 清空
      Given 系統中有以下專案：
        | name       | client   | site     | category | status      | start_date | due_date   |
        | 青禾新官網 | 青禾設計 | 青禾官網 | new_site | in_progress | 2026-12-01 | 2027-02-28 |
      When AI 助理呼叫工具 "update_project"，專案 "青禾新官網"：
        | name           | dueDate    | siteId |
        | 青禾新官網改版 | 2027-03-31 | null   |
      Then 工具呼叫成功
      And 專案 "青禾新官網改版" 應為：
        | site | status      | startDate  | dueDate    |
        |      | in_progress | 2026-12-01 | 2027-03-31 |
      And 稽核紀錄應包含：
        | actor    | action          |
        | mcp:Orca | project.updated |

    Example: 更新專案狀態
      Given 系統中有以下專案：
        | name         | client   | category      | status      |
        | 會員集點外掛 | 青禾設計 | custom_plugin | not_started |
      When AI 助理呼叫工具 "update_project"，專案 "會員集點外掛"、狀態 "in_progress"
      Then 工具呼叫成功，回應為：
        | status      | handoverRequired |
        | in_progress | false            |
      And 稽核紀錄應包含：
        | actor    | action                 |
        | mcp:Orca | project.status_changed |

    Example: 新網站專案改成已完成時回傳需要轉維運
      Given 系統中有以下專案：
        | name       | client   | category | status    |
        | 青禾新官網 | 青禾設計 | new_site | in_review |
      When AI 助理呼叫工具 "update_project"，專案 "青禾新官網"、狀態 "completed"
      Then 工具呼叫成功，回應為：
        | status    | handoverRequired |
        | completed | true             |
      And 回應提示要到後台填寫轉維運，附上專案的後台網址

    Example: 已轉維運的新網站專案再次完成不要求轉維運
      Given 系統中有以下專案：
        | name       | client   | category | status    | handover_completed_at |
        | 青禾新官網 | 青禾設計 | new_site | in_review | 2026-12-10T10:00:00Z  |
      When AI 助理呼叫工具 "update_project"，專案 "青禾新官網"、狀態 "completed"
      Then 工具呼叫成功，回應為：
        | status    | handoverRequired |
        | completed | false            |

    Example: 欄位驗證失敗時狀態也不會變更
      Given 系統中有以下專案：
        | name       | client   | category | status      | start_date |
        | 青禾新官網 | 青禾設計 | new_site | in_progress | 2026-12-01 |
      When AI 助理呼叫工具 "update_project"，專案 "青禾新官網"、截止日 "2026-11-01"、狀態 "completed"
      Then 工具呼叫失敗，原因為 INVALID_DATE_RANGE
      And 專案 "青禾新官網" 的狀態應為 "in_progress"

    Example: 沒有任何要更新的欄位時失敗
      Given 系統中有以下專案：
        | name       | client   | category |
        | 青禾新官網 | 青禾設計 | new_site |
      When AI 助理呼叫工具 "update_project"，只給專案 "青禾新官網"
      Then 工具呼叫失敗，原因為 INVALID_ARGUMENT

    Example: 專案不存在時無法更新
      When AI 助理呼叫工具 "update_project"，專案 id "not-a-uuid"、名稱 "x"
      Then 工具呼叫失敗，原因為 NOT_FOUND

    Example: 不可以透過 MCP 改專案所屬客戶
      Given 系統中有以下專案：
        | name       | client   | category |
        | 青禾新官網 | 青禾設計 | new_site |
      When AI 助理呼叫工具 "update_project"，專案 "青禾新官網"、客戶 "藍海貿易"
      Then 工具呼叫失敗
      And 專案 "青禾新官網" 的客戶仍為 "青禾設計"
      # owner 決定（P1）：改客戶只能在後台做；update_project 沒有 clientId 參數，傳了就是參數錯誤

  Rule: 里程碑 - 新增與更新

    Example: 在專案新增時程
      Given 系統中有以下專案：
        | name       | client   | category |
        | 青禾新官網 | 青禾設計 | new_site |
      When AI 助理呼叫工具 "add_milestone"，專案 "青禾新官網"：
        | name     | startOn    | dueOn      |
        | 前端開發 | 2027-01-05 | 2027-01-31 |
      Then 工具呼叫成功，回傳 milestoneId
      And 專案 "青禾新官網" 的里程碑應為：
        | name     | startOn    | dueOn      | done  |
        | 前端開發 | 2027-01-05 | 2027-01-31 | false |
      And 稽核紀錄應包含：
        | actor    | action            |
        | mcp:Orca | milestone.created |

    Example: 開始日晚於結束日時無法新增里程碑
      Given 系統中有以下專案：
        | name       | client   | category |
        | 青禾新官網 | 青禾設計 | new_site |
      When AI 助理呼叫工具 "add_milestone"，專案 "青禾新官網"、名稱 "設計"、開始日 "2027-02-01"、結束日 "2027-01-01"
      Then 工具呼叫失敗，原因為 INVALID_DATE_RANGE

    Example: 更新里程碑只改有給的欄位
      Given 系統中有以下專案：
        | name       | client   | category |
        | 青禾新官網 | 青禾設計 | new_site |
      And 專案 "青禾新官網" 有里程碑 "前端開發"，2027-01-05 至 2027-01-31
      When AI 助理呼叫工具 "update_milestone"，里程碑 "前端開發"、結束日 "2027-02-15"
      Then 工具呼叫成功
      And 專案 "青禾新官網" 的里程碑應為：
        | name     | startOn    | dueOn      | done  |
        | 前端開發 | 2027-01-05 | 2027-02-15 | false |
      And 稽核紀錄應包含：
        | actor    | action            |
        | mcp:Orca | milestone.updated |

    Example: 標記里程碑完成與取消完成
      Given 系統中有以下專案：
        | name       | client   | category |
        | 青禾新官網 | 青禾設計 | new_site |
      And 專案 "青禾新官網" 有里程碑 "設計稿確認"，2027-01-10
      When AI 助理呼叫工具 "update_milestone"，里程碑 "設計稿確認"、done true
      And AI 助理再以 done true 呼叫一次
      Then 里程碑 "設計稿確認" 應為已完成
      And 稽核紀錄只有一筆 milestone.completed
      When AI 助理呼叫工具 "update_milestone"，里程碑 "設計稿確認"、done false
      Then 里程碑 "設計稿確認" 應為未完成

    Example: 里程碑不存在時無法更新
      When AI 助理呼叫工具 "update_milestone"，里程碑 id "00000000-0000-4000-8000-000000000000"、名稱 "x"
      Then 工具呼叫失敗，原因為 NOT_FOUND

  Rule: 近況 - 新增一則文字，掛專案或網站其一

    Example: 在專案新增近況
      Given 系統中有以下專案：
        | name       | client   | category |
        | 青禾新官網 | 青禾設計 | new_site |
      When AI 助理呼叫工具 "add_update"，專案 "青禾新官網"、內容 "首頁設計稿已寄給客戶"
      Then 工具呼叫成功，回傳 updateId
      And 專案 "青禾新官網" 的近況應為：
        | body                 | createdBy | images |
        | 首頁設計稿已寄給客戶 | mcp:Orca  | 0      |
      And 稽核紀錄應包含：
        | actor    | action       |
        | mcp:Orca | update.added |

    Example: 在網站新增近況
      When AI 助理呼叫工具 "add_update"，網站 "青禾官網"、內容 "已更新 WordPress 6.9"
      Then 工具呼叫成功
      And 網站 "青禾官網" 的近況應為：
        | body                 | createdBy |
        | 已更新 WordPress 6.9 | mcp:Orca  |

    Example: 同時給專案與網站時失敗
      Given 系統中有以下專案：
        | name       | client   | category |
        | 青禾新官網 | 青禾設計 | new_site |
      When AI 助理呼叫工具 "add_update"，專案 "青禾新官網"、網站 "青禾官網"、內容 "x"
      Then 工具呼叫失敗，原因為 INVALID_ARGUMENT
      And 不應新增任何近況

    Example: 空白內容時失敗
      When AI 助理呼叫工具 "add_update"，網站 "青禾官網"、內容 "   "
      Then 工具呼叫失敗，原因為 INVALID_ARGUMENT

    Example: 超過 5000 字時失敗
      When AI 助理呼叫工具 "add_update"，網站 "青禾官網"、內容 5001 個字
      Then 工具呼叫失敗，原因為 INVALID_ARGUMENT

    Example: 網站不存在時失敗
      When AI 助理呼叫工具 "add_update"，網站 id "00000000-0000-4000-8000-000000000000"、內容 "x"
      Then 工具呼叫失敗，原因為 NOT_FOUND
