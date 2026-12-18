import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { quoteItems, quotes } from '@/db/schema'
import { consumeApproval, createApproval } from '@/lib/approvals'
import { updateSettings } from '@/lib/settings'
import { updateQuote } from '@/server/quotes/edit'
import { createManualQuote } from '@/server/quotes/manual'
import { cancelQuote, sendQuoteToClient } from '@/server/send-quote'

import { fakeNet } from '../fakes/network'
import { 今天是 } from '../support/clock'
import { 報價單, 有報價收件人, 有客戶, 客戶id, 系統設定為 } from '../support/given'

/**
 * Code Review M1／M2：編輯與寄出、LINE 確認／取消同時發生時的競態。
 *
 * M1：LINE 的確認／取消只能作用在「還在等你確認」的單。token 消耗之後、寄出搶佔之前，
 *     報價單可能被編輯並退回草稿（內容和 LINE 上看到的不同），這時不能寄出、也不能把草稿作廢。
 * M2：寄出要在搶佔（列鎖）之後才讀報價單與收件人，否則和「換客戶」的編輯同時發生時會寄給舊客戶。
 *
 * 「編輯進行中」用一個持有 FOR UPDATE 列鎖的交易模擬，讓寄出確實排在編輯後面。
 */

const OWNER = 'owner@example.com'
const LINE_USER = 'U-admin'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function 草稿(client = '小森咖啡') {
  const r = await createManualQuote(
    {
      clientId: await 客戶id(client),
      title: '顧問諮詢',
      items: [{ description: '顧問諮詢', quantity: '2', unit: '小時', unitPrice: '3000' }],
    },
    OWNER,
  )
  expect(r.ok).toBe(true)
  return r.quoteId!
}

/** 推播 LINE 等待確認，回傳 token */
async function 推播等待確認(quoteId: string): Promise<string> {
  await db.update(quotes).set({ status: 'pending_approval', linePushedAt: new Date() }).where(eq(quotes.id, quoteId))
  return createApproval(quoteId)
}

/**
 * 模擬「編輯交易進行中」：先拿到報價單的列鎖，在持有鎖的期間啟動 during()（例如寄出），
 * 等它卡在鎖上之後才寫入 change 並提交。回傳 during() 的結果。
 */
async function 編輯進行中<T>(
  quoteId: string,
  change: Partial<typeof quotes.$inferInsert>,
  during: () => Promise<T>,
): Promise<T> {
  let pending!: Promise<T>
  await db.transaction(async (tx) => {
    await tx.select({ id: quotes.id }).from(quotes).where(eq(quotes.id, quoteId)).for('update')
    pending = during()
    await sleep(300) // 讓 during() 走到搶佔、卡在列鎖
    await tx.update(quotes).set({ ...change, updatedAt: new Date() }).where(eq(quotes.id, quoteId))
  })
  return pending
}

