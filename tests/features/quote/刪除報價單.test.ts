import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { deleteQuote } from '@/server/quotes/delete'

import { 報價單, 報價單包含服務項目, 有報價單, 有客戶, 有服務項目, 有網站 } from '../../support/given'

const ACTOR = 'owner@example.com'

const 報價 = (status: 'draft' | 'pending_approval' | 'sent' | 'accepted' | 'cancelled' | 'expired' | 'rejected', paidOn?: string) =>
  有報價單({
    quote_no: '261101',
    client: '小森咖啡',
    site: '小森咖啡官網',
    status,
    anchor_date: '2026-12-20',
    valid_until: '2026-11-24',
    total: '8400',
    paid_on: paidOn,
  })

describe('刪除報價單', () => {
  beforeEach(async () => {
    await 有客戶('小森咖啡')
    await 有網站('小森咖啡官網', '小森咖啡')
  })

  it.each(['draft', 'pending_approval', 'cancelled', 'expired', 'rejected'] as const)('%s 可以刪除', async (status) => {
    const q = await 報價(status)
    expect((await deleteQuote(q.id, ACTOR)).ok).toBe(true)
    expect(await 報價單('261101')).toBeUndefined()
  })

  it.each(['sent', 'accepted'] as const)('%s 不能刪除', async (status) => {
    const q = await 報價(status)
    const r = await deleteQuote(q.id, ACTOR)
    expect(r.violationType).toBe('INVALID_QUOTE_STATUS')
    expect(await 報價單('261101')).toBeDefined()
  })

  it('已收款不能刪除', async () => {
    const q = await 報價('accepted', '2026-11-10')
    expect((await deleteQuote(q.id, ACTOR)).error).toContain('已收款')
  })

  it('涵蓋的續約項目放回待處理', async () => {
    await 有服務項目('小森咖啡官網', { identifier: 'koumori.tw', type: 'domain', expiresAt: '2026-12-20', priceAmount: '1200' })
    const q = await 報價('draft')
    await 報價單包含服務項目('261101', 'koumori.tw')

    expect((await deleteQuote(q.id, ACTOR)).ok).toBe(true)
    const s = await db.query.services.findFirst()
    expect(s?.currentQuoteId).toBeNull()
    expect(s?.renewalState).toBe('upcoming')
  })
})
