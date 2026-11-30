import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { invoiceTracks } from '@/db/schema'
import { describeRange, isFirstMondayOfOddMonth, periodStartOf, previousPeriodStart, unusedRanges } from '@/lib/invoice'
import { addInvoiceTrack, clearInvoice, recordInvoice } from '@/server/invoices'

import { fakeNet } from '../../fakes/network'
import { 今天是 } from '../../support/clock'
import { 排程執行 } from '../../support/cron'
import { 報價單, 有報價單, 有客戶, 有網站, 系統設定為 } from '../../support/given'

const ACTOR = 'owner@example.com'

const 已收款報價 = (quoteNo: string, paidOn: string | null = '2026-11-10') =>
  有報價單({
    quote_no: quoteNo,
    client: '小森咖啡',
    site: '小森咖啡官網',
    status: 'accepted',
    anchor_date: '2026-12-20',
    valid_until: '2026-11-24',
    total: '8400',
    paid_on: paidOn ?? undefined,
  })

const 字軌 = (periodStart: string, prefix: string, startNo: number, endNo: number) =>
  db.insert(invoiceTracks).values({ periodStart, prefix, startNo, endNo })

describe('發票號碼與期別', () => {
  it('期別以單月 1 日表示，上一期跨年', () => {
    expect(periodStartOf('2026-12-31')).toBe('2026-11-01')
    expect(periodStartOf('2026-11-01')).toBe('2026-11-01')
    expect(previousPeriodStart('2027-01-04')).toBe('2026-11-01')
    expect(previousPeriodStart('2026-03-02')).toBe('2026-01-01')
  })

  it.each([
    ['2027-01-04', true],
    ['2026-11-02', true],
    ['2026-11-09', false], // 第二個週一
    ['2026-12-07', false], // 雙月
    ['2026-11-03', false], // 週二
  ])('單月第一個週一：%s → %s', (date, expected) => {
    expect(isFirstMondayOfOddMonth(date)).toBe(expected)
  })

  it('空白區間扣掉已用號碼', () => {
    const ranges = unusedRanges({ prefix: 'AB', startNo: 12345600, endNo: 12345649 }, [
      'AB12345600',
      'AB12345601',
      'AB12345610',
      'CD12345605', // 別的字軌，不算
    ])
    expect(ranges.map(describeRange)).toEqual([
      'AB-12345602 ～ AB-12345609（8 張）',
      'AB-12345611 ～ AB-12345649（39 張）',
    ])
  })
})

