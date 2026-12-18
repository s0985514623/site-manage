import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import type { ActionState, ViolationType } from '@/server/actions/helpers'

/**
 * 工具結果的共用格式：
 *  - 成功 → 一個 text content（JSON，縮排 2）
 *  - 領域錯誤（ToolError / 服務層回傳的 ActionState.error）→ isError，「中文訊息（VIOLATION_TYPE）」
 *  - 其他例外 → isError「系統錯誤，請稍後再試」，細節只寫 server log，不回給 AI
 */

export const SYSTEM_ERROR_MESSAGE = '系統錯誤，請稍後再試'

/** 工具內表示「業務上的失敗」：訊息會原樣回給 AI */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly violationType?: ViolationType,
  ) {
    super(message)
    this.name = 'ToolError'
  }
}

/**
 * 服務層回傳 ActionState：有 error 就丟 ToolError，沒有就原樣回傳。
 *
 *   const r = ensureOk(await createProject(input, ctx.actor))
 *   return { projectId: r.id }
 */
export function ensureOk<T extends ActionState>(state: T): T {
  if (state.error) throw new ToolError(state.error, state.violationType)
  return state
}

export function jsonResult(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data ?? null, null, 2) }] }
}

export function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

export function toolErrorMessage(error: ToolError): string {
  return error.violationType ? `${error.message}（${error.violationType}）` : error.message
}
