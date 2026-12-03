@command
Feature: 管理供應商

  服務項目的「供應商」是下拉選單，選項在設定頁維護。
  預設：主機 A2、Kinsta、路可（鎖定），網域 Gandi、GoDaddy、Cloudflare（含 CDN）、HiNet、精立。
  服務項目存的是名稱文字（AI 助理 API 與 site-ops skill 靠名稱判斷主機商），
  所以改名要一併更新服務項目；A2、Kinsta、路可鎖定，不能改名也不能刪除。
  每個供應商可設定適用類型，服務項目選該類型時才列出；沒設定 = 所有類型。

  Rule: 前置（狀態）- 預設有三家主機商與五家網域商

    Example: 系統預設提供八個供應商
      Then 供應商選單依序為 "A2"、"Kinsta"、"路可"、"Gandi"、"GoDaddy"、"Cloudflare"、"HiNet"、"精立"

  Rule: 前置（參數）- 名稱必填且不可重複（不分大小寫）

    Example: 名稱與既有供應商只差大小寫時新增失敗
      When 管理者新增供應商 "kinsta"
      Then 操作失敗，violation_type 為 "INVALID_ARGUMENT"

    Example: 新增供應商後出現在選單
      When 管理者新增供應商 "Namecheap"，適用類型 "domain"，排序 9
      Then 操作成功
      And 供應商選單最後一個為 "Namecheap"，適用類型 "domain"

  Rule: 後置（狀態）- 改名時一併更新服務項目上的名稱

    Example: 供應商改名後服務項目跟著改
      Given 網站 "官網" 有網域服務項目，供應商為 "Gandi"
      When 管理者把供應商 "Gandi" 改名為 "Gandi.net"
      Then 操作成功
      And 網站 "官網" 的網域服務項目供應商為 "Gandi.net"

  Rule: 前置（狀態）- 鎖定的供應商不能改名、不能刪除

    Example: 鎖定的供應商改名失敗
      When 管理者把供應商 "路可" 改名為 "路可主機"
      Then 操作失敗，violation_type 為 "PROVIDER_LOCKED"

    Example: 鎖定的供應商可以調整排序與適用類型
      When 管理者把供應商 "Kinsta" 的排序改為 9、適用類型改為 "hosting"、"cdn"
      Then 操作成功

    Example: 鎖定的供應商刪除失敗
      When 管理者刪除供應商 "A2"
      Then 操作失敗，violation_type 為 "PROVIDER_LOCKED"

  Rule: 前置（狀態）- 還有服務項目在用的供應商不能刪除

    Example: 有服務項目在用時刪除失敗
      Given 網站 "官網" 有網域服務項目，供應商為 "GoDaddy"
      When 管理者刪除供應商 "GoDaddy"
      Then 操作失敗
      And 供應商選單仍有 "GoDaddy"

    Example: 沒有服務項目在用時可以刪除
      When 管理者刪除供應商 "HiNet"
      Then 操作成功
      And 供應商選單沒有 "HiNet"
