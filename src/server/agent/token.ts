import { logActivity } from '@/lib/activity'
import { randomToken, safeEqual, sha256 } from '@/lib/crypto'
import { getSettings, updateSettings } from '@/lib/settings'

/**
 * AI 助理 API（/api/agent/*）的權杖。
 *
 * 給外部的 AI 助理（例如本機的 coding agent）唯讀查詢網站清單用。
 * 放資料庫而不是環境變數：可以在設定頁自己產生與撤銷，不必連進 VPS 改 .env。
 * 資料庫只存 sha256，明文只在產生當下回傳一次；重新產生即讓舊的失效。
 */

const PREFIX = 'sm_agent_'

export async function generateAgentToken(actor: string): Promise<string> {
  const token = PREFIX + randomToken(32)
  await updateSettings({
    agentTokenHash: sha256(token),
    agentTokenCreatedAt: new Date(),
  })
  await logActivity(actor, 'agent_token.generated', 'settings')
  return token
}

export async function revokeAgentToken(actor: string): Promise<void> {
  await updateSettings({ agentTokenHash: null, agentTokenCreatedAt: null })
  await logActivity(actor, 'agent_token.revoked', 'settings')
}

/** 設定頁顯示用：有沒有權杖、什麼時候產生的（不含權杖本身） */
export async function agentTokenStatus(): Promise<{ createdAt: Date | null }> {
  const config = await getSettings()
  return { createdAt: config.agentTokenHash ? config.agentTokenCreatedAt : null }
}

/** Authorization: Bearer <token>。尚未產生權杖時一律拒絕 */
export async function authorizeAgent(request: Request): Promise<boolean> {
  const header = request.headers.get('authorization') ?? ''
  const provided = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim()
  if (!provided) return false
  const { agentTokenHash } = await getSettings()
  if (!agentTokenHash) return false
  // 比對雜湊：長度固定，也不會以回應時間洩漏權杖內容
  return safeEqual(sha256(provided), agentTokenHash)
}
