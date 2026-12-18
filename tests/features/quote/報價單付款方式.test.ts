import { and, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { activityLogs, approvals, quotes } from '@/db/schema'
import { createApproval } from '@/lib/approvals'
import { renderQuotePdf } from '@/lib/pdf/render'
import { installmentAmounts, paymentLines, type PaymentInstallment } from '@/lib/payment-schedule'
import { updateSettings } from '@/lib/settings'
import { updateQuote, type QuoteEditInput } from '@/server/quotes/edit'
import { createManualQuote, type ManualQuoteInput } from '@/server/quotes/manual'
import { parseManualQuoteForm, parsePaymentScheduleForm, parseQuoteEditForm } from '@/server/quotes/manual-form'
import { registerPayment, runPaymentFollowup } from '@/server/quotes/payment'
import type { PaymentScheduleInput } from '@/server/quotes/validation'

import { 今天是 } from '../../support/clock'
import { 報價單, 有報價單, 有客戶, 客戶id, 系統設定為 } from '../../support/given'

const OWNER = 'owner@example.com'
const 頭尾各半: PaymentInstallment[] = [
  { label: '頭款', percent: 50 },
  { label: '尾款', percent: 50 },
]

/** "頭款:50,尾款:50" → [{ label: '頭款', percent: '50' }, …]（百分比保留字串，和表單一樣走字串轉數字） */
function 期別(text: string): PaymentScheduleInput {
  return text.split(',').map((part) => {
    const [label, percent] = part.split(':')
    return { label, percent }
  })
}

/** 管理者為客戶 "艾連盟" 手動建立報價單 "<title>"，單價 <price>（一項 1 式） */
async function 建立(title: string, price: string, opts: Partial<ManualQuoteInput> = {}) {
  return createManualQuote(
    {
      clientId: await 客戶id('艾連盟'),
      title,
      items: [{ description: title, quantity: '1', unitPrice: price }],
      ...opts,
    },
    OWNER,
  )
}

async function 已建立(title: string, price: string, opts: Partial<ManualQuoteInput> = {}) {
  const r = await 建立(title, price, opts)
  expect(r.ok).toBe(true)
  return r
}

async function 編輯(quoteNo: string, input: QuoteEditInput) {
  const q = await 報價單(quoteNo)
  if (!q) throw new Error(`測試資料錯誤：找不到報價單 ${quoteNo}`)
  return updateQuote(q.id, input, OWNER)
}

async function 付款方式(quoteNo: string) {
  return (await 報價單(quoteNo))?.paymentSchedule ?? null
}

async function PDF付款方式(quoteNo: string) {
  const q = await 報價單(quoteNo)
  if (!q) throw new Error(`測試資料錯誤：找不到報價單 ${quoteNo}`)
  return paymentLines(q.total, q.paymentSchedule, q.currency)
}

function 操作失敗(r: { ok?: boolean; violationType?: string }, violation: string) {
  expect(r.ok).not.toBe(true)
  expect(r.violationType).toBe(violation)
}

function 表單(fields: [string, string][]) {
  const form = new FormData()
  for (const [k, v] of fields) form.append(k, v)
  return form
}

async function 在提醒名單(quoteNo: string) {
  const r = await runPaymentFollowup(true)
  return r.reminded.includes(quoteNo)
}

describe('報價單付款方式', () => {
  beforeEach(async () => {
    今天是('2026-12-18')
    await 系統設定為({ autoSend: false, lineAdmin: false })
    await updateSettings({
      quoteValidDays: 14,
      defaultTaxMode: 'none',
      defaultTaxRate: '0.0500',
      quoteTerms: '匯款後開立發票',
    })
    await 有客戶('艾連盟')
  })

  describe('Rule: 預設一次付清', () => {
    it('沒指定付款方式時為一次付清', async () => {
      await 已建立('官網改版', '30000')
      expect(await 付款方式('261218')).toBeNull()
      expect(await PDF付款方式('261218')).toEqual(['一次付清　30,000'])
    })
  })

  describe('Rule: 建立時可以指定分期', () => {
    it('建立報價單時指定頭款 50%、尾款 50%', async () => {
      const r = await 已建立('官網改版', '30000', { paymentSchedule: 頭尾各半 })
      expect(await 付款方式('261218')).toEqual(頭尾各半)
      expect(await PDF付款方式('261218')).toEqual(['頭款 50%　15,000', '尾款 50%　15,000'])
      // 實際渲染一次 PDF：分期列不會讓版面出錯
      const pdf = await renderQuotePdf(r.quoteId!)
      expect(pdf.buffer.subarray(0, 4).toString()).toBe('%PDF')
    })

    it('建立報價單時可以填匯款期限', async () => {
      await 已建立('官網改版', '30000', { paymentNote: '  請於簽約後 7 日內匯款 ' })
      expect((await 報價單('261218'))?.paymentNote).toBe('請於簽約後 7 日內匯款')
    })
  })

  describe('Rule: 分期 2～6 期、名稱必填、百分比為 1～99 的整數、合計 100%', () => {
    it.each([
      ['只有一期', '頭款:100'],
      ['合計不是 100', '頭款:50,尾款:40'],
      ['名稱空白', ':50,尾款:50'],
      ['百分比不是整數', '頭款:50.5,尾款:49.5'],
      ['百分比為 0', '頭款:0,尾款:100'],
      ['百分比寫成小數', '頭款:50.0,尾款:50'],
      ['百分比寫成指數', '頭款:1e1,尾款:90'],
      ['百分比寫成十六進位', '頭款:0x32,尾款:50'],
      ['名稱超過 20 字', '一二三四五六七八九十一二三四五六七八九十一:50,尾款:50'],
      ['超過 6 期', '一:10,二:10,三:10,四:10,五:10,六:10,七:40'],
    ])('分期不合法時操作失敗：%s', async (_case, schedule) => {
      const r = await 建立('官網改版', '30000', { paymentSchedule: 期別(schedule) })
      操作失敗(r, 'INVALID_ARGUMENT')
      expect(await db.select({ id: quotes.id }).from(quotes)).toHaveLength(0)
    })
  })

  describe('Rule: 編輯草稿可以改成分期或改回一次付清', () => {
    it('草稿從一次付清改為分期', async () => {
      await 已建立('官網改版', '30000')
      const r = await 編輯('261218', { paymentSchedule: 頭尾各半 })
      expect(r.ok).toBe(true)
      expect(r.changed).toBe(true)
      expect(await 付款方式('261218')).toEqual(頭尾各半)

      const q = await 報價單('261218')
      const [log] = await db
        .select()
        .from(activityLogs)
        .where(and(eq(activityLogs.action, 'quote.updated'), eq(activityLogs.entityId, q!.id)))
      expect((log.detail as { fields: string[] }).fields).toContain('paymentSchedule')
    })

    it('分期改回一次付清', async () => {
      await 已建立('官網改版', '30000', { paymentSchedule: 頭尾各半 })
      const r = await 編輯('261218', { paymentSchedule: null })
      expect(r.ok).toBe(true)
      expect(await 付款方式('261218')).toBeNull()
    })

    it('送出相同的付款方式不算變更', async () => {
      await 已建立('官網改版', '30000', { paymentSchedule: 頭尾各半 })
      // 表單送來的百分比是字串、名稱可能帶空白，整理後和現值相同
      const r = await 編輯('261218', {
        paymentSchedule: [
          { label: ' 頭款', percent: '50' },
          { label: '尾款 ', percent: '50' },
        ],
      })
      expect(r.ok).toBe(true)
      expect(r.changed).toBe(false)
    })

    it('沒傳付款方式時維持原值', async () => {
      await 已建立('官網改版', '30000', { paymentSchedule: 頭尾各半 })
      const r = await 編輯('261218', { title: '官網改版（第二版）' })
      expect(r.ok).toBe(true)
      expect(await 付款方式('261218')).toEqual(頭尾各半)
    })

    it('編輯時分期不合法則操作失敗且不變更', async () => {
      await 已建立('官網改版', '30000')
      const r = await 編輯('261218', {
        paymentSchedule: [
          { label: '頭款', percent: 60 },
          { label: '尾款', percent: 60 },
        ],
      })
      操作失敗(r, 'INVALID_ARGUMENT')
      expect(await 付款方式('261218')).toBeNull()
    })
  })

  it('等你確認的報價單只改付款方式也會退回草稿', async () => {
    const created = await 已建立('官網改版', '30000')
    await db.update(quotes).set({ status: 'pending_approval', linePushedAt: new Date() }).where(eq(quotes.id, created.quoteId!))
    await createApproval(created.quoteId!)

    const r = await 編輯('261218', { paymentSchedule: 頭尾各半 })
    expect(r.ok).toBe(true)
    expect(r.revertedToDraft).toBe(true)
    expect(await 報價單('261218')).toMatchObject({ status: 'draft', linePushedAt: null, paymentSchedule: 頭尾各半 })
    const rows = await db.select().from(approvals).where(eq(approvals.quoteId, created.quoteId!))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((a) => a.usedAt !== null)).toBe(true)
  })

  describe('Rule: 已寄出的報價單不能改付款方式', () => {
    it('已寄出的報價單不能改付款方式', async () => {
      await 有報價單({ quote_no: 'Q-001', client: '艾連盟', status: 'sent', valid_until: '2027-01-01', total: '30000' })
      const r = await 編輯('Q-001', { paymentSchedule: 頭尾各半 })
      操作失敗(r, 'INVALID_QUOTE_STATUS')
      expect(await 付款方式('Q-001')).toBeNull()
    })
  })

  describe('Rule: 後台表單送出的付款方式', () => {
    it('表單選分期時依序讀取每一期的名稱與百分比', () => {
      const form = 表單([
        ['paymentMode', 'installments'],
        ['installmentLabel', '頭款'],
        ['installmentPercent', '30'],
        ['installmentLabel', ''],
        ['installmentPercent', ''],
        ['installmentLabel', '期中款'],
        ['installmentPercent', '30'],
        ['installmentLabel', '尾款'],
        ['installmentPercent', '40'],
      ])
      const expected = [
        { label: '頭款', percent: '30' },
        { label: '期中款', percent: '30' },
        { label: '尾款', percent: '40' },
      ]
      expect(parsePaymentScheduleForm(form)).toEqual(expected)
      // 建立與編輯表單都帶出同一份
      expect(parseManualQuoteForm(form).paymentSchedule).toEqual(expected)
      expect(parseQuoteEditForm(form).paymentSchedule).toEqual(expected)
    })

    it('表單選一次付清時忽略分期欄位', () => {
      const form = 表單([
        ['paymentMode', 'single'],
        ['installmentLabel', '頭款'],
        ['installmentPercent', '50'],
      ])
      expect(parsePaymentScheduleForm(form)).toBeNull()
    })

    it('表單沒有付款方式欄位時維持原值', () => {
      const form = 表單([['title', '官網改版']])
      expect(parsePaymentScheduleForm(form)).toBeUndefined()
      expect(parseQuoteEditForm(form).paymentSchedule).toBeUndefined()
    })
  })

  describe('Rule: PDF 分期金額取整數元，尾差依最大餘數法分配，加總等於總額且每期不為負', () => {
    const 印出 = (total: string, schedule: string, currency = 'TWD') =>
      paymentLines(
        total,
        (期別(schedule) ?? []).map((i) => ({ label: i.label, percent: Number(i.percent) })),
        currency,
      )

    it('三期無法整除時最後一期吃尾差', () => {
      expect(印出('10000', '頭款:33,期中款:33,尾款:34')).toEqual([
        '頭款 33%　3,300',
        '期中款 33%　3,300',
        '尾款 34%　3,400',
      ])
    })

    it('四捨五入後最後一期補足差額', () => {
      expect(印出('10001', '頭款:50,尾款:50')).toEqual(['頭款 50%　5,001', '尾款 50%　5,000'])
    })

    it('總額極小時每期都不為負', () => {
      expect(印出('3', '一:17,二:17,三:17,四:17,五:17,六:15')).toEqual([
        '一 17%　1',
        '二 17%　1',
        '三 17%　1',
        '四 17%　0',
        '五 17%　0',
        '六 15%　0',
      ])
      const amounts = installmentAmounts('3', 期別('一:17,二:17,三:17,四:17,五:17,六:15')!.map((i) => ({ label: i.label, percent: Number(i.percent) })))
      expect(amounts.every((a) => Number(a) >= 0)).toBe(true)
      expect(amounts.reduce((sum, a) => sum + Number(a), 0)).toBe(3)
    })

    it('非台幣仍印幣別與兩位小數', () => {
      expect(印出('1234.56', '頭款:50,尾款:50', 'USD')).toEqual(['頭款 50%　USD 617.00', '尾款 50%　USD 617.56'])
    })
  })

  describe('Rule: 不做分期收款追蹤：登記收款仍是整張一次', () => {
    it('分期報價單登記第一期收款即視為整張已收', async () => {
      const q = await 有報價單({
        quote_no: 'Q-002',
        client: '艾連盟',
        status: 'accepted',
        accepted_at: '2026-12-04T10:00:00+08:00',
        valid_until: '2027-01-01',
        total: '30000',
      })
      await db.update(quotes).set({ paymentSchedule: 頭尾各半 }).where(eq(quotes.id, q.id))
      expect(await 在提醒名單('Q-002')).toBe(true)

      const r = await registerPayment(q.id, { paidOn: '2026-12-18', paidAmount: '15000' }, OWNER)
      expect(r.ok).toBe(true)

      const after = await 報價單('Q-002')
      expect(after?.paidOn).toBe('2026-12-18')
      expect(after?.paidAmount).toBe('15000.00')
      expect(await 在提醒名單('Q-002')).toBe(false)
    })
  })
})
