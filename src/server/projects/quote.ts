import { eq } from 'drizzle-orm'

import { db } from '@/db'
import { projects } from '@/db/schema'
import { fail, type ActionState } from '@/server/actions/helpers'
import { createGeneratedQuote } from '@/server/quotes/manual'

/**
 * 從專案產生報價草稿，沿用既有報價單 / PDF / 寄送流程。
 *
 * 與續約報價的差異：項目由管理者手動輸入（可從方案範本帶入規格說明），
 * 沒有到期錨點，網站可以是空的（新網站專案還沒有網站）。
 * 寄送仍依寄送模式：手動模式在報價單頁按「寄出」，自動模式由 LINE 確認。
 *
 * 建立流程與「手動建立報價單」共用（createGeneratedQuote）：客戶、網站、幣別、
 * 標題跟著專案，開立日今天，有效期限、稅別、條款吃設定預設值。
 */

export type ProjectQuoteItemInput = {
  description: string
  quantity: string
  unit?: string
  unitPrice: string
  /** 從方案範本帶入：規格說明取範本內容 */
  planId?: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function createProjectQuote(
  projectId: string,
  items: ProjectQuoteItemInput[],
  actor: string,
): Promise<ActionState & { quoteId?: string }> {
  const project = UUID.test(projectId)
    ? await db.query.projects.findFirst({
        where: eq(projects.id, projectId),
        columns: { id: true, clientId: true },
      })
    : undefined
  if (!project) return fail('NOT_FOUND', '找不到這個專案')

  return createGeneratedQuote(
    // 專案報價的規格說明只取方案範本，不開放自填
    { clientId: project.clientId, projectId: project.id, items: items.map((i) => ({ ...i, specNote: undefined })) },
    actor,
    'quote.created_from_project',
  )
}
