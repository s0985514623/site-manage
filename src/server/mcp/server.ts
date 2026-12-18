import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

import { today } from '@/lib/dates'
import type { McpContext } from './context'
import { registerTools, type AnyToolDef } from './registry'
import { ALL_TOOLS } from './tools'

export const MCP_SERVER_NAME = 'site-manager'
export const MCP_SERVER_VERSION = '0.1.0'

/** server instructions：每個請求重建，所以「今天」永遠是當下的台北日期 */
export function buildInstructions(todayStr: string): string {
  return [
    '冠澄網站管理系統（單一使用者）的資料存取工具：客戶、網站、服務項目、專案、近況、報價單。',
    `今天是 ${todayStr}（Asia/Taipei）。相對日期一律以此換算，不要用你自己的系統時間。日期格式 YYYY-MM-DD，金額為字串。`,
    '所有 id 都是 UUID。修改前先用 list_* / get_* / search 查到正確的 id，不要猜。',
    '不提供任何刪除；需要刪除請管理者到後台操作。',
    '報價單建立後停在草稿，不會寄出或推 LINE；寄出由管理者在後台按。',
    '近況只能新增一則文字，不能編輯或刪除。',
    '帳密只回用途、網址與帳號，不回密碼；EPP Code 不回傳。',
  ].join('\n')
}

/** stateless：每個 HTTP 請求各建一個 server，依權杖權限註冊工具 */
export function createMcpServer(ctx: McpContext, tools: readonly AnyToolDef[] = ALL_TOOLS): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    { instructions: buildInstructions(today()) },
  )
  registerTools(server, ctx, tools)
  return server
}
