import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { activityLogs, invoiceTracks, invoiceVoids, quotes } from '@/db/schema'
import { describeRange, voidDeadline } from '@/lib/invoice'
import {
  clearInvoice,
  periodSummary,
  recordInvoice,
  suggestInvoiceNo,
  voidBlankNumber,
  voidInvoice,
} from '@/server/invoices'
import { deleteQuote } from '@/server/quotes/delete'

import { fakeNet } from '../../fakes/network'
import { 今天是 } from '../../support/clock'
import { 排程執行 } from '../../support/cron'
import { 報價單, 有報價單, 有客戶, 有網站, 系統設定為 } from '../../support/given'

const ACTOR = 'owner@example.com'

async function id(quoteNo: string) {
  return (await 報價單(quoteNo))!.id
}

/** 報價單 "<quote_no>" 登記發票 */
async function 登記發票(quoteNo: string, invoicedOn: string, invoiceNo = '') {
  return recordInvoice(await id(quoteNo), { invoicedOn, invoiceNo }, ACTOR)
}

/** 管理者作廢報價單 "<quote_no>" 的發票 */
async function 作廢(quoteNo: string, opts: { reason?: string; voidedOn?: string } = {}) {
  return voidInvoice(await id(quoteNo), { reason: opts.reason ?? '客戶要求改抬頭', voidedOn: opts.voidedOn }, ACTOR)
}

/** 管理者在發票頁登記作廢號碼 */
const 登記作廢號碼 = (invoiceNo: string, reason = '印壞', opts: { periodStart?: string; voidedOn?: string } = {}) =>
  voidBlankNumber({ periodStart: opts.periodStart ?? '2026-11-01', invoiceNo, reason, voidedOn: opts.voidedOn }, ACTOR)

const 作廢紀錄 = () => db.select().from(invoiceVoids)

beforeEach(async () => {
  今天是('2026-11-16')
  await 有客戶('小森咖啡')
  await 有網站('小森咖啡官網', '小森咖啡')
  const base = { client: '小森咖啡', site: '小森咖啡官網', status: 'accepted' as const, valid_until: '2026-11-24', total: '8400' }
  await 有報價單({ ...base, quote_no: '261101', paid_on: '2026-11-10' })
  await 有報價單({ ...base, quote_no: '261102' })
  await db.insert(invoiceTracks).values({ periodStart: '2026-11-01', prefix: 'AB', startNo: 12345600, endNo: 12345649 })
})

describe('前置（狀態）- 報價單要有發票紀錄，而且要有號碼', () => {
  it('沒有發票紀錄的報價單不能作廢', async () => {
    const r = await 作廢('261101')
    expect(r.violationType).toBe('INVALID_QUOTE_STATUS')
  })

  it('只登記開立日沒有號碼的發票不能作廢，改用清除發票紀錄', async () => {
    await 登記發票('261101', '2026-11-12')
    const r = await 作廢('261101')
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(r.error).toContain('清除發票紀錄')
  })
})

describe('前置（參數）- 作廢原因必填；作廢日不可晚於今天、不可早於開立日', () => {
  beforeEach(async () => {
    await 登記發票('261101', '2026-11-12', 'AB-12345600')
  })

  it('作廢原因空白時失敗', async () => {
    const r = await 作廢('261101', { reason: '  ' })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(await 作廢紀錄()).toHaveLength(0)
  })

  it('作廢日晚於今天或早於開立日時失敗', async () => {
    expect((await 作廢('261101', { voidedOn: '2026-11-17' })).violationType).toBe('INVALID_ARGUMENT')
    expect((await 作廢('261101', { voidedOn: '2026-11-11' })).violationType).toBe('INVALID_ARGUMENT')
    expect((await 報價單('261101'))?.invoiceNo).toBe('AB12345600')
  })
})

describe('前置（期限）- 作廢日不得晚於次期第一個月 15 日', () => {
  it('作廢期限是次期第一個月 15 日（跨年）', () => {
    expect(voidDeadline('2026-11-01')).toBe('2027-01-15')
    expect(voidDeadline('2026-01-01')).toBe('2026-03-15')
  })

  it('期限當天可以作廢、隔天被擋下並提示改開折讓', async () => {
    今天是('2026-12-10')
    await 登記發票('261101', '2026-12-10', 'AB-12345600')
    今天是('2027-01-16')
    const late = await 作廢('261101', { voidedOn: '2027-01-16' })
    expect(late.violationType).toBe('VOID_PERIOD_CLOSED')
    expect(late.error).toContain('折讓')
    expect((await 作廢('261101', { voidedOn: '2027-01-15' })).ok).toBe(true)
  })
})

