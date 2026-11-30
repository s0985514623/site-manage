import { describe, expect, it } from 'vitest'

import { displayQuoteStatus, isQuoteSettled } from '@/lib/quote-display'

/** 已同意＋已收款＋已開發票 = 已完成；任一條件缺少就維持原狀態 */
describe('報價單顯示狀態', () => {
  it.each([
    [{ status: 'accepted', paidOn: '2026-11-10', invoicedOn: '2026-11-12' }, 'completed'],
    [{ status: 'accepted', paidOn: '2026-11-10', invoicedOn: null }, 'accepted'],
    [{ status: 'accepted', paidOn: null, invoicedOn: '2026-11-12' }, 'accepted'],
    [{ status: 'sent', paidOn: null, invoicedOn: '2026-11-12' }, 'sent'],
  ])('%o → %s', (q, expected) => {
    expect(displayQuoteStatus(q)).toBe(expected)
  })

  it('已完成與已結束的單不算未完成', () => {
    expect(['completed', 'rejected', 'cancelled', 'expired'].every((s) => isQuoteSettled(s as never))).toBe(true)
    expect(['draft', 'pending_approval', 'sent', 'accepted'].some((s) => isQuoteSettled(s as never))).toBe(false)
  })
})