describe('登記已開發票', () => {
  beforeEach(async () => {
    await 有客戶('小森咖啡')
    await 有網站('小森咖啡官網', '小森咖啡')
  })

  it('收款後登記開立日與號碼，號碼統一存成不含減號', async () => {
    const q = await 已收款報價('261101')
    const r = await recordInvoice(q.id, { invoicedOn: '2026-11-12', invoiceNo: 'ab-12345678' }, ACTOR)
    expect(r.ok).toBe(true)
    const saved = await 報價單('261101')
    expect(saved?.invoicedOn).toBe('2026-11-12')
    expect(saved?.invoiceNo).toBe('AB12345678')
  })

  it('號碼可以留空，只記開立日', async () => {
    const q = await 已收款報價('261101')
    expect((await recordInvoice(q.id, { invoicedOn: '2026-11-12', invoiceNo: '' }, ACTOR)).ok).toBe(true)
    expect((await 報價單('261101'))?.invoiceNo).toBeNull()
  })

  it('先開發票再請款：客戶已同意、還沒收款也能登記', async () => {
    const q = await 已收款報價('261101', null)
    const r = await recordInvoice(q.id, { invoicedOn: '2026-11-12', invoiceNo: 'AB12345678' }, ACTOR)
    expect(r.ok).toBe(true)
    const saved = await 報價單('261101')
    expect(saved?.invoicedOn).toBe('2026-11-12')
    expect(saved?.paidOn).toBeNull()
  })

  it('草稿不能登記', async () => {
    const q = await 有報價單({ quote_no: '261103', client: '小森咖啡', site: '小森咖啡官網', status: 'draft', valid_until: '2026-11-24', total: '8400' })
    const r = await recordInvoice(q.id, { invoicedOn: '2026-11-12', invoiceNo: '' }, ACTOR)
    expect(r.violationType).toBe('INVALID_QUOTE_STATUS')
  })

  it('已開發票未收款的單，收款追蹤標示（已開發票）', async () => {
    await 系統設定為({ autoSend: false, lineAdmin: true })
    const q = await 有報價單({ quote_no: '261104', client: '小森咖啡', site: '小森咖啡官網', status: 'accepted', sent_at: '2026-11-01T10:00:00+08:00', accepted_at: '2026-11-03T10:00:00+08:00', anchor_date: '2026-11-23', valid_until: '2026-11-15', total: '8400' })
    await recordInvoice(q.id, { invoicedOn: '2026-11-12', invoiceNo: '' }, ACTOR)
    await 排程執行('payment-followup')
    const texts = fakeNet.lineTexts()
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('261104（已開發票）')
  })

  it('同一期同一個號碼不能登記兩次', async () => {
    const a = await 已收款報價('261101')
    const b = await 已收款報價('261102')
    await recordInvoice(a.id, { invoicedOn: '2026-11-12', invoiceNo: 'AB12345678' }, ACTOR)
    const r = await recordInvoice(b.id, { invoicedOn: '2026-11-13', invoiceNo: 'AB-12345678' }, ACTOR)
    expect(r.error).toContain('已經登記在另一張報價單上')
  })

  it('該期有登記字軌時，號碼必須在字軌內', async () => {
    await 字軌('2026-11-01', 'AB', 12345600, 12345649)
    const q = await 已收款報價('261101')
    const r = await recordInvoice(q.id, { invoicedOn: '2026-11-12', invoiceNo: 'AB12345700' }, ACTOR)
    expect(r.error).toContain('不在')
    expect((await recordInvoice(q.id, { invoicedOn: '2026-11-12', invoiceNo: 'AB12345601' }, ACTOR)).ok).toBe(true)
  })

  it('清除後可以重新登記', async () => {
    const q = await 已收款報價('261101')
    await recordInvoice(q.id, { invoicedOn: '2026-11-12', invoiceNo: 'AB12345678' }, ACTOR)
    const again = await recordInvoice(q.id, { invoicedOn: '2026-11-12', invoiceNo: 'AB12345679' }, ACTOR)
    expect(again.error).toContain('已經登記過')
    await clearInvoice(q.id, ACTOR)
    expect((await recordInvoice(q.id, { invoicedOn: '2026-11-12', invoiceNo: 'AB12345679' }, ACTOR)).ok).toBe(true)
  })
})

describe('登記字軌', () => {
  it('同一期同字軌的號碼不可重疊', async () => {
    const base = { periodStart: '2026-11-01', prefix: 'ab' }
    expect((await addInvoiceTrack({ ...base, startNo: '12345600', endNo: '12345649' }, ACTOR)).ok).toBe(true)
    const r = await addInvoiceTrack({ ...base, startNo: '12345640', endNo: '12345699' }, ACTOR)
    expect(r.error).toContain('重疊')
    expect((await addInvoiceTrack({ ...base, startNo: '12345650', endNo: '12345699' }, ACTOR)).ok).toBe(true)
  })

  it('期別必須是單月 1 日', async () => {
    const r = await addInvoiceTrack(
      { periodStart: '2026-12-01', prefix: 'AB', startNo: '12345600', endNo: '12345649' },
      ACTOR,
    )
    expect(r.error).toBe('請選擇期別')
  })
})

describe('空白發票上傳提醒', () => {
  beforeEach(async () => {
    await 系統設定為({ autoSend: false, lineAdmin: true })
    await 有客戶('小森咖啡')
    await 有網站('小森咖啡官網', '小森咖啡')
  })

  it('不是單月的第一個週一就不提醒', async () => {
    今天是('2026-11-16')
    const r = await 排程執行('invoice-blank')
    expect(r.body.skipped).toBeTruthy()
    expect(fakeNet.calls('line')).toHaveLength(0)
  })

  it('單月第一個週一推播上一期的空白號碼，同一天不重複', async () => {
    await 字軌('2026-11-01', 'AB', 12345600, 12345649)
    const q = await 已收款報價('261101')
    今天是('2026-11-20')
    await recordInvoice(q.id, { invoicedOn: '2026-11-20', invoiceNo: 'AB12345600' }, ACTOR)

    今天是('2027-01-04')
    await 排程執行('invoice-blank')
    const texts = fakeNet.lineTexts()
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('115 年 11–12 月')
    expect(texts[0]).toContain('AB-12345601 ～ AB-12345649（49 張）')

    await 排程執行('invoice-blank')
    expect(fakeNet.lineTexts()).toHaveLength(1)
  })

  it('上一期沒登記字軌時提醒去補登記', async () => {
    今天是('2027-01-04')
    await 排程執行('invoice-blank')
    expect(fakeNet.lineTexts()[0]).toContain('沒有登記字軌')
  })
})
