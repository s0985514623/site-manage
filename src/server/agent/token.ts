import { logActivity } from '@/lib/activity'
import { randomToken, safeEqual, sha256 } from '@/lib/crypto'
import { getSettings, updateSettings } from '@/lib/settings'
import { API_TOKEN_PREFIX, bearerToken, verifyApiToken } from '@/server/api-tokens'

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

/**
 * Authorization: Bearer <token>。接受兩種權杖：
 *  - 舊的 AI 助理權杖（settings.agent_token_hash，尚未產生時一律拒絕）
 *  - 設定頁產生的 API 權杖（api_tokens，唯讀或讀寫皆可）：site-ops skills 改用 MCP 前可以先換權杖
 * 驗證失敗回 null；成功回傳是哪支 API 權杖（舊權杖為 null）。
 */
export async function authorizeAgent(
  request: Request,
): Promise<{ apiTokenName: string | null } | null> {
  const provided = bearerToken(request)
  if (!provided) return null
  if (provided.startsWith(API_TOKEN_PREFIX)) {
    const token = await verifyApiToken(provided)
    return token ? { apiTokenName: token.name } : null
  }
  const { agentTokenHash } = await getSettings()
  if (!agentTokenHash) return null
  // 比對雜湊：長度固定，也不會以回應時間洩漏權杖內容
  return safeEqual(sha256(provided), agentTokenHash) ? { apiTokenName: null } : null
}
