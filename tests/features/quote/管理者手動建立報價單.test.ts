import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { activityLogs, plans, quotes } from '@/db/schema'
import { quotePdfFilename } from '@/lib/pdf/render'
import { buildApprovalMessage } from '@/lib/quote-message'
import { updateSettings } from '@/lib/settings'
import { recordInvoice } from '@/server/invoices'
import { createProjectQuote } from '@/server/projects/quote'
import { createManualQuote, type ManualQuoteInput, type ManualQuoteItemInput } from '@/server/quotes/manual'
import { parseManualQuoteForm } from '@/server/quotes/manual-form'
import { registerPayment } from '@/server/quotes/payment'
import { sendQuoteToClient } from '@/server/send-quote'

import { fakeNet } from '../../fakes/network'
import { 排程執行 } from '../../support/cron'
import { 今天是 } from '../../support/clock'
import {
  報價單,
  有報價單,
  有報價收件人,
  有客戶,
  有專案,
  有網站,
  專案id,
  客戶id,
  網站id,
  系統設定為,
} from '../../support/given'

const OWNER = 'owner@example.com'
const 顧問諮詢: ManualQuoteItemInput = { description: '顧問諮詢', quantity: '2', unit: '小時', unitPrice: '3000' }

/** 管理者為客戶 "<client>" 手動建立報價單 "<title>"（預設一項顧問諮詢 2 小時 × 3000） */
async function 手動建立(client: string, opts: Partial<ManualQuoteInput> = {}) {
  return createManualQuote(
    { clientId: await 客戶id(client), title: '顧問諮詢', items: [顧問諮詢], ...opts },
    OWNER,
  )
}

async function 稽核紀錄(action: string) {
  return db.query.activityLogs.findMany({ where: eq(activityLogs.action, action) })
}

async function 報價單含明細(quoteNo: string) {
  return db.query.quotes.findFirst({
    where: eq(quotes.quoteNo, quoteNo),
    with: { items: { orderBy: (t, { asc }) => [asc(t.sortOrder)] } },
  })
}

