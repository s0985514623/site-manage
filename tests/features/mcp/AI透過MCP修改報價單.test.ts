import { describe, it } from 'vitest'

/**
 * AI 透過 MCP 修改報價單：T0 先放 it.todo 佔位，讓 test:coverage-map 對得上規格。
 * 由 T3（MCP update_quote） 改成真正的測試（名稱必須與 .feature 的 Example 完全相同）。
 */
describe('AI 透過 MCP 修改報價單', () => {
  it.todo('唯讀權杖看不到 update_quote')
  it.todo('沒有任何要更新的欄位時失敗')
  it.todo('傳入未開放的參數時失敗')
  it.todo('明細 id 不是 UUID 時回應找不到')
  it.todo('已寄出的報價單不能修改')
  it.todo('上傳的報價單不能修改')
  it.todo('帶了過期的 expectedUpdatedAt 時失敗')
  it.todo('AI 修改表頭')
  it.todo('AI 用明細 id 改單價並新增一列')
  it.todo('等你確認的報價單修改後退回草稿')
  it.todo('AI 修改報價單留下稽核紀錄且不推 LINE')
})
