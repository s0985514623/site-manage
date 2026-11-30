import { and, eq, inArray, isNull } from 'drizzle-orm'

import { db } from '@/db'
import { quotes, services } from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { fail, type ActionState } from '@/server/actions/helpers'

/**
 * 永久刪除報價單（明細、上傳的 PDF、附件、提醒紀錄跟著 cascade 刪除）。
 *
 * 只允許沒寄出過或已結束的單：草稿、待確認、已取消、已過期、客戶不續約。
 * 已寄出 / 客戶已同意的還在流程中，請用「取消」；已收款或已開發票的
 * 一律不能刪，否則帳對不起來、發票號碼也會被算成空白未使用。
 *
 * 涵蓋的續約項目放回待處理（等同這張單沒存在過），排程會重新擬草稿。
 */
export const DELETABLE_STATUSES = [
  'draft',
  'pending_approval',
  'cancelled',
  'expired',
  'rejected',
] as const

export function isQuoteDeletable(q: {
  status: string
  paidOn: string | null
  invoicedOn: string | null
}): boolean {
  return (
    (DELETABLE_STATUSES as readonly string[]).includes(q.status) && !q.paidOn && !q.invoicedOn
  )
}

class StatusChanged extends Error {}

export async function deleteQuote(
  quoteId: string,
  actor: string,
): Promise<ActionState & { siteId?: string | null; projectId?: string | null }> {
  const quote = await db.query.quotes.findFirst({ where: eq(quotes.id, quoteId) })
  if (!quote) return fail('NOT_FOUND', '找不到這張報價單')
  if (quote.paidOn || quote.invoicedOn) {
    return fail('INVALID_QUOTE_STATUS', '已收款或已開發票的報價單不能刪除')
  }
  if (!isQuoteDeletable(quote)) {
    return fail('INVALID_QUOTE_STATUS', '已寄出或客戶已同意的報價單不能刪除，請改用「取消這張報價單」')
  }

  const deleted = await db.transaction(async (tx) => {
    const released = await tx
      .update(services)
      .set({ currentQuoteId: null, renewalState: 'upcoming', updatedAt: new Date() })
      .where(eq(services.currentQuoteId, quoteId))
      .returning({ id: services.id })

    // 條件與上面的檢查相同：檢查後狀態被改掉（例如剛好被寄出）就不刪
    const [row] = await tx
      .delete(quotes)
      .where(
        and(
          eq(quotes.id, quoteId),
          inArray(quotes.status, [...DELETABLE_STATUSES]),
          isNull(quotes.paidOn),
          isNull(quotes.invoicedOn),
        ),
      )
      .returning({ id: quotes.id })
    if (!row) throw new StatusChanged()
    return released.length
  }).catch((error: unknown) => {
    if (error instanceof StatusChanged) return null
    throw error
  })
  if (deleted === null) return fail('INVALID_QUOTE_STATUS', '報價單狀態剛被變更，請重新整理後再試')

  await logActivity(actor, 'quote.deleted', 'quote', quoteId, {
    quoteNo: quote.quoteNo,
    status: quote.status,
    source: quote.source,
    total: quote.total,
    releasedServices: deleted,
  })
  return { ok: true, siteId: quote.siteId, projectId: quote.projectId }
}
