import { logActivity } from '@/lib/activity'
import { listSitesForAgent } from '@/server/agent/sites'
import { authorizeAgent } from '@/server/agent/token'

export const dynamic = 'force-dynamic'

/**
 * AI 助理查詢網站清單（唯讀）。
 *
 *   curl -H "Authorization: Bearer $SITE_MANAGER_AGENT_TOKEN" "$APP_URL/api/agent/sites"
 *
 * 權杖在設定頁「AI 助理 API」產生；「MCP／API 權杖」產生的權杖也可以用。回傳內容不含任何密碼，見 server/agent/sites.ts。
 */
export async function GET(request: Request) {
  const auth = await authorizeAgent(request)
  if (!auth) {
    return Response.json({ error: 'unauthorized' }, { status: 401 })
  }
  const sites = await listSitesForAgent()
  await logActivity('agent', 'agent.sites_listed', null, null, {
    count: sites.length,
    ...(auth.apiTokenName ? { apiToken: auth.apiTokenName } : {}),
  })
  return Response.json(
    { sites },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