describe('後置（狀態）- 作廢後留紀錄、報價單回到未開發票、寫稽核', () => {
  beforeEach(async () => {
    await 登記發票('261101', '2026-11-12', 'AB-12345600')
  })

  it('作廢成功留下紀錄並清空報價單的發票欄位', async () => {
    const r = await 作廢('261101', { reason: '客戶要求改抬頭' })
    expect(r.ok).toBe(true)
    const [v] = await 作廢紀錄()
    expect(v).toMatchObject({
      invoiceNo: 'AB12345600',
      periodStart: '2026-11-01',
      invoicedOn: '2026-11-12',
      voidedOn: '2026-11-16',
      reason: '客戶要求改抬頭',
      quoteId: await id('261101'),
      quoteNo: '261101',
      clientName: '小森咖啡',
      actor: ACTOR,
    })
    expect(Number(v.amount)).toBe(8400)
    const q = await 報價單('261101')
    expect(q?.invoicedOn).toBeNull()
    expect(q?.invoiceNo).toBeNull()
    const logs = await db.select().from(activityLogs).where(eq(activityLogs.action, 'quote.invoice_voided'))
    expect(logs).toHaveLength(1)
    expect(logs[0].entityId).toBe(await id('261101'))
  })

  it('已收款的報價單作廢後回到已收款未開發票', async () => {
    await 作廢('261101', { reason: '金額開錯' })
    const q = await 報價單('261101')
    expect(q?.paidOn).toBe('2026-11-10')
    expect(q?.invoicedOn).toBeNull()
  })

  it('同一張報價單作廢兩次（兩個不同號碼）都留紀錄', async () => {
    await 作廢('261101', { reason: '抬頭錯' })
    expect((await 登記發票('261101', '2026-11-13', 'AB-12345601')).ok).toBe(true)
    expect((await 作廢('261101', { reason: '統編錯' })).ok).toBe(true)
    const rows = await db.select().from(invoiceVoids).where(eq(invoiceVoids.quoteId, await id('261101')))
    expect(rows.map((r) => r.invoiceNo).sort()).toEqual(['AB12345600', 'AB12345601'])
  })
})

describe('後置（號碼）- 作廢過的號碼這一期不再是空白號碼，也不能再登記', () => {
  it('作廢的號碼不算空白、不會被預填', async () => {
    await 登記發票('261101', '2026-11-12', 'AB-12345600')
    await 作廢('261101', { reason: '抬頭錯' })
    const s = await periodSummary('2026-11-01')
    expect(s.tracks[0].unused.map(describeRange)).toEqual(['AB-12345601 ～ AB-12345649（49 張）'])
    expect(s.unusedCount).toBe(49)
    expect(s.voids.map((v) => v.invoiceNo)).toEqual(['AB12345600'])
    expect(await suggestInvoiceNo()).toBe('AB12345601')
  })

  it('作廢後可以用新號碼重新登記', async () => {
    await 登記發票('261101', '2026-11-12', 'AB-12345600')
    await 作廢('261101', { reason: '抬頭錯' })
    expect((await 登記發票('261101', '2026-11-13', 'AB-12345601')).ok).toBe(true)
  })

  it('作廢過的號碼同一期不能再登記到任何報價單', async () => {
    await 登記發票('261101', '2026-11-12', 'AB-12345600')
    await 作廢('261101', { reason: '抬頭錯' })
    for (const quoteNo of ['261101', '261102']) {
      const r = await 登記發票(quoteNo, '2026-11-13', 'AB-12345600')
      expect(r.violationType).toBe('INVALID_ARGUMENT')
      expect(r.error).toContain('已作廢')
    }
  })

  it('作廢過的號碼在不同期可以登記', async () => {
    await 登記發票('261101', '2026-11-12', 'CD-00000001')
    await 作廢('261101', { reason: '抬頭錯' })
    今天是('2027-11-16')
    expect((await 登記發票('261102', '2027-11-16', 'CD-00000001')).ok).toBe(true)
  })

  it('該期沒登記字軌時仍可作廢', async () => {
    await db.delete(invoiceTracks)
    await 登記發票('261101', '2026-11-12', 'CD-00000001')
    expect((await 作廢('261101', { reason: '抬頭錯' })).ok).toBe(true)
  })
})

describe('併發 - 重複作廢只會留一筆', () => {
  beforeEach(async () => {
    await 登記發票('261101', '2026-11-12', 'AB-12345600')
  })

  it('同時送出兩次作廢只留一筆紀錄', async () => {
    const results = await Promise.all([作廢('261101'), 作廢('261101')])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.filter((r) => !r.ok)).toHaveLength(1)
    expect(await 作廢紀錄()).toHaveLength(1)
  })

  it('作廢後再作廢一次會失敗', async () => {
    await 作廢('261101', { reason: '抬頭錯' })
    const r = await 作廢('261101', { reason: '抬頭錯' })
    expect(r.violationType).toBe('INVALID_QUOTE_STATUS')
    expect(await 作廢紀錄()).toHaveLength(1)
  })
})

