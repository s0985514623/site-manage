import { asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { activityLogs, plans, quotes } from '@/db/schema'
import { updateSettings } from '@/lib/settings'
import { createApiToken } from '@/server/api-tokens'
import { handleMcpPost } from '@/server/mcp/handler'

import { fakeNet } from '../../fakes/network'
import { 今天是 } from '../../support/clock'
import { 報價單, 有專案, 有報價單, 有報價收件人, 有客戶, 有網站, 客戶id, 專案id, 網站id, 系統設定為 } from '../../support/given'

const OWNER = 'owner@example.com'

type ToolResult = { isError: boolean; text: string; data: Record<string, unknown> }

let token = ''

async function 呼叫工具(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const response = await handleMcpPost(
    new Request('https://site.test/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }),
  )
  expect(response.status).toBe(200)
  const json = (await response.json()) as {
    result?: { content?: { text: string }[]; isError?: boolean }
    error?: { message: string }
  }
  if (json.error) return { isError: true, text: json.error.message, data: {} }
  const text = json.result?.content?.[0]?.text ?? ''
  const isError = json.result?.isError === true
  return { isError, text, data: isError ? {} : JSON.parse(text) }
}

function 應失敗(r: ToolResult, violation: string) {
  expect(r.isError).toBe(true)
  expect(r.text).toContain(`（${violation}）`)
}

const 一項 = (description: string, quantity: number, unitPrice: number, unit?: string) => [
  { description, quantity, unitPrice, ...(unit ? { unit } : {}) },
]

describe('AI 透過 MCP 建立報價單', () => {
  beforeEach(async () => {
    今天是('2026-12-18')
    // 自動寄送與 LINE 都開著：確認 MCP 建立的報價單仍然不會推 LINE、不寄信
    await 系統設定為({ autoSend: true, lineAdmin: true })
    await updateSettings({ quoteValidDays: 14, defaultTaxMode: 'exclusive', defaultTaxRate: '0.0500' })
    token = (await createApiToken({ name: 'Orca', scope: 'read_write' }, OWNER)).token!
    await 有客戶('青禾設計')
    await 有客戶('藍海貿易')
    await 有網站('青禾官網', '青禾設計')
    await 有報價收件人('青禾設計')
  })

  it('AI 建立只掛客戶的報價單', async () => {
    const r = await 呼叫工具('create_quote', {
      clientId: await 客戶id('青禾設計'),
      title: '顧問諮詢',
      items: 一項('顧問諮詢', 2, 3000, '小時'),
    })
    expect(r.isError).toBe(false)
    const q = await 報價單('261218')
    expect(r.data).toMatchObject({
      quoteId: q!.id,
      quoteNo: '261218',
      status: 'draft',
      total: '6300.00',
      currency: 'TWD',
      adminUrl: `https://site.test/quotes/${q!.id}`,
    })
    expect(q).toMatchObject({
      status: 'draft',
      clientId: await 客戶id('青禾設計'),
      siteId: null,
      projectName: '顧問諮詢',
      issueDate: '2026-12-18',
      validUntil: '2027-01-01',
      subtotal: '6000.00',
      taxAmount: '300.00',
      total: '6300.00',
      sentAt: null,
    })
    expect(fakeNet.calls('line')).toHaveLength(0)
    expect(fakeNet.mails()).toHaveLength(0)

    const logs = await db.select().from(activityLogs).orderBy(asc(activityLogs.createdAt))
    expect(logs.filter((l) => l.action.startsWith('quote.')).map((l) => ({ actor: l.actor, action: l.action }))).toEqual([
      { actor: 'mcp:Orca', action: 'quote.created_manually' },
    ])
  })

  it('AI 建立掛網站的報價單，標題預設為網站名稱', async () => {
    const r = await 呼叫工具('create_quote', {
      clientId: await 客戶id('青禾設計'),
      siteId: await 網站id('青禾官網'),
      items: 一項('外掛更新', 1, 2000),
    })
    expect(r.isError).toBe(false)
    expect(await 報價單('261218')).toMatchObject({ projectName: '青禾官網', siteId: await 網站id('青禾官網') })
  })

  it('只掛客戶又沒有標題時失敗', async () => {
    const r = await 呼叫工具('create_quote', { clientId: await 客戶id('青禾設計'), items: 一項('顧問諮詢', 1, 3000) })
    應失敗(r, 'INVALID_ARGUMENT')
    expect(await db.select().from(quotes)).toEqual([])
  })

  it('指定的單號已被使用時失敗', async () => {
    await 有報價單({ quote_no: 'Q-001', client: '青禾設計', status: 'sent', valid_until: '2027-01-01', total: '1000' })
    const r = await 呼叫工具('create_quote', {
      clientId: await 客戶id('青禾設計'),
      title: '加購',
      quoteNo: 'Q-001',
      items: 一項('加購', 1, 500),
    })
    應失敗(r, 'QUOTE_NO_TAKEN')
    expect(await db.select().from(quotes)).toHaveLength(1)
  })

  it('網站不屬於該客戶時失敗', async () => {
    const r = await 呼叫工具('create_quote', {
      clientId: await 客戶id('藍海貿易'),
      siteId: await 網站id('青禾官網'),
      items: 一項('外掛更新', 1, 2000),
    })
    應失敗(r, 'SITE_CLIENT_MISMATCH')
  })

  it('專案不屬於該客戶時失敗', async () => {
    await 有專案({ name: '青禾改版', client: '青禾設計', category: 'other' })
    const r = await 呼叫工具('create_quote', {
      clientId: await 客戶id('藍海貿易'),
      projectId: await 專案id('青禾改版'),
      title: '改版',
      items: 一項('外掛更新', 1, 2000),
    })
    應失敗(r, 'SITE_CLIENT_MISMATCH')
    expect(await db.select().from(quotes)).toHaveLength(0)
  })

  it('只給方案範本時帶入範本的說明、單價與規格', async () => {
    const [plan] = await db
      .insert(plans)
      .values({ name: '基本維護', type: 'hosting', specNote: '每月備份\n外掛更新', priceAmount: '12000' })
      .returning()
    const r = await 呼叫工具('create_quote', {
      clientId: await 客戶id('青禾設計'),
      title: '年度維護',
      items: [{ planId: plan.id }],
    })
    expect(r.isError).toBe(false)
    const q = await db.query.quotes.findFirst({ where: eq(quotes.quoteNo, '261218'), with: { items: true } })
    expect(
      q!.items.map((i) => ({
        description: i.description,
        specNote: i.specNote,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        amount: i.amount,
        serviceId: i.serviceId,
      })),
    ).toEqual([
      {
        description: '基本維護',
        specNote: '每月備份\n外掛更新',
        quantity: '1',
        unitPrice: '12000',
        amount: '12000',
        serviceId: null,
      },
    ])
  })

  it('AI 建立分期付款的報價單', async () => {
    const r = await 呼叫工具('create_quote', {
      clientId: await 客戶id('青禾設計'),
      title: '官網改版',
      items: 一項('官網改版', 1, 30000),
      paymentSchedule: [
        { label: '頭款', percent: 50 },
        { label: '尾款', percent: 50 },
      ],
      paymentNote: '簽約後 7 日內',
    })
    expect(r.isError).toBe(false)
    expect(await 報價單('261218')).toMatchObject({
      paymentSchedule: [
        { label: '頭款', percent: 50 },
        { label: '尾款', percent: 50 },
      ],
      paymentNote: '簽約後 7 日內',
    })
  })

  it('AI 建立報價單時分期合計不是 100% 則失敗', async () => {
    const r = await 呼叫工具('create_quote', {
      clientId: await 客戶id('青禾設計'),
      title: '官網改版',
      items: 一項('官網改版', 1, 30000),
      paymentSchedule: [
        { label: '頭款', percent: 50 },
        { label: '尾款', percent: 40 },
      ],
    })
    應失敗(r, 'INVALID_ARGUMENT')
    expect(await 報價單('261218')).toBeUndefined()
  })
})
