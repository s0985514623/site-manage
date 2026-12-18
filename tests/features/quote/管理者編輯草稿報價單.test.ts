import { randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { activityLogs, quoteItems, quotes, services, type NewService } from '@/db/schema'
import { createApproval } from '@/lib/approvals'
import { quotePdfFilename } from '@/lib/pdf/render'
import { updateSettings } from '@/lib/settings'
import { markQuoteRenewed } from '@/server/actions/quotes'
import {
  quoteVersion,
  updateQuote,
  type QuoteEditInput,
  type QuoteEditItemInput,
} from '@/server/quotes/edit'
import { createManualQuote, type ManualQuoteInput, type ManualQuoteItemInput } from '@/server/quotes/manual'
import { parseQuoteEditForm } from '@/server/quotes/manual-form'
import { createRenewalQuote } from '@/server/quotes/renewal'

import { fakeNet } from '../../fakes/network'
import { 今天是 } from '../../support/clock'
import {
  報價單,
  有報價單,
  有報價收件人,
  有客戶,
  有專案,
  有服務項目,
  有網站,
  客戶id,
  專案id,
  系統設定為,
  網站id,
} from '../../support/given'
import { LINE事件, postback } from '../../support/line'

const OWNER = 'owner@example.com'
const 顧問諮詢: ManualQuoteItemInput = { description: '顧問諮詢', quantity: '2', unit: '小時', unitPrice: '3000' }

/** 管理者為客戶 "<client>" 手動建立了報價單 "<title>"（預設一項顧問諮詢 2 小時 × 3000） */
async function 手動建立(client: string, title: string, opts: Partial<ManualQuoteInput> = {}) {
  const r = await createManualQuote(
    { clientId: await 客戶id(client), title, items: [顧問諮詢], ...opts },
    OWNER,
  )
  expect(r.ok).toBe(true)
  return r
}

async function 報價單id(quoteNo: string): Promise<string> {
  const q = await 報價單(quoteNo)
  if (!q) throw new Error(`測試資料錯誤：找不到報價單 ${quoteNo}`)
  return q.id
}

/** 管理者編輯報價單 "<quoteNo>" */
async function 編輯(quoteNo: string, input: QuoteEditInput) {
  return updateQuote(await 報價單id(quoteNo), input, OWNER)
}

async function 明細(quoteNo: string) {
  return db
    .select()
    .from(quoteItems)
    .where(eq(quoteItems.quoteId, await 報價單id(quoteNo)))
    .orderBy(quoteItems.sortOrder)
}

/** 目前的明細原樣轉成編輯輸入（帶 itemId） */
async function 原明細(quoteNo: string): Promise<QuoteEditItemInput[]> {
  return (await 明細(quoteNo)).map((i) => ({
    itemId: i.id,
    description: i.description,
    specNote: i.specNote ?? '',
    quantity: i.quantity,
    unit: i.unit,
    unitPrice: i.unitPrice,
  }))
}

/** 原明細中某一列（說明包含 keyword）改掉部分欄位 */
async function 改一列(quoteNo: string, keyword: string, patch: Partial<QuoteEditItemInput>) {
  const items = await 原明細(quoteNo)
  const target = items.find((i) => i.description.includes(keyword))
  if (!target) throw new Error(`測試資料錯誤：找不到明細 ${keyword}`)
  Object.assign(target, patch)
  return items
}

async function 移除一列(quoteNo: string, keyword: string) {
  return (await 原明細(quoteNo)).filter((i) => !i.description.includes(keyword))
}

async function 服務項目(identifier: string) {
  return db.query.services.findFirst({ where: eq(services.identifier, identifier) })
}

type RenewalService = Pick<NewService, 'type' | 'identifier' | 'expiresAt'> & { priceAmount: string }

/** 網站 "<site>" 有一張續約草稿（手動開立，單號 = 今天的 YYMMDD） */
async function 續約草稿(site: string, list: RenewalService[]) {
  for (const s of list) {
    await 有服務項目(site, { ...s, isOurs: true, billingCycle: 'yearly', currency: 'TWD' })
  }
  const r = await createRenewalQuote(await 網站id(site), OWNER)
  expect(r.ok).toBe(true)
  return r
}

const 網域: RenewalService = { type: 'domain', identifier: 'morimori.com.tw', expiresAt: '2027-01-10', priceAmount: '1200' }
const 主機: RenewalService = { type: 'hosting', identifier: '小森主機', expiresAt: '2027-02-01', priceAmount: '6000' }

/** 報價單 "<quoteNo>" 已推播 LINE 等待確認：狀態、服務狀態與一組未使用的 token */
async function 已推播LINE等待確認(quoteNo: string): Promise<string> {
  const id = await 報價單id(quoteNo)
  await db.update(quotes).set({ status: 'pending_approval', linePushedAt: new Date() }).where(eq(quotes.id, id))
  await db.update(services).set({ renewalState: 'pending_approval' }).where(eq(services.currentQuoteId, id))
  return createApproval(id)
}

async function 稽核紀錄(action: string) {
  return db.query.activityLogs.findMany({ where: eq(activityLogs.action, action) })
}

describe('管理者編輯草稿報價單', () => {
  beforeEach(async () => {
    今天是('2026-12-18')
    await 系統設定為({ autoSend: false, lineAdmin: true })
    await updateSettings({
      quoteValidDays: 14,
      defaultTaxMode: 'exclusive',
      defaultTaxRate: '0.0500',
      quoteTerms: '匯款後開立發票',
      quoteTriggerDays: 45,
      quoteWindowDays: 60,
    })
    await 有客戶('小森咖啡')
    await 有客戶('青禾設計')
    await 有網站('小森咖啡官網', '小森咖啡')
    await 有網站('青禾官網', '青禾設計')
    await 有專案({ name: '會員集點外掛', client: '小森咖啡', site: '小森咖啡官網', category: 'custom_plugin', status: 'in_progress' })
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site', status: 'not_started' })
  })

  /* ---------------- 前置（狀態）：只有草稿與等你確認 ---------------- */

  it('草稿報價單可以編輯', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { title: '顧問諮詢（12 月）' })
    expect(r.ok).toBe(true)
    expect(r.changed).toBe(true)
    const q = await 報價單('261218')
    expect(q?.status).toBe('draft')
    expect(q?.projectName).toBe('顧問諮詢（12 月）')
    expect(r.updatedAt).toBe(quoteVersion(q!.updatedAt))
  })

  it.each(['sent', 'accepted', 'rejected', 'cancelled', 'expired'] as const)(
    '已寄出或已結束的報價單不能編輯',
    async (status) => {
      await 有報價單({ quote_no: 'Q-001', client: '小森咖啡', status, valid_until: '2027-01-01', total: '1000' })
      const r = await 編輯('Q-001', { title: '改標題' })
      expect(r.violationType).toBe('INVALID_QUOTE_STATUS')
      expect((await 報價單('Q-001'))?.projectName).toBeNull()
    },
  )

  it('上傳的報價單不能編輯', async () => {
    await db.insert(quotes).values({
      quoteNo: 'U-001',
      source: 'uploaded',
      clientId: await 客戶id('小森咖啡'),
      siteId: await 網站id('小森咖啡官網'),
      projectName: '外部報價',
      status: 'draft',
      issueDate: '2026-12-18',
      validUntil: '2027-01-01',
      taxMode: 'none',
      subtotal: '5000',
      total: '5000',
    })
    const r = await 編輯('U-001', { title: '改標題' })
    expect(r.violationType).toBe('INVALID_QUOTE_STATUS')
    expect((await 報價單('U-001'))?.projectName).toBe('外部報價')
  })

  it('報價單不存在時操作失敗', async () => {
    for (const id of [randomUUID(), 'not-a-uuid', '']) {
      const r = await updateQuote(id, { title: '改標題' }, OWNER)
      expect(r.violationType).toBe('NOT_FOUND')
    }
  })

  /* ---------------- 前置（狀態）：樂觀鎖 ---------------- */

  it('版本不符時操作失敗且內容不變', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const version = quoteVersion((await 報價單('261218'))!.updatedAt)
    expect((await 編輯('261218', { expectedUpdatedAt: version, title: '分頁 A' })).ok).toBe(true)

    const r = await 編輯('261218', { expectedUpdatedAt: version, title: '分頁 B' })
    expect(r.violationType).toBe('QUOTE_MODIFIED')
    expect((await 報價單('261218'))?.projectName).toBe('分頁 A')
  })

  it('同時用同一個版本存檔只有一個成功', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const version = quoteVersion((await 報價單('261218'))!.updatedAt)
    const results = await Promise.all([
      編輯('261218', { expectedUpdatedAt: version, title: '分頁 A' }),
      編輯('261218', { expectedUpdatedAt: version, title: '分頁 B' }),
    ])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.find((r) => !r.ok)?.violationType).toBe('QUOTE_MODIFIED')
    expect(await 稽核紀錄('quote.updated')).toHaveLength(1)
  })

  /* ---------------- 前置（參數）：表頭 ---------------- */

  it('單號格式不正確時操作失敗', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { quoteNo: '有 空 白' })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
  })

  it('開立日不是正確日期時操作失敗', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    for (const issueDate of ['2026-02-30', '2026-13-40', '20261218']) {
      const r = await 編輯('261218', { issueDate })
      expect(r.violationType).toBe('INVALID_ARGUMENT')
    }
  })

  it('有效期限早於開立日時操作失敗', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    // 只改有效期限：和既有開立日 2026-12-18 比
    expect((await 編輯('261218', { validUntil: '2026-12-10' })).violationType).toBe('INVALID_DATE_RANGE')
    // 只改開立日：和既有有效期限 2027-01-01 比
    expect((await 編輯('261218', { issueDate: '2027-01-05' })).violationType).toBe('INVALID_DATE_RANGE')
    expect((await 報價單('261218'))?.validUntil).toBe('2027-01-01')
  })

  it('幣別不是三碼時操作失敗', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { currency: 'NTD$' })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
  })

  it('只掛客戶的報價單清空標題時操作失敗', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { title: '' })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(r.error).toContain('標題')
  })

  /* ---------------- 前置（狀態）：單號唯一 ---------------- */

  it('單號改成別張報價單的單號時操作失敗', async () => {
    await 有報價單({ quote_no: '261217', client: '小森咖啡', status: 'draft', valid_until: '2026-12-31', total: '100' })
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { quoteNo: '261217' })
    expect(r.violationType).toBe('QUOTE_NO_TAKEN')
  })

  it('送出原本的單號不算重複', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { quoteNo: '261218', title: '顧問諮詢 v2' })
    expect(r.ok).toBe(true)
    expect((await 稽核紀錄('quote.updated'))[0].detail).toMatchObject({ fields: ['title'] })
  })

  it('改開立日不會自動重編單號', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { issueDate: '2026-12-20', validUntil: '2027-01-03' })
    expect(r.ok).toBe(true)
    const q = await 報價單('261218')
    expect(q).toMatchObject({ issueDate: '2026-12-20', validUntil: '2027-01-03' })
  })

  /* ---------------- 前置（參數）：明細 ---------------- */

  it('明細清空時操作失敗', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { items: [] })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(await 明細('261218')).toHaveLength(1)
  })

  it.each([
    { description: '', quantity: '1', unitPrice: '3000' },
    { description: '顧問諮詢', quantity: '0', unitPrice: '3000' },
    { description: '顧問諮詢', quantity: 'abc', unitPrice: '3000' },
    { description: '顧問諮詢', quantity: '1', unitPrice: '-1' },
  ])('明細內容不合法時操作失敗', async (row) => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { items: [{ ...row, unit: '式' }] })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect((await 明細('261218'))[0].description).toBe('顧問諮詢')
  })

  it('明細 id 不屬於這張報價單時操作失敗', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    await 手動建立('青禾設計', '設計費')
    const other = await 原明細('261218-2')
    const r = await 編輯('261218', { items: other })
    expect(r.violationType).toBe('NOT_FOUND')

    // 格式不對的 id 也一樣
    const bad = await 編輯('261218', { items: [{ ...other[0], itemId: 'not-a-uuid' }] })
    expect(bad.violationType).toBe('NOT_FOUND')
  })

  it('同一個明細 id 出現兩次時操作失敗', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const [row] = await 原明細('261218')
    const r = await 編輯('261218', { items: [row, { ...row }] })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
  })

  /* ---------------- 後置（狀態）：換客戶 ---------------- */

  it('換客戶並改掛新客戶的網站', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { clientId: await 客戶id('青禾設計'), siteId: await 網站id('青禾官網') })
    expect(r.ok).toBe(true)
    const q = await 報價單('261218')
    expect(q?.clientId).toBe(await 客戶id('青禾設計'))
    expect(q?.siteId).toBe(await 網站id('青禾官網'))
  })

  it('換客戶但網站仍是舊客戶的時操作失敗', async () => {
    await 手動建立('小森咖啡', '外掛加購', { siteId: await 網站id('小森咖啡官網') })
    const r = await 編輯('261218', { clientId: await 客戶id('青禾設計') })
    expect(r.violationType).toBe('SITE_CLIENT_MISMATCH')
    expect((await 報價單('261218'))?.clientId).toBe(await 客戶id('小森咖啡'))
  })

  it('改掛專案時網站跟著專案', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { projectId: await 專案id('會員集點外掛') })
    expect(r.ok).toBe(true)
    const q = await 報價單('261218')
    expect(q?.siteId).toBe(await 網站id('小森咖啡官網'))
    expect(q?.projectId).toBe(await 專案id('會員集點外掛'))

    // 專案不屬於這個客戶 → SITE_CLIENT_MISMATCH
    const other = await 編輯('261218', { projectId: await 專案id('青禾新官網') })
    expect(other.violationType).toBe('SITE_CLIENT_MISMATCH')
  })

  /* ---------------- 後置（狀態）：明細整份取代 ---------------- */

  it('改單價、刪一列、新增一列並調整順序', async () => {
    await 手動建立('小森咖啡', '顧問諮詢', {
      items: [顧問諮詢, { description: '交通費', quantity: '1', unit: '式', unitPrice: '500' }],
    })
    const before = await 明細('261218')
    const keep = before.find((i) => i.description === '顧問諮詢')!

    const r = await 編輯('261218', {
      items: [
        { description: '網站健檢', quantity: '1', unit: '次', unitPrice: '2000' },
        { itemId: keep.id, description: '顧問諮詢', quantity: '2', unit: '小時', unitPrice: '3500' },
      ],
    })
    expect(r.ok).toBe(true)

    const after = await 明細('261218')
    expect(after.map((i) => [i.description, i.quantity, i.unit, i.unitPrice, i.amount])).toEqual([
      ['網站健檢', '1.00', '次', '2000.00', '2000.00'],
      ['顧問諮詢', '2.00', '小時', '3500.00', '7000.00'],
    ])
    expect(after.map((i) => i.sortOrder)).toEqual([0, 1])
    expect(after[1].id).toBe(keep.id)
    expect(after[0].id).not.toBe(before[1].id)
    expect(await 報價單('261218')).toMatchObject({ subtotal: '9000.00', taxAmount: '450.00', total: '9450.00' })
  })

  it.each([
    { taxMode: 'inclusive', subtotal: '6190.48', tax: '309.52', total: '6500.00' },
    { taxMode: 'none', subtotal: '6500.00', tax: '0.00', total: '6500.00' },
  ])('改稅別後重算金額', async ({ taxMode, subtotal, tax, total }) => {
    await 手動建立('小森咖啡', '顧問諮詢', {
      items: [顧問諮詢, { description: '交通費', quantity: '1', unit: '式', unitPrice: '500' }],
    })
    // 設定改掉也不影響：用這張單自己的稅率
    await updateSettings({ defaultTaxRate: '0.1000' })
    const r = await 編輯('261218', { taxMode })
    expect(r.ok).toBe(true)
    expect(await 報價單('261218')).toMatchObject({ taxMode, subtotal, taxAmount: tax, total })
  })

  it('改成合計 0 元允許', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { items: [{ description: '贈送健檢', quantity: '1', unit: '次', unitPrice: '0' }] })
    expect(r.ok).toBe(true)
    expect((await 報價單('261218'))?.total).toBe('0.00')
  })

  /* ---------------- 前置（參數）：續約報價單鎖定 ---------------- */

  it('續約報價單換客戶時操作失敗', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    for (const input of [
      { clientId: await 客戶id('青禾設計') },
      { siteId: await 網站id('青禾官網') },
      { projectId: await 專案id('會員集點外掛') },
    ]) {
      const r = await 編輯('261218', input)
      expect(r.violationType).toBe('INVALID_ARGUMENT')
    }
    // 送出相同的值不算改
    const same = await 編輯('261218', { clientId: await 客戶id('小森咖啡'), siteId: await 網站id('小森咖啡官網') })
    expect(same.ok).toBe(true)
  })

  it('續約報價單換幣別時操作失敗', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    const r = await 編輯('261218', { currency: 'USD' })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect((await 報價單('261218'))?.currency).toBe('TWD')
  })

  it.each(['0', '1.5', '11'])('續約期數不合法時操作失敗', async (quantity) => {
    await 續約草稿('小森咖啡官網', [網域])
    const r = await 編輯('261218', { items: await 改一列('261218', 'morimori', { quantity }) })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
  })

  it('續約明細改單位時操作失敗', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    const r = await 編輯('261218', { items: await 改一列('261218', 'morimori', { unit: '月' }) })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
  })

  /* ---------------- 後置（狀態）：續約期數 ---------------- */

  it('續約期數改為 3 年', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    const r = await 編輯('261218', { items: await 改一列('261218', 'morimori', { quantity: '3' }) })
    expect(r.ok).toBe(true)

    const [item] = await 明細('261218')
    expect(item).toMatchObject({
      description: 'morimori.com.tw 網域續約',
      periodStart: '2027-01-11',
      periodEnd: '2030-01-10',
      quantity: '3.00',
      unit: '年',
      unitPrice: '1200.00',
      amount: '3600.00',
    })
    expect(item.specNote).toContain('2030')
    expect(item.specNote).not.toContain('2028/01/10')
    expect(item.specNote?.match(/使用期間為/g)).toHaveLength(1)
  })

  it('改期數後標記已續約推進到新的迄日', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    expect((await 編輯('261218', { items: await 改一列('261218', 'morimori', { quantity: '2' }) })).ok).toBe(true)
    await db.update(quotes).set({ status: 'sent', sentAt: new Date() }).where(eq(quotes.quoteNo, '261218'))

    const form = new FormData()
    form.set('id', await 報價單id('261218'))
    expect((await markQuoteRenewed({}, form)).ok).toBe(true)
    expect((await 服務項目('morimori.com.tw'))?.expiresAt).toBe('2029-01-10')
  })

  /* ---------------- 後置（狀態）：移除續約明細 ---------------- */

  it('移除一個續約明細後該服務放回待處理', async () => {
    await 續約草稿('小森咖啡官網', [網域, 主機])
    const r = await 編輯('261218', { items: await 移除一列('261218', '小森主機') })
    expect(r.ok).toBe(true)
    expect(r.releasedServices).toEqual(['小森主機'])

    const host = await 服務項目('小森主機')
    expect(host).toMatchObject({ renewalState: 'upcoming', currentQuoteId: null })
    const domain = await 服務項目('morimori.com.tw')
    expect(domain).toMatchObject({ renewalState: 'drafted', currentQuoteId: await 報價單id('261218') })
    expect(await 明細('261218')).toHaveLength(1)
    expect((await 報價單('261218'))?.total).toBe('1260.00')
  })

  it('移除全部續約明細時操作失敗', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    const r = await 編輯('261218', { items: [{ description: 'SSL 憑證', quantity: '1', unit: '年', unitPrice: '800' }] })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(await 服務項目('morimori.com.tw')).toMatchObject({
      renewalState: 'drafted',
      currentQuoteId: await 報價單id('261218'),
    })
    expect(await 明細('261218')).toHaveLength(1)
  })

  it('移除錨點明細後錨點改為剩下最早到期的項目', async () => {
    await 續約草稿('小森咖啡官網', [網域, 主機])
    expect((await 報價單('261218'))?.paymentNote).toContain('2027/01/10')

    const r = await 編輯('261218', { items: await 移除一列('261218', 'morimori') })
    expect(r.ok).toBe(true)
    const q = await 報價單('261218')
    expect(q?.anchorDate).toBe('2027-02-01')
    expect(q?.anchorServiceId).toBe((await 服務項目('小森主機'))?.id)
    expect(q?.paymentNote).toContain('2027/02/01')
  })

  it('管理者改過的匯款期限在錨點變動時保留', async () => {
    await 續約草稿('小森咖啡官網', [網域, 主機])
    const r = await 編輯('261218', {
      paymentNote: '請於收到報價後一週內匯款',
      items: await 移除一列('261218', 'morimori'),
    })
    expect(r.ok).toBe(true)
    const q = await 報價單('261218')
    expect(q?.paymentNote).toBe('請於收到報價後一週內匯款')
    expect(q?.anchorDate).toBe('2027-02-01')
  })

  /* ---------------- 後置（狀態）：續約單加自由明細 ---------------- */

  it('續約報價單新增自由明細', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    const items = await 原明細('261218')
    // 試圖塞 serviceId 也沒用：服務項目只從既有列繼承
    const extra = { description: 'SSL 憑證', quantity: '1', unit: '年', unitPrice: '800', serviceId: (await 服務項目('morimori.com.tw'))!.id }
    const r = await 編輯('261218', { items: [...items, extra] })
    expect(r.ok).toBe(true)

    const domainId = (await 服務項目('morimori.com.tw'))!.id
    const after = await 明細('261218')
    expect(after.map((i) => [i.description, i.quantity, i.unitPrice, i.amount, i.serviceId])).toEqual([
      ['morimori.com.tw 網域續約', '1.00', '1200.00', '1200.00', domainId],
      ['SSL 憑證', '1.00', '800.00', '800.00', null],
    ])
    expect((await 報價單('261218'))?.total).toBe('2100.00')
  })

  /* ---------------- 後置（狀態）：等你確認 → 退回草稿 ---------------- */

  it('等你確認的報價單編輯後退回草稿', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    await 已推播LINE等待確認('261218')

    const r = await 編輯('261218', { items: await 改一列('261218', 'morimori', { unitPrice: '1500' }) })
    expect(r.ok).toBe(true)
    expect(r.revertedToDraft).toBe(true)
    expect(r.status).toBe('draft')

    const q = await 報價單('261218')
    expect(q?.status).toBe('draft')
    expect(q?.linePushedAt).toBeNull()
    expect((await 服務項目('morimori.com.tw'))?.renewalState).toBe('drafted')
    const open = await db.query.approvals.findMany({
      where: (t, { isNull }) => and(eq(t.quoteId, q!.id), isNull(t.usedAt)),
    })
    expect(open).toHaveLength(0)
  })

  it('編輯後按 LINE 上原本的確認按鈕不會寄信', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    await 有報價收件人('小森咖啡')
    await 系統設定為({ autoSend: true, lineAdmin: true })
    const token = await 已推播LINE等待確認('261218')
    expect((await 編輯('261218', { items: await 改一列('261218', 'morimori', { unitPrice: '1500' }) })).ok).toBe(true)

    await LINE事件([postback(`act=approve&t=${token}`)])
    expect(fakeNet.mails()).toHaveLength(0)
    expect((await 報價單('261218'))?.status).toBe('draft')
  })

  it('編輯後不推 LINE 也不寄信', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    fakeNet.reset()
    expect((await 編輯('261218', { title: '顧問諮詢 v2' })).ok).toBe(true)
    expect(fakeNet.calls('line')).toHaveLength(0)
    expect(fakeNet.mails()).toHaveLength(0)
  })

  /* ---------------- 後置（回應）：PDF ---------------- */

  it('編輯後 PDF 檔名與內容跟著更新', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const r = await 編輯('261218', { quoteNo: 'A-99', title: '年度顧問' })
    expect(r.ok).toBe(true)
    expect(r.quoteNo).toBe('A-99')
    expect(await 報價單('261218')).toBeUndefined()

    const q = await db.query.quotes.findFirst({
      where: eq(quotes.quoteNo, 'A-99'),
      with: { client: true, site: true, project: true },
    })
    expect(q?.projectName).toBe('年度顧問')
    expect(quotePdfFilename(q!)).toBe('報價單vA-99_小森咖啡.pdf')
  })

  /* ---------------- 後置（狀態）：稽核 ---------------- */

  it('編輯時留下稽核紀錄', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const [row] = await 原明細('261218')
    const r = await 編輯('261218', {
      title: '年度顧問',
      items: [
        { ...row, unitPrice: '3500' },
        { description: '交通費', quantity: '1', unit: '式', unitPrice: '500' },
      ],
    })
    expect(r.ok).toBe(true)

    const logs = await 稽核紀錄('quote.updated')
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ actor: OWNER, entityType: 'quote', entityId: await 報價單id('261218') })
    expect(logs[0].detail).toMatchObject({
      quoteNo: '261218',
      fields: ['title', 'items'],
      totalBefore: '6300.00',
      total: '7875.00',
      itemsAdded: 1,
      itemsRemoved: 0,
      itemsChanged: 1,
      released: [],
      revertedToDraft: false,
    })
  })

  it('移除續約明細時稽核紀錄列出被釋放的服務', async () => {
    await 續約草稿('小森咖啡官網', [網域, 主機])
    expect((await 編輯('261218', { items: await 移除一列('261218', '小森主機') })).ok).toBe(true)
    const [log] = await 稽核紀錄('quote.updated')
    expect(log.detail).toMatchObject({ released: ['小森主機'], itemsRemoved: 1, fields: ['items'] })
  })

  it('沒有任何變更時不寫稽核紀錄', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    const q = (await 報價單('261218'))!
    const r = await 編輯('261218', {
      expectedUpdatedAt: quoteVersion(q.updatedAt),
      title: q.projectName ?? '',
      clientId: q.clientId,
      siteId: q.siteId ?? '',
      projectId: q.projectId ?? '',
      quoteNo: q.quoteNo,
      issueDate: q.issueDate,
      validUntil: q.validUntil,
      currency: q.currency,
      taxMode: q.taxMode,
      deliveryMethod: q.deliveryMethod ?? '',
      paymentNote: q.paymentNote ?? '',
      note: q.note ?? '',
      terms: q.terms ?? '',
      items: await 原明細('261218'),
    })
    expect(r.ok).toBe(true)
    expect(r.changed).toBe(false)
    expect(await 稽核紀錄('quote.updated')).toHaveLength(0)
    expect((await 報價單('261218'))?.updatedAt.getTime()).toBe(q.updatedAt.getTime())
  })
  /* ---------------- Code Review 補強 ---------------- */

  it('已收款或已開發票的草稿不能編輯', async () => {
    for (const [紀錄, patch] of [
      ['收款', { paidOn: '2026-12-18', paidAmount: '6300.00' }],
      ['發票', { invoicedOn: '2026-12-18' }],
    ] as const) {
      await 手動建立('小森咖啡', `顧問諮詢-${紀錄}`)
      const quoteNo = 紀錄 === '收款' ? '261218' : '261218-2'
      await db.update(quotes).set(patch).where(eq(quotes.quoteNo, quoteNo))
      const r = await 編輯(quoteNo, { title: '改標題' })
      expect(r.violationType).toBe('INVALID_QUOTE_STATUS')
      expect((await 報價單(quoteNo))?.projectName).toBe(`顧問諮詢-${紀錄}`)
    }
  })

  it('有寄出時間殘留的草稿不能編輯', async () => {
    await 手動建立('小森咖啡', '顧問諮詢')
    await db.update(quotes).set({ sentAt: new Date() }).where(eq(quotes.quoteNo, '261218'))
    const r = await 編輯('261218', { title: '改標題' })
    expect(r.violationType).toBe('INVALID_QUOTE_STATUS')
  })

  it('續約報價單換網站時操作失敗', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    await 有網站('小森分店', '小森咖啡')
    const r = await 編輯('261218', { siteId: await 網站id('小森分店') })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect((await 報價單('261218'))?.siteId).toBe(await 網站id('小森咖啡官網'))
  })

  it('續約報價單改掛專案時操作失敗', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    const r = await 編輯('261218', { projectId: await 專案id('會員集點外掛') })
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect((await 報價單('261218'))?.projectId).toBeNull()
  })

  it('開單後服務到期日被改過，改期數仍以這張單原本的起日推算', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    await db.update(services).set({ expiresAt: '2027-03-01' }).where(eq(services.identifier, 'morimori.com.tw'))
    const r = await 編輯('261218', { items: await 改一列('261218', 'morimori', { quantity: '2' }) })
    expect(r.ok).toBe(true)
    const [item] = await 明細('261218')
    expect(item).toMatchObject({ periodStart: '2027-01-11', periodEnd: '2029-01-10' })
    expect(item.specNote).toContain('2029')
  })

  it('加了自由明細後標記已續約只推進代管項目', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    const items = [...(await 原明細('261218')), { description: 'SSL 憑證', quantity: '1', unit: '年', unitPrice: '800' }]
    expect((await 編輯('261218', { items })).ok).toBe(true)
    await db.update(quotes).set({ status: 'sent', sentAt: new Date() }).where(eq(quotes.quoteNo, '261218'))

    const form = new FormData()
    form.set('id', await 報價單id('261218'))
    expect((await markQuoteRenewed({}, form)).ok).toBe(true)
    expect((await 服務項目('morimori.com.tw'))?.expiresAt).toBe('2028-01-10')
    const [log] = await 稽核紀錄('quote.renewed')
    const advanced = (log.detail as { advanced: { identifier: string }[] }).advanced
    expect(advanced.map((a) => a.identifier)).toEqual(['morimori.com.tw'])
  })

  it('原樣存檔續約報價單不算變更', async () => {
    await 續約草稿('小森咖啡官網', [網域])
    await 已推播LINE等待確認('261218')
    // 排程產生的內容是 \n 換行（規格說明多行、條款多行）
    const qid = await 報價單id('261218')
    const [first] = await 明細('261218')
    await db.update(quoteItems).set({ specNote: `空間 10GB\n每日備份\n${first.specNote}` }).where(eq(quoteItems.id, first.id))
    await db.update(quotes).set({ terms: '匯款後開立發票\n逾期不受理' }).where(eq(quotes.id, qid))
    const q = (await 報價單('261218'))!
    const crlf = (v: string | null) => (v ?? '').replace(/\n/g, '\r\n')

    // 模擬後台表單：續約單的客戶／網站／專案／幣別不送出；textarea 的換行由瀏覽器送成 CRLF
    const form = new FormData()
    form.set('id', q.id)
    form.set('expectedUpdatedAt', quoteVersion(q.updatedAt))
    form.set('title', q.projectName ?? '')
    form.set('quoteNo', q.quoteNo)
    form.set('issueDate', q.issueDate)
    form.set('validUntil', q.validUntil)
    form.set('taxMode', q.taxMode)
    form.set('deliveryMethod', q.deliveryMethod ?? '')
    form.set('paymentNote', crlf(q.paymentNote))
    form.set('note', crlf(q.note))
    form.set('terms', crlf(q.terms))
    for (const i of await 明細('261218')) {
      form.append('itemId', i.id)
      form.append('description', i.description)
      form.append('specNote', crlf(i.specNote))
      form.append('quantity', i.quantity)
      form.append('unit', i.unit)
      form.append('unitPrice', i.unitPrice)
      form.append('planId', '')
    }
    expect((await 明細('261218'))[0].specNote).toContain('\n')

    const r = await updateQuote(q.id, parseQuoteEditForm(form), OWNER)
    expect(r.ok).toBe(true)
    expect(r.changed).toBe(false)
    expect((await 報價單('261218'))?.status).toBe('pending_approval')
    expect(await 稽核紀錄('quote.updated')).toHaveLength(0)

    // 服務層本身也統一換行（MCP 送 CRLF 也一樣）
    const r2 = await updateQuote(
      q.id,
      { items: (await 原明細('261218')).map((i) => ({ ...i, specNote: crlf(i.specNote ?? '') })) },
      OWNER,
    )
    expect(r2.changed).toBe(false)
  })
})
