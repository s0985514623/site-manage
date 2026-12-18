import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'

import { logActivity } from '@/lib/activity'
import type { McpContext } from './context'
import {
  SYSTEM_ERROR_MESSAGE,
  ToolError,
  errorResult,
  jsonResult,
  toolErrorMessage,
} from './result'

/**
 * MCP 工具的宣告與註冊。
 *
 * 每支工具寫成一個 ToolDef（用 defineTool 包起來拿型別推導），放進 tools/ 底下各領域檔案的陣列，
 * 由 tools/index.ts 彙整。這裡統一處理：
 *  - 權限：read 權杖根本不註冊 write 工具（tools/list 看不到）；執行前再檢查一次。
 *  - 稽核：read 工具每次呼叫記一筆 mcp.read（工具名、筆數，不記內容）；
 *          write 工具的稽核由服務層記（actor = ctx.actor），這裡不重複記。
 *  - 錯誤：ToolError → isError「訊息（VIOLATION_TYPE）」；其他例外 → 「系統錯誤」。
 */

/** read：唯讀與讀寫權杖都能用；write：只有讀寫權杖。v1 不提供刪除工具。 */
export type ToolAccess = 'read' | 'write'

export type ToolDef<Shape extends z.ZodRawShape = z.ZodRawShape> = {
  /** snake_case，例：list_clients、create_site。不可以 delete_ 開頭（v1 不開放刪除） */
  name: string
  access: ToolAccess
  /** 給 AI 看的說明：做什麼、什麼時候用、有什麼限制 */
  description: string
  /** zod 欄位定義（物件的 shape），沒有參數就給 {} */
  inputSchema: Shape
  /**
   * 回傳值會轉成 JSON 回給 AI。
   * read 工具的稽核筆數：回傳陣列 → 長度；回傳 { items: [] } → items 長度；其他 → 1。
   * 業務失敗請 throw ToolError，或用 ensureOk(服務層結果)。
   */
  handler: (args: z.output<z.ZodObject<Shape>>, ctx: McpContext) => Promise<unknown>
}

/** 放進陣列用：參數型別各工具不同，執行期由 SDK 依 inputSchema 驗證後才呼叫 handler */
export type AnyToolDef = Omit<ToolDef, 'handler'> & {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (args: any, ctx: McpContext) => Promise<unknown>
}

/** 只是為了讓 handler 的 args 有型別；執行期原樣回傳 */
export function defineTool<Shape extends z.ZodRawShape>(def: ToolDef<Shape>): ToolDef<Shape> {
  return def
}

export function canUse(ctx: McpContext, access: ToolAccess): boolean {
  return access === 'read' || ctx.scope === 'read_write'
}

/** read 工具的稽核筆數 */
export function resultCount(data: unknown): number {
  if (Array.isArray(data)) return data.length
  if (data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items)) {
    return (data as { items: unknown[] }).items.length
  }
  return 1
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * UUID 型的 id 參數名稱 → 錯誤訊息用的中文。新增 id 參數要加進來
 * （「所有工具的 id 參數格式不正確時都回應 NOT_FOUND」測試會檢查名稱以 Id 結尾的參數，taxId 除外）。
 */
export const ID_LABEL: Record<string, string> = {
  clientId: '客戶',
  contactId: '聯絡人',
  siteId: '網站',
  projectId: '專案',
  milestoneId: '里程碑',
  quoteId: '報價單',
  planId: '方案範本',
  itemId: '報價明細',
  entityId: '對象',
}

/**
 * 參數裡列在 ID_LABEL 的 id（含巢狀，例如 items[].planId）必須是 UUID。
 * 不是 UUID 一律當「找不到」：所有工具回應一致，也不會讓資料庫的型別錯誤變成「系統錯誤」。
 * null／undefined／空字串不檢查（代表沒填或清空，交給工具自己判斷）。
 */
export function findInvalidId(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const v of value) {
      const bad = findInvalidId(v)
      if (bad) return bad
    }
    return null
  }
  if (!value || typeof value !== 'object') return null
  for (const [key, v] of Object.entries(value)) {
    if (key in ID_LABEL && typeof v === 'string' && v.trim() !== '' && !UUID.test(v.trim())) return key
    if (v && typeof v === 'object') {
      const bad = findInvalidId(v)
      if (bad) return bad
    }
  }
  return null
}

export async function runTool(
  def: AnyToolDef,
  args: unknown,
  ctx: McpContext,
): Promise<CallToolResult> {
  if (!canUse(ctx, def.access)) {
    return errorResult('這支權杖是唯讀，不能使用寫入工具（FORBIDDEN）')
  }
  const badId = findInvalidId(args)
  if (badId) {
    return errorResult(`找不到這個${ID_LABEL[badId]}（NOT_FOUND）`)
  }
  try {
    const data = await def.handler(args, ctx)
    if (def.access === 'read') {
      await logActivity(ctx.actor, 'mcp.read', null, null, {
        tool: def.name,
        count: resultCount(data),
      })
    }
    return jsonResult(data)
  } catch (error) {
    if (error instanceof ToolError) return errorResult(toolErrorMessage(error))
    console.error('[mcp] 工具執行失敗', { tool: def.name, error })
    return errorResult(SYSTEM_ERROR_MESSAGE)
  }
}

function annotationsFor(access: ToolAccess): ToolAnnotations {
  return access === 'read'
    ? { readOnlyHint: true, openWorldHint: false }
    : { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
}

/** 依權杖權限註冊工具：唯讀權杖跳過所有 write 工具 */
export function registerTools(server: McpServer, ctx: McpContext, tools: readonly AnyToolDef[]) {
  const seen = new Set<string>()
  for (const def of tools) {
    if (seen.has(def.name)) throw new Error(`MCP 工具名稱重複：${def.name}`)
    if (def.name.startsWith('delete_')) throw new Error(`v1 不開放刪除工具：${def.name}`)
    seen.add(def.name)
    if (!canUse(ctx, def.access)) continue

    server.registerTool(
      def.name,
      {
        description: def.description,
        // strict：多傳沒有定義的參數（打錯字、或刻意不開放的 clientId 之類）直接當參數錯誤，不默默忽略
        inputSchema: z.object(def.inputSchema).strict(),
        annotations: annotationsFor(def.access),
      },
      (args: unknown) => runTool(def, args, ctx),
    )
  }
}
