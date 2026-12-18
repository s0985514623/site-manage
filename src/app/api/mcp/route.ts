import { handleMcpPost, methodNotAllowed } from '@/server/mcp/handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * MCP 端點（Streamable HTTP、stateless、JSON 回應），給 AI 助理（Orca / Claude Code）讀寫資料。
 *
 *   claude mcp add --transport http --scope user site-manager "$APP_URL/api/mcp" \
 *     --header "Authorization: Bearer <權杖>"
 *
 * 權杖在設定頁「MCP／API 權杖」產生（唯讀或讀寫）。流程見 server/mcp/handler.ts。
 */
export async function POST(request: Request) {
  return handleMcpPost(request)
}

export async function GET() {
  return methodNotAllowed()
}

export async function DELETE() {
  return methodNotAllowed()
}