describe('管理者手動建立報價單', () => {
  beforeEach(async () => {
    今天是('2026-12-17')
    await 系統設定為({ autoSend: false, lineAdmin: true })
    await updateSettings({
      quoteValidDays: 14,
      defaultTaxMode: 'exclusive',
      defaultTaxRate: '0.0500',
      quoteTerms: '匯款後開立發票',
    })
    await 有客戶('小森咖啡')
    await 有客戶('青禾設計')
    await 有網站('小森咖啡官網', '小森咖啡')
    await 有網站('青禾官網', '青禾設計')
    await 有專案({ name: '會員集點外掛', client: '小森咖啡', site: '小森咖啡官網', category: 'custom_plugin', status: 'in_progress' })
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site', status: 'not_started' })
  })

  /* ---------------- 前置（參數） ---------------- */

  it('沒有任何報價項目時操作失敗', async () => {
    const r = await 手動建立('小森咖啡', { items: [] })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
  })

  it.each([
    { description: '', quantity: '1', unitPrice: '3000' },
    { description: '顧問諮詢', quantity: '0', unitPrice: '3000' },
    { description: '顧問諮詢', quantity: '-1', unitPrice: '3000' },
    { description: '顧問諮詢', quantity: 'abc', unitPrice: '3000' },
    { description: '顧問諮詢', quantity: '1', unitPrice: '-1' },
    { description: '顧問諮詢', quantity: '1', unitPrice: 'abc' },
  ])('報價項目不合法時操作失敗：%o', async (row) => {
    const r = await 手動建立('小森咖啡', { items: [{ ...row, unit: '式' }] })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(await db.select().from(quotes)).toHaveLength(0)
  })

  it('只掛客戶且沒有標題時操作失敗', async () => {
    const r = await 手動建立('小森咖啡', { title: '' })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(r.error).toContain('標題')
  })

  it('開立日格式錯誤時操作失敗', async () => {
    for (const issueDate of ['2026-13-40', '2026-02-30', '20261217']) {
      const r = await 手動建立('小森咖啡', { issueDate })
      expect(r.violationType).toBe('INVALID_ARGUMENT')
    }
  })

  it('有效期限早於開立日時操作失敗', async () => {
    const r = await 手動建立('小森咖啡', { issueDate: '2026-12-17', validUntil: '2026-12-10' })
    expect(r.violationType).toBe('INVALID_DATE_RANGE')
  })

  /* ---------------- 前置（狀態） ---------------- */

  it('客戶不存在時操作失敗', async () => {
    for (const clientId of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid', '']) {
      const r = await createManualQuote({ clientId, title: '顧問諮詢', items: [顧問諮詢] }, OWNER)
      expect(r.violationType).toBe('NOT_FOUND')
    }
  })

  it('網站屬於別的客戶時操作失敗', async () => {
    const r = await 手動建立('小森咖啡', { siteId: await 網站id('青禾官網') })
    expect(r.violationType).toBe('SITE_CLIENT_MISMATCH')
  })

  it('專案屬於別的客戶時操作失敗', async () => {
    const r = await 手動建立('小森咖啡', { projectId: await 專案id('青禾新官網') })
    expect(r.violationType).toBe('SITE_CLIENT_MISMATCH')
  })

  it('自填單號已被使用時操作失敗', async () => {
    await 有報價單({ quote_no: '261217', client: '小森咖啡', site: '小森咖啡官網', status: 'draft', valid_until: '2026-12-31', total: '100' })
    const r = await 手動建立('小森咖啡', { quoteNo: '261217' })
    expect(r.violationType).toBe('QUOTE_NO_TAKEN')
  })

  it('網站與專案綁定的網站不同時操作失敗', async () => {
    await 有網站('小森咖啡分店', '小森咖啡')
    const r = await 手動建立('小森咖啡', {
      projectId: await 專案id('會員集點外掛'),
      siteId: await 網站id('小森咖啡分店'),
    })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
  })

  it('稅別或幣別不正確時操作失敗', async () => {
    expect((await 手動建立('小森咖啡', { taxMode: 'vat' })).violationType).toBe('INVALID_ARGUMENT')
    expect((await 手動建立('小森咖啡', { currency: 'NTD$' })).violationType).toBe('INVALID_ARGUMENT')
  })

  /* ---------------- 後置（狀態） ---------------- */

  it('只掛客戶建立報價單', async () => {
    const r = await 手動建立('小森咖啡', {
      items: [{ ...顧問諮詢, specNote: '線上會議' }],
    })
    expect(r.ok).toBe(true)
    const q = await 報價單含明細('261217')
    expect(q).toMatchObject({
      id: r.quoteId,
      source: 'generated',
      status: 'draft',
      clientId: await 客戶id('小森咖啡'),
      siteId: null,
      projectId: null,
      anchorDate: null,
      projectName: '顧問諮詢',
      issueDate: '2026-12-17',
      validUntil: '2026-12-31',
      currency: 'TWD',
      taxMode: 'exclusive',
      subtotal: '6000.00',
      taxAmount: '300.00',
      total: '6300.00',
      terms: '匯款後開立發票',
    })
    expect(
      q!.items.map((i) => ({
        description: i.description,
        specNote: i.specNote,
        quantity: Number(i.quantity),
        unit: i.unit,
        unitPrice: Number(i.unitPrice),
        amount: Number(i.amount),
        serviceId: i.serviceId,
      })),
    ).toEqual([
      { description: '顧問諮詢', specNote: '線上會議', quantity: 2, unit: '小時', unitPrice: 3000, amount: 6000, serviceId: null },
    ])
  })

  it('掛網站建立報價單', async () => {
    const r = await 手動建立('小森咖啡', { title: '', siteId: await 網站id('小森咖啡官網') })
    expect(r.ok).toBe(true)
    expect(await 報價單('261217')).toMatchObject({
      clientId: await 客戶id('小森咖啡'),
      siteId: await 網站id('小森咖啡官網'),
      projectId: null,
      projectName: '小森咖啡官網',
    })
  })

  it('掛專案建立報價單時網站跟著專案', async () => {
    const r = await 手動建立('小森咖啡', { title: '', projectId: await 專案id('會員集點外掛') })
    expect(r.ok).toBe(true)
    expect(await 報價單('261217')).toMatchObject({
      clientId: await 客戶id('小森咖啡'),
      siteId: await 網站id('小森咖啡官網'),
      projectId: await 專案id('會員集點外掛'),
      projectName: '會員集點外掛',
    })
  })

  it('自填單號與自訂日期', async () => {
    const r = await 手動建立('小森咖啡', { quoteNo: 'A-2026-99', issueDate: '2026-12-20', validUntil: '2027-01-31' })
    expect(r.ok).toBe(true)
    expect(await 報價單('A-2026-99')).toMatchObject({ issueDate: '2026-12-20', validUntil: '2027-01-31' })
  })

  it('同日第二張單號加後綴', async () => {
    await 有報價單({ quote_no: '261217', client: '小森咖啡', site: '小森咖啡官網', status: 'draft', valid_until: '2026-12-31', total: '100' })
    const r = await 手動建立('小森咖啡')
    expect(r.ok).toBe(true)
    expect(await 報價單('261217-2')).toMatchObject({ id: r.quoteId })
  })

  it('自訂開立日時用該日編號', async () => {
    const r = await 手動建立('小森咖啡', { issueDate: '2026-12-01' })
    expect(r.ok).toBe(true)
    expect(await 報價單('261201')).toMatchObject({ id: r.quoteId, issueDate: '2026-12-01', validUntil: '2026-12-15' })
  })

  it('同時建立兩張單號不重複', async () => {
    const [a, b] = await Promise.all([手動建立('小森咖啡'), 手動建立('小森咖啡')])
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    const nos = (await db.select({ quoteNo: quotes.quoteNo }).from(quotes)).map((q) => q.quoteNo).sort()
    expect(nos).toEqual(['261217', '261217-2'])
  })

  it.each([
    { taxMode: 'exclusive', subtotal: '6500.00', tax: '325.00', total: '6825.00' },
    { taxMode: 'inclusive', subtotal: '6190.48', tax: '309.52', total: '6500.00' },
    { taxMode: 'none', subtotal: '6500.00', tax: '0.00', total: '6500.00' },
  ])('不同稅別的金額計算：$taxMode', async ({ taxMode, subtotal, tax, total }) => {
    const r = await 手動建立('小森咖啡', {
      taxMode,
      items: [顧問諮詢, { description: '交通費', quantity: '1', unit: '式', unitPrice: '500' }],
    })
    expect(r.ok).toBe(true)
    expect(await 報價單('261217')).toMatchObject({ taxMode, subtotal, taxAmount: tax, total })
  })

  it('合計 0 元允許建立', async () => {
    const r = await 手動建立('小森咖啡', {
      title: '贈送健檢',
      items: [{ description: '網站健檢', quantity: '1', unit: '次', unitPrice: '0' }],
    })
    expect(r.ok).toBe(true)
    expect(await 報價單('261217')).toMatchObject({ total: '0.00' })
  })

  it('從方案範本帶入說明與單價', async () => {
    const [plan] = await db
      .insert(plans)
      .values({ name: '基本方案', type: 'hosting', specNote: '空間 10GB', priceAmount: '6000' })
      .returning()
    const r = await 手動建立('小森咖啡', {
      title: '主機加購',
      items: [
        { description: '', quantity: '1', unit: '年', unitPrice: '', planId: plan.id },
        { description: '主機 進階', quantity: '1', unit: '年', unitPrice: '5400', planId: plan.id },
        { description: '自填規格', specNote: '我自己寫的', quantity: '1', unit: '年', unitPrice: '100', planId: plan.id },
      ],
    })
    expect(r.ok).toBe(true)
    const q = await 報價單含明細('261217')
    expect(
      q!.items.map((i) => ({ description: i.description, specNote: i.specNote, unitPrice: Number(i.unitPrice) })),
    ).toEqual([
      { description: '基本方案', specNote: '空間 10GB', unitPrice: 6000 },
      { description: '主機 進階', specNote: '空間 10GB', unitPrice: 5400 },
      { description: '自填規格', specNote: '我自己寫的', unitPrice: 100 },
    ])
  })

  it('建立後不推 LINE 也不寄信', async () => {
    const r = await 手動建立('小森咖啡')
    expect(r.ok).toBe(true)
    expect(fakeNet.calls('line')).toHaveLength(0)
    expect(fakeNet.mails()).toHaveLength(0)
  })

  it('建立時留下稽核紀錄', async () => {
    const r = await 手動建立('小森咖啡')
    const logs = await 稽核紀錄('quote.created_manually')
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ actor: OWNER, entityType: 'quote', entityId: r.quoteId })
    expect(logs[0].detail).toMatchObject({ quoteNo: '261217', siteId: null, projectId: null })
  })

  /* ---------------- 後置：沿用既有流程 ---------------- */

  it('手動報價可以寄出', async () => {
    await 有報價收件人('小森咖啡', 'boss@morimori.tw')
    const created = await 手動建立('小森咖啡')
    const r = await sendQuoteToClient(created.quoteId!, OWNER)
    expect(r.ok).toBe(true)
    expect((await 報價單('261217'))?.status).toBe('sent')
  })

  it('手動報價可以登記收款與發票', async () => {
    await 有報價收件人('小森咖啡', 'boss@morimori.tw')
    const created = await 手動建立('小森咖啡')
    expect((await sendQuoteToClient(created.quoteId!, OWNER)).ok).toBe(true)

    expect((await registerPayment(created.quoteId!, { paidOn: '2026-12-17', paidAmount: '6300' }, OWNER)).ok).toBe(true)
    expect((await recordInvoice(created.quoteId!, { invoicedOn: '2026-12-17', invoiceNo: '' }, OWNER)).ok).toBe(true)
    expect(await 報價單('261217')).toMatchObject({ paidOn: '2026-12-17', invoicedOn: '2026-12-17' })
  })

  it('手動報價客戶同意 14 天後未收款時提醒', async () => {
    const created = await 手動建立('小森咖啡')
    await db
      .update(quotes)
      .set({ status: 'accepted', sentAt: new Date('2026-12-17T10:00:00+08:00'), acceptedAt: new Date('2026-12-17T10:00:00+08:00') })
      .where(eq(quotes.id, created.quoteId!))
    今天是('2026-12-31')
    await 排程執行('payment-followup')
    const texts = fakeNet.lineTexts()
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('收款追蹤')
    expect(texts[0]).toContain('261217')
    expect(texts[0]).not.toContain('null')
    expect(texts[0]).toContain('（顧問諮詢）')
  })

  it('合計 0 元的報價單客戶同意後不提醒收款', async () => {
    const created = await 手動建立('小森咖啡', {
      title: '贈送健檢',
      items: [{ description: '網站健檢', quantity: '1', unit: '次', unitPrice: '0' }],
    })
    await db
      .update(quotes)
      .set({ status: 'accepted', sentAt: new Date('2026-12-17T10:00:00+08:00'), acceptedAt: new Date('2026-12-17T10:00:00+08:00') })
      .where(eq(quotes.id, created.quoteId!))
    for (const day of ['2026-12-31', '2027-01-03', '2027-01-06']) {
      今天是(day)
      await 排程執行('payment-followup')
    }
    expect(fakeNet.calls('line')).toHaveLength(0)
    expect(fakeNet.mails()).toHaveLength(0)
  })

  /* ---------------- 後置（回應） ---------------- */

  it('只掛客戶的報價單以標題為對象名稱', async () => {
    await 有報價收件人('小森咖啡', 'boss@morimori.tw')
    const created = await 手動建立('小森咖啡')
    expect((await sendQuoteToClient(created.quoteId!, OWNER)).ok).toBe(true)

    const [mail] = fakeNet.mails()
    expect(mail.to).toEqual(['boss@morimori.tw'])
    expect(mail.subject).toBe('小森咖啡 顧問諮詢 報價單（261217）')

    const q = await db.query.quotes.findFirst({
      where: eq(quotes.id, created.quoteId!),
      with: { client: true, site: true, project: true },
    })
    expect(quotePdfFilename(q!)).toBe('報價單v261217_小森咖啡.pdf')

    const message = JSON.stringify(await buildApprovalMessage(created.quoteId!, 'token', ['boss@morimori.tw']))
    expect(message).toContain('"text":"項目"')
    expect(message).toContain('顧問諮詢')
    expect(message).not.toContain('續約')
  })

  it('掛網站的手動報價不寫「續約」', async () => {
    const created = await 手動建立('小森咖啡', { title: '外掛加購', siteId: await 網站id('小森咖啡官網') })
    const q = await db.query.quotes.findFirst({
      where: eq(quotes.id, created.quoteId!),
      with: { client: true, site: true, project: true },
    })
    expect(quotePdfFilename(q!)).toBe('外掛加購報價單v261217.pdf')
    const message = JSON.stringify(await buildApprovalMessage(created.quoteId!, 'token', ['boss@morimori.tw']))
    expect(message).not.toContain('續約')
  })

  /* ---------------- 重構回歸 ---------------- */

  it('從專案產生的報價草稿沿用專案設定', async () => {
    const r = await createProjectQuote(
      await 專案id('青禾新官網'),
      [{ description: '官網設計製作', quantity: '1', unit: '式', unitPrice: '50000' }],
      OWNER,
    )
    expect(r.ok).toBe(true)
    expect(await 稽核紀錄('quote.created_from_project')).toHaveLength(1)
    expect(await 稽核紀錄('quote.created_manually')).toHaveLength(0)
    expect(await 報價單('261217')).toMatchObject({
      clientId: await 客戶id('青禾設計'),
      siteId: null,
      projectId: await 專案id('青禾新官網'),
      projectName: '青禾新官網',
      terms: '匯款後開立發票',
    })
  })

  it('專案不存在時從專案產生報價草稿失敗', async () => {
    const r = await createProjectQuote('not-a-uuid', [{ description: 'x', quantity: '1', unitPrice: '1' }], OWNER)
    expect(r.violationType).toBe('NOT_FOUND')
  })
})

describe('新增報價單表單解析', () => {
  it('多列明細依序對齊，空列略過', () => {
    const fd = new FormData()
    fd.set('clientId', 'c1')
    fd.set('title', '顧問諮詢')
    fd.set('terms', '')
    const rows = [
      { description: '顧問諮詢', specNote: '線上', quantity: '2', unit: '小時', unitPrice: '3000', planId: '' },
      { description: '', specNote: '', quantity: '1', unit: '式', unitPrice: '', planId: '' },
      { description: '', specNote: '', quantity: '1', unit: '年', unitPrice: '', planId: 'p1' },
    ]
    for (const r of rows) for (const [k, v] of Object.entries(r)) fd.append(k, v)

    const input = parseManualQuoteForm(fd)
    expect(input).toMatchObject({ clientId: 'c1', title: '顧問諮詢', terms: '' })
    expect(input.items).toEqual([rows[0], rows[2]])
  })

  it('表單沒有條款欄位時用設定預設值', () => {
    const fd = new FormData()
    fd.set('clientId', 'c1')
    expect(parseManualQuoteForm(fd).terms).toBeUndefined()
  })
})
