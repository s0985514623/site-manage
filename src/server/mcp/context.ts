import type { ApiTokenIdentity, ApiTokenScope } from '@/server/api-tokens'

/**
 * 一次 MCP 請求的身分。由 /api/mcp 驗證權杖後建立，傳給每個工具。
 *
 * 寫入工具呼叫服務層時，actor 一律傳 ctx.actor（= mcp:<權杖名稱>），
 * 稽核紀錄才分得出是後台（email）還是哪一支 AI 權杖做的。
 */
export type McpContext = {
  tokenId: string
  tokenName: string
  scope: ApiTokenScope
  /** 稽核紀錄的 actor：mcp:<權杖名稱> */
  actor: string
}

export function mcpActor(tokenName: string): string {
  return `mcp:${tokenName}`
}

export function contextFromToken(token: ApiTokenIdentity): McpContext {
  return {
    tokenId: token.id,
    tokenName: token.name,
    scope: token.scope,
    actor: mcpActor(token.name),
  }
}