describe('報價單編輯與寄出的競態（Code Review M1、M2）', () => {
  beforeEach(async () => {
    今天是('2026-12-18')
    await 系統設定為({ autoSend: true, lineAdmin: true })
    await updateSettings({ quoteValidDays: 14, defaultTaxMode: 'exclusive', defaultTaxRate: '0.0500' })
    await 有客戶('小森咖啡')
    await 有客戶('青禾設計')
    await 有報價收件人('小森咖啡', 'boss@morimori.tw')
    await 有報價收件人('青禾設計', 'pm@qinghe.tw')
    fakeNet.reset()
  })

  /* ---------------- M1 ---------------- */

  it('LINE token 已消耗後報價單被編輯退回草稿：LINE 路徑不寄出修改後的內容', async () => {
    const id = await 草稿()
    const token = await 推播等待確認(id)

    const consumed = await consumeApproval(token, 'approve', LINE_USER)
    expect(consumed.ok).toBe(true)

    // token 消耗之後、寄出之前，管理者存檔了編輯（退回草稿、金額改變）
    const items = await db.select().from(quoteItems).where(eq(quoteItems.quoteId, id))
    const edited = await updateQuote(
      id,
      { items: [{ itemId: items[0].id, description: '顧問諮詢', quantity: '2', unit: '小時', unitPrice: '9999' }] },
      OWNER,
    )
    expect(edited.revertedToDraft).toBe(true)

    const r = await sendQuoteToClient(id, `line:${LINE_USER}`, { fromStatuses: ['pending_approval'] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.violationType).toBe('INVALID_QUOTE_STATUS')
    expect(fakeNet.mails()).toHaveLength(0)
    expect((await 報價單((await db.query.quotes.findFirst({ where: eq(quotes.id, id) }))!.quoteNo))?.status).toBe('draft')
  })

  it('編輯交易持有列鎖時 LINE 寄出排在後面，編輯退回草稿後寄出撲空', async () => {
    const id = await 草稿()
    await 推播等待確認(id)

    const r = await 編輯進行中(id, { status: 'draft', total: '99999.00' }, () =>
      sendQuoteToClient(id, `line:${LINE_USER}`, { fromStatuses: ['pending_approval'] }),
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.violationType).toBe('INVALID_QUOTE_STATUS')
    expect(fakeNet.mails()).toHaveLength(0)
    const q = await db.query.quotes.findFirst({ where: eq(quotes.id, id) })
    expect(q).toMatchObject({ status: 'draft', sentAt: null })
  })

  it('LINE 取消在編輯退回草稿後撲空，不會把改好的草稿作廢', async () => {
    const id = await 草稿()
    await 推播等待確認(id)

    const r = await 編輯進行中(id, { status: 'draft' }, () =>
      cancelQuote(id, `line:${LINE_USER}`, { fromStatuses: ['pending_approval'] }),
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('bad_state')
    expect((await db.query.quotes.findFirst({ where: eq(quotes.id, id) }))?.status).toBe('draft')
  })

  it('後台寄出仍可從草稿或等你確認寄出', async () => {
    const draft = await 草稿()
    expect((await sendQuoteToClient(draft, OWNER)).ok).toBe(true)

    const pending = await 草稿()
    await 推播等待確認(pending)
    expect((await sendQuoteToClient(pending, OWNER)).ok).toBe(true)
    expect(fakeNet.mails()).toHaveLength(2)
  })

  /* ---------------- M2 ---------------- */

  it('寄出與換客戶的編輯同時發生：寄給編輯後客戶的收件人、內文是新合計', async () => {
    const id = await 草稿('小森咖啡')
    const newClient = await 客戶id('青禾設計')

    const r = await 編輯進行中(id, { clientId: newClient, total: '12345.00' }, () => sendQuoteToClient(id, OWNER))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.recipients).toEqual(['pm@qinghe.tw'])

    const mails = fakeNet.mails()
    expect(mails).toHaveLength(1)
    expect(mails[0].to).toEqual(['pm@qinghe.tw'])
    expect(mails[0].subject).toContain('青禾設計')
    expect(mails[0].html).toContain('12,345')
    expect((await db.query.quotes.findFirst({ where: eq(quotes.id, id) }))?.sentTo).toEqual(['pm@qinghe.tw'])
  })

  it('搶佔後發現新客戶沒有收件人：不寄出並還原狀態', async () => {
    await 有客戶('藍海貿易')
    const id = await 草稿('小森咖啡')

    const r = await 編輯進行中(id, { clientId: await 客戶id('藍海貿易') }, () => sendQuoteToClient(id, OWNER))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.violationType).toBe('NO_RECIPIENT')
    expect(fakeNet.mails()).toHaveLength(0)
    expect(await db.query.quotes.findFirst({ where: eq(quotes.id, id) })).toMatchObject({
      status: 'draft',
      sentAt: null,
      sentTo: null,
    })
  })
})
