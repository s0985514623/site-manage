import { and, desc, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { apiTokens, apiTokenScopeEnum } from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { randomToken, sha256 } from '@/lib/crypto'
import { fail, formError, type ActionState } from '@/server/actions/helpers'

/**
 * API 權杖（給 AI 助理連 /api/mcp，也可以查 /api/agent/sites）。
 *
 * - 可同時有多支，分「唯讀」與「讀寫」。
 * - 資料庫只存 sha256；明文只在 createApiToken 回傳這一次。
 * - 撤銷 = 設定 revoked_at，紀錄保留（稽核的 actor 是 mcp:<名稱>，要能對回是哪一支）。
 * - 每次驗證成功更新 last_used_at，設定頁看得出哪支權杖還在用。
 */

export type ApiTokenScope = (typeof apiTokenScopeEnum.enumValues)[number]

export const SCOPE_LABEL: Record<ApiTokenScope, string> = {
  read: '唯讀',
  read_write: '讀寫',
}

/** 明文前綴：一眼看得出是哪個系統、哪種權杖（舊的 AI 助理權杖是 sm_agent_） */
export const API_TOKEN_PREFIX = 'sm_api_'

/** 驗證成功後交給呼叫端的身分（不含雜湊） */
export type ApiTokenIdentity = {
  id: string
  name: string
  scope: ApiTokenScope
}

const createSchema = z.object({
  name: z.string().trim().min(1, '請填寫權杖名稱').max(50, '權杖名稱最多 50 字'),
  scope: z.enum(apiTokenScopeEnum.enumValues, '請選擇權限'),
})

export async function createApiToken(
  input: { name: string; scope: string },
  actor: string,
): Promise<ActionState & { token?: string; id?: string }> {
  const parsed = createSchema.safeParse(input)
  if (!parsed.success) return formError(parsed.error)

  /**
   * 名稱不可和任何既有權杖（含已撤銷）相同：稽核的 actor 是 mcp:<名稱>，
   * 重名就分不出是哪一支做的（外洩時要追「那一支做了什麼」）。
   */
  const existing = await db.query.apiTokens.findFirst({
    where: eq(apiTokens.name, parsed.data.name),
    columns: { id: true },
  })
  if (existing) {
    return fail('INVALID_ARGUMENT', '已有同名權杖（含已撤銷的），請換一個名稱')
  }

  const token = API_TOKEN_PREFIX + randomToken(32)
  const [row] = await db
    .insert(apiTokens)
    .values({ name: parsed.data.name, scope: parsed.data.scope, tokenHash: sha256(token) })
    .returning({ id: apiTokens.id })

  await logActivity(actor, 'api_token.created', 'api_token', row.id, {
    name: parsed.data.name,
    scope: parsed.data.scope,
  })
  return { ok: true, token, id: row.id }
}

export async function revokeApiToken(id: string, actor: string): Promise<ActionState> {
  if (!z.uuid().safeParse(id).success) return fail('NOT_FOUND', '找不到這支權杖')

  const [row] = await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id, name: apiTokens.name })
  if (!row) return fail('NOT_FOUND', '找不到這支權杖，或已經撤銷')

  await logActivity(actor, 'api_token.revoked', 'api_token', row.id, { name: row.name })
  return { ok: true }
}

/** 設定頁列表：新的在前，不含雜湊 */
export async function listApiTokens() {
  return db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      scope: apiTokens.scope,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens)
    .orderBy(desc(apiTokens.createdAt))
}

/** 從 Authorization: Bearer <token> 取出權杖；沒有就回 null */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization') ?? ''
  const provided = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim()
  return provided || null
}

/**
 * 驗證權杖明文。未撤銷且雜湊相符才回傳身分，同時記錄最後使用時間。
 *
 * 以雜湊做等值查詢（unique index）：雜湊是 sha256，查詢時間不會洩漏明文內容，
 * 不需要像單一權杖那樣逐一 safeEqual。
 */
export async function verifyApiToken(provided: string | null): Promise<ApiTokenIdentity | null> {
  if (!provided || !provided.startsWith(API_TOKEN_PREFIX)) return null
  const [row] = await db
    .update(apiTokens)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(apiTokens.tokenHash, sha256(provided)), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id, name: apiTokens.name, scope: apiTokens.scope })
  return row ?? null
}