describe('清除發票紀錄維持原行為（登記打錯才用）', () => {
  it('清除發票紀錄不留作廢紀錄，號碼回到空白', async () => {
    await 登記發票('261101', '2026-11-12', 'AB-12345600')
    await clearInvoice(await id('261101'), ACTOR)
    expect(await 作廢紀錄()).toHaveLength(0)
    expect(await suggestInvoiceNo()).toBe('AB12345600')
  })
})

describe('刪除報價單 - 有作廢紀錄的報價單可以刪除，作廢紀錄保留', () => {
  it('刪除報價單後作廢紀錄保留單號與客戶快照', async () => {
    await 登記發票('261102', '2026-11-12', 'AB-12345600')
    await 作廢('261102', { reason: '客戶取消' })
    const quoteId = await id('261102')
    await db.update(quotes).set({ status: 'cancelled' }).where(eq(quotes.id, quoteId))
    expect((await deleteQuote(quoteId, ACTOR)).ok).toBe(true)
    const [v] = await 作廢紀錄()
    expect(v).toMatchObject({ invoiceNo: 'AB12345600', quoteId: null, quoteNo: '261102', clientName: '小森咖啡' })
  })
})

describe('沒有對應報價單的號碼也能作廢（印壞、開錯的空白發票）', () => {
  it('登記沒有對應報價單的作廢號碼，之後不算空白', async () => {
    expect((await 登記作廢號碼('AB-12345649')).ok).toBe(true)
    const s = await periodSummary('2026-11-01')
    expect(s.tracks[0].unused.map(describeRange)).toEqual(['AB-12345600 ～ AB-12345648（49 張）'])
    const [v] = await 作廢紀錄()
    expect(v).toMatchObject({ invoiceNo: 'AB12345649', quoteId: null, invoicedOn: null, reason: '印壞', voidedOn: '2026-11-16' })
  })

  it('不在字軌內的號碼不能登記作廢', async () => {
    expect((await 登記作廢號碼('AB-12345700')).violationType).toBe('INVALID_ARGUMENT')
  })

  it('已登記在報價單上的號碼不能從發票頁作廢', async () => {
    await 登記發票('261101', '2026-11-12', 'AB-12345600')
    const r = await 登記作廢號碼('AB-12345600')
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(r.error).toContain('報價單')
  })

  it('同一期同一個號碼不能作廢兩次', async () => {
    await 登記作廢號碼('AB-12345649')
    expect((await 登記作廢號碼('AB-12345649')).violationType).toBe('INVOICE_ALREADY_VOIDED')
    expect(await 作廢紀錄()).toHaveLength(1)
  })

  it('期別格式錯誤或不是單月 1 日時不能登記作廢號碼', async () => {
    for (const periodStart of ['2026-12-01', '2026/11/01', '']) {
      expect((await 登記作廢號碼('AB-12345649', '印壞', { periodStart })).violationType).toBe('INVALID_ARGUMENT')
    }
    expect(await 作廢紀錄()).toHaveLength(0)
  })

  it('作廢日早於該期第一天時不能登記作廢號碼', async () => {
    const r = await 登記作廢號碼('AB-12345649', '印壞', { voidedOn: '2026-10-31' })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(r.error).toContain('該期第一天')
    expect(await 作廢紀錄()).toHaveLength(0)
  })

  it('同時登記發票與登記作廢號碼處理同一個號碼時只會成功一個', async () => {
    const results = await Promise.all([
      登記發票('261101', '2026-11-12', 'AB-12345649'),
      登記作廢號碼('AB-12345649'),
    ])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    const failed = results.find((r) => !r.ok)!
    expect(failed.violationType).toBe('INVALID_ARGUMENT')
    const onQuote = (await 報價單('261101'))?.invoiceNo === 'AB12345649'
    const voided = (await 作廢紀錄()).length === 1
    expect(onQuote !== voided).toBe(true)
  })

  it('超過申報期限不能登記作廢號碼', async () => {
    今天是('2027-01-16')
    expect((await 登記作廢號碼('AB-12345649')).violationType).toBe('VOID_PERIOD_CLOSED')
  })
})

describe('空白號碼提醒加上本期作廢張數', () => {
  it('空白號碼提醒列出本期作廢張數，空白區間不含作廢號碼', async () => {
    await 系統設定為({ autoSend: false, lineAdmin: true })
    await 登記發票('261101', '2026-11-12', 'AB-12345600')
    await 作廢('261101', { reason: '抬頭錯' })
    await 登記作廢號碼('AB-12345649')
    今天是('2027-01-04')
    await 排程執行('invoice-blank')
    const texts = fakeNet.lineTexts()
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('本期作廢 2 張')
    expect(texts[0]).toContain('AB-12345601 ～ AB-12345648（48 張）')
  })
})
