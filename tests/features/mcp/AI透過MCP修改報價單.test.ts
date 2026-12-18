import { randomUUID } from 'node:crypto'

import { asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { activityLogs, quoteItems, quotes } from '@/db/schema'
import { createApproval } from '@/lib/approvals'
import { updateSettings } from '@/lib/settings'
import { createApiToken } from '@/server/api-tokens'
import { handleMcpPost } from '@/server/mcp/handler'
import { updateQuote } from '@/server/quotes/edit'
import { createManualQuote } from '@/server/quotes/manual'

import { fakeNet } from '../../fakes/network'
import { 今天是 } from '../../support/clock'
import { 報價單, 有報價單, 有客戶, 客戶id, 系統設定為 } from '../../support/given'

const OWNER = 'owner@example.com'

type RpcJson = {
  result?: { content?: { text: string }[]; isError?: boolean; tools?: { name: string }[] }
  error?: { message: string }
}
type ToolResult = { isError: boolean; text: string; data: Record<string, unknown> }

let token = ''

async function 送出(body: unknown, bearer = token): Promise<RpcJson> {
  const response = await handleMcpPost(
    new Request('https://site.test/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify(body),
    }),
  )
  expect(response.status).toBe(200)
  return (await response.json()) as RpcJson
}

async function 呼叫工具(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const json = await 送出({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  if (json.error) return { isError: true, text: json.error.message, data: {} }
  const text = json.result?.content?.[0]?.text ?? ''
  const isError = json.result?.isError === true
  return { isError, text, data: isError ? {} : JSON.parse(text) }
}

function 應失敗(r: ToolResult, violation: string) {
  expect(r.isError).toBe(true)
  expect(r.text).toContain(`（${violation}）`)
}

const 報價單id = async (quoteNo: string) => (await 報價單(quoteNo))!.id

/** 「管理者為客戶 … 上傳了報價單 PDF」：只需要 source = uploaded 的報價單列（MCP 在讀檔之前就拒絕） */
async function 有上傳的報價單(quoteNo: string, clientName: string, title: string, total: string) {
  await db.insert(quotes).values({
    quoteNo,
    clientId: await 客戶id(clientName),
    projectName: title,
    source: 'uploaded',
    status: 'draft',
    taxMode: 'none',
    issueDate: '2026-12-18',
    validUntil: '2027-01-01',
    subtotal: total,
    total,
  })
}

/** 「報價單 … 已推播 LINE 等待確認」 */
async function 已推播LINE等待確認(quoteNo: string) {
  const id = await 報價單id(quoteNo)
  await db.update(quotes).set({ status: 'pending_approval', linePushedAt: new Date() }).where(eq(quotes.id, id))
  await createApproval(id)
}

async function 明細描述(quoteId: string): Promise<string[]> {
  const rows = await db
    .select({ description: quoteItems.description })
    .from(quoteItems)
    .where(eq(quoteItems.quoteId, quoteId))
    .orderBy(asc(quoteItems.sortOrder))
  return rows.map((r) => r.description)
}

describe('AI 透過 MCP 修改報價單', () => {
  beforeEach(async () => {
    今天是('2026-12-18')
    // 自動寄送與 LINE 都開著：確認 MCP 修改報價單仍然不會推 LINE、不寄信
    await 系統設定為({ autoSend: true, lineAdmin: true })
    await updateSettings({ quoteValidDays: 14, defaultTaxMode: 'exclusive', defaultTaxRate: '0.0500' })
    token = (await createApiToken({ name: 'Orca', scope: 'read_write' }, OWNER)).token!
    await 有客戶('青禾設計')
    const created = await createManualQuote(
      {
        clientId: await 客戶id('青禾設計'),
        title: '顧問諮詢',
        items: [{ description: '顧問諮詢', quantity: '2', unit: '小時', unitPrice: '3000' }],
      },
      OWNER,
    )
    expect(created.error).toBeUndefined()
    expect((await 報價單('261218'))?.total).toBe('6300.00')
  })

  it('唯讀權杖看不到 update_quote', async () => {
    const readOnly = (await createApiToken({ name: '唯讀', scope: 'read' }, OWNER)).token!
    const json = await 送出({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, readOnly)
    const names = (json.result?.tools ?? []).map((t) => t.name)
    expect(names.length).toBeGreaterThan(0)
    expect(names).not.toContain('update_quote')

    // 讀寫權杖看得到
    const rw = await 送出({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    expect((rw.result?.tools ?? []).map((t) => t.name)).toContain('update_quote')
  })

  it('沒有任何要更新的欄位時失敗', async () => {
    const r = await 呼叫工具('update_quote', { quoteId: await 報價單id('261218') })
    應失敗(r, 'INVALID_ARGUMENT')

    // 只帶樂觀鎖也不算有要更新的欄位
    const q = await 報價單('261218')
    const r2 = await 呼叫工具('update_quote', { quoteId: q!.id, expectedUpdatedAt: q!.updatedAt.toISOString() })
    應失敗(r2, 'INVALID_ARGUMENT')
  })

  it('傳入未開放的參數時失敗', async () => {
    const r = await 呼叫工具('update_quote', { quoteId: await 報價單id('261218'), status: 'sent' })
    expect(r.isError).toBe(true)
    expect((await 報價單('261218'))?.status).toBe('draft')

    // 明細也是 strict：不能自己指定 serviceId
    const r2 = await 呼叫工具('update_quote', {
      quoteId: await 報價單id('261218'),
      items: [{ description: '顧問諮詢', quantity: 1, unitPrice: 3000, serviceId: '00000000-0000-4000-8000-000000000000' }],
    })
    expect(r2.isError).toBe(true)
    expect((await 報價單('261218'))?.total).toBe('6300.00')
  })

  it('明細 id 不是 UUID 時回應找不到', async () => {
    const r = await 呼叫工具('update_quote', {
      quoteId: await 報價單id('261218'),
      items: [{ itemId: 'abc', description: '顧問諮詢', quantity: 2, unitPrice: 3000 }],
    })
    應失敗(r, 'NOT_FOUND')

    // 報價單 id 不是 UUID 也一樣
    應失敗(await 呼叫工具('update_quote', { quoteId: 'abc', title: '改標題' }), 'NOT_FOUND')
  })

  it('傳 items 沒帶 expectedUpdatedAt 時失敗', async () => {
    const quoteId = await 報價單id('261218')
    const before = await 明細描述(quoteId)
    const keep = (await 呼叫工具('get_quote', { quoteId })).data.items as { id: string }[]
    const r = await 呼叫工具('update_quote', {
      quoteId,
      items: [
        { itemId: keep[0].id, description: '顧問諮詢', quantity: 2, unit: '小時', unitPrice: 3000 },
        { description: '交通費', quantity: 1, unit: '式', unitPrice: 500 },
      ],
    })
    應失敗(r, 'INVALID_ARGUMENT')
    expect(await 明細描述(quoteId)).toEqual(before)
  })

  it('漏傳既有列又沒列在 removeItemIds 時失敗', async () => {
    const quoteId = await 報價單id('261218')
    const got = await 呼叫工具('get_quote', { quoteId })
    const r = await 呼叫工具('update_quote', {
      quoteId,
      expectedUpdatedAt: got.data.updatedAt,
      items: [{ description: '網站健檢', quantity: 1, unit: '次', unitPrice: 2000 }],
    })
    應失敗(r, 'INVALID_ARGUMENT')
    expect(await 明細描述(quoteId)).toEqual(['顧問諮詢'])
    expect((await 報價單('261218'))?.total).toBe('6300.00')
  })

  it('用 removeItemIds 明確刪除既有列', async () => {
    const quoteId = await 報價單id('261218')
    const got = await 呼叫工具('get_quote', { quoteId })
    const items = got.data.items as { id: string }[]
    const r = await 呼叫工具('update_quote', {
      quoteId,
      expectedUpdatedAt: got.data.updatedAt,
      items: [{ description: '網站健檢', quantity: 1, unit: '次', unitPrice: 2000 }],
      removeItemIds: [items[0].id],
    })
    expect(r.isError).toBe(false)
    expect(r.data.itemsRemoved).toBe(1)
    expect(await 明細描述(quoteId)).toEqual(['網站健檢'])

    // removeItemIds 不能單獨傳、不能列別張單的明細
    const again = await 呼叫工具('get_quote', { quoteId })
    const r2 = await 呼叫工具('update_quote', { quoteId, removeItemIds: [items[0].id] })
    應失敗(r2, 'INVALID_ARGUMENT')
    const r3 = await 呼叫工具('update_quote', {
      quoteId,
      expectedUpdatedAt: again.data.updatedAt,
      items: [{ itemId: (again.data.items as { id: string }[])[0].id, description: '網站健檢', quantity: 1, unit: '次', unitPrice: 2000 }],
      removeItemIds: [randomUUID()],
    })
    應失敗(r3, 'NOT_FOUND')
  })

  it('已寄出的報價單不能修改', async () => {
    await 有報價單({ quote_no: 'Q-001', client: '青禾設計', status: 'sent', valid_until: '2027-01-01', total: '1000' })
    const r = await 呼叫工具('update_quote', { quoteId: await 報價單id('Q-001'), title: '改標題' })
    應失敗(r, 'INVALID_QUOTE_STATUS')
    expect((await 報價單('Q-001'))?.projectName).toBeNull()
  })

  it('上傳的報價單不能修改', async () => {
    await 有上傳的報價單('U-001', '青禾設計', '外部報價', '5000')
    const r = await 呼叫工具('update_quote', { quoteId: await 報價單id('U-001'), title: '改標題' })
    應失敗(r, 'INVALID_QUOTE_STATUS')
    expect((await 報價單('U-001'))?.projectName).toBe('外部報價')
  })

  it('帶了過期的 expectedUpdatedAt 時失敗', async () => {
    const quoteId = await 報價單id('261218')
    const got = await 呼叫工具('get_quote', { quoteId })
    const remembered = got.data.updatedAt as string
    expect(typeof remembered).toBe('string')

    今天是('2026-12-18', '10:01')
    const admin = await updateQuote(quoteId, { title: '後台改的', expectedUpdatedAt: remembered }, OWNER)
    expect(admin.error).toBeUndefined()

    今天是('2026-12-18', '10:02')
    const r = await 呼叫工具('update_quote', { quoteId, title: 'AI 改的', expectedUpdatedAt: remembered })
    應失敗(r, 'QUOTE_MODIFIED')
    expect((await 報價單('261218'))?.projectName).toBe('後台改的')
  })

  it('AI 修改表頭', async () => {
    const quoteId = await 報價單id('261218')
    const r = await 呼叫工具('update_quote', { quoteId, title: '年度顧問', validUntil: '2027-01-15' })
    expect(r.isError).toBe(false)
    expect(r.data).toMatchObject({
      quoteId,
      quoteNo: '261218',
      status: 'draft',
      total: '6300.00',
      currency: 'TWD',
      revertedToDraft: false,
      releasedServices: [],
      adminUrl: `https://site.test/quotes/${quoteId}`,
    })
    expect(typeof r.data.updatedAt).toBe('string')
    expect(await 報價單('261218')).toMatchObject({ projectName: '年度顧問', validUntil: '2027-01-15' })
  })

  it('AI 用明細 id 改單價並新增一列', async () => {
    const quoteId = await 報價單id('261218')
    const got = await 呼叫工具('get_quote', { quoteId })
    const items = got.data.items as { id: string; description: string }[]
    const keep = items.find((i) => i.description === '顧問諮詢')!

    const r = await 呼叫工具('update_quote', {
      quoteId,
      expectedUpdatedAt: got.data.updatedAt,
      items: [
        { itemId: keep.id, description: '顧問諮詢', quantity: 2, unit: '小時', unitPrice: 3500 },
        { description: '交通費', quantity: 1, unit: '式', unitPrice: 500 },
      ],
    })
    expect(r.isError).toBe(false)
    expect(r.data).toMatchObject({ total: '7875.00', status: 'draft' })
    expect(await 報價單('261218')).toMatchObject({ subtotal: '7500.00', taxAmount: '375.00', total: '7875.00' })

    // 既有列 id 不變（可以再用同一個 id 指定）、新列排在後面
    const after = (await 呼叫工具('get_quote', { quoteId })).data.items as { id: string; description: string }[]
    expect(after.map((i) => i.description)).toEqual(['顧問諮詢', '交通費'])
    expect(after[0].id).toBe(keep.id)
  })

  it('等你確認的報價單修改後退回草稿', async () => {
    await 已推播LINE等待確認('261218')
    const r = await 呼叫工具('update_quote', { quoteId: await 報價單id('261218'), title: '年度顧問' })
    expect(r.isError).toBe(false)
    expect(r.data.revertedToDraft).toBe(true)
    const q = await 報價單('261218')
    expect(q).toMatchObject({ status: 'draft', linePushedAt: null, projectName: '年度顧問' })
  })

  it('AI 修改報價單留下稽核紀錄且不推 LINE', async () => {
    const r = await 呼叫工具('update_quote', { quoteId: await 報價單id('261218'), title: '年度顧問' })
    expect(r.isError).toBe(false)
    expect(fakeNet.calls('line')).toHaveLength(0)
    expect(fakeNet.mails()).toHaveLength(0)

    const logs = await db.select().from(activityLogs).orderBy(asc(activityLogs.createdAt))
    expect(logs.filter((l) => l.action === 'quote.updated').map((l) => ({ actor: l.actor, action: l.action }))).toEqual([
      { actor: 'mcp:Orca', action: 'quote.updated' },
    ])

    // list_activity 回得到白名單內的 detail
    const activity = await 呼叫工具('list_activity', { action: 'quote.updated' })
    expect(activity.isError).toBe(false)
    expect(JSON.stringify(activity.data)).toContain('"fields"')
  })

  it('AI 把報價單改為分期付款並由 get_quote 讀回', async () => {
    const quoteId = await 報價單id('261218')
    const schedule = [
      { label: '頭款', percent: 50 },
      { label: '尾款', percent: 50 },
    ]
    const r = await 呼叫工具('update_quote', { quoteId, paymentSchedule: schedule })
    expect(r.isError).toBe(false)
    expect(r.data.changed).toBe(true)
    const got = await 呼叫工具('get_quote', { quoteId })
    expect(got.data.paymentSchedule).toEqual(schedule)
  })

  it('AI 傳 null 把付款方式改回一次付清', async () => {
    const quoteId = await 報價單id('261218')
    await db
      .update(quotes)
      .set({
        paymentSchedule: [
          { label: '頭款', percent: 50 },
          { label: '尾款', percent: 50 },
        ],
      })
      .where(eq(quotes.id, quoteId))
    const r = await 呼叫工具('update_quote', { quoteId, paymentSchedule: null })
    expect(r.isError).toBe(false)
    expect(r.data.changed).toBe(true)
    const got = await 呼叫工具('get_quote', { quoteId })
    expect(got.data.paymentSchedule).toBeNull()
  })
})
