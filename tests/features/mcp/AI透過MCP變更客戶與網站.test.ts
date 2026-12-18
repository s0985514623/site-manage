import { randomUUID } from 'node:crypto'

import { asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { activityLogs, clients, contacts, sites } from '@/db/schema'
import { createApiToken } from '@/server/api-tokens'
import { handleMcpPost } from '@/server/mcp/handler'
import { ALL_TOOLS } from '@/server/mcp/tools'

import { 有客戶 } from '../../support/given'

const OWNER = 'owner@example.com'
const W1_TOOLS = ['create_client', 'update_client', 'create_contact', 'update_contact', 'create_site', 'update_site']

type RpcJson = {
  result?: {
    tools?: { name: string }[]
    content?: { type: string; text: string }[]
    isError?: boolean
  }
  error?: { code: number; message: string }
}

async function 送出(token: string, method: string, params: unknown = {}): Promise<RpcJson> {
  const request = new Request('https://site.test/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const response = await handleMcpPost(request, ALL_TOOLS)
  expect(response.status).toBe(200)
  return JSON.parse(await response.text())
}

async function 管理者已產生API權杖(name: string, scope: 'read' | 'read_write') {
  const r = await createApiToken({ name, scope }, OWNER)
  expect(r.ok).toBe(true)
  return r.token!
}

let token = ''

/** 工具呼叫結果：成功 → data；失敗 → error 訊息 */
async function 呼叫(name: string, args: Record<string, unknown>) {
  const json = await 送出(token, 'tools/call', { name, arguments: args })
  const text = json.result?.content?.[0]?.text ?? json.error?.message ?? ''
  const isError = json.result?.isError === true || json.error !== undefined
  return { isError, text, data: isError ? undefined : (JSON.parse(text) as Record<string, unknown>) }
}

function 應失敗(r: { isError: boolean; text: string }, violation: string) {
  expect(r.isError).toBe(true)
  expect(r.text).toContain(`（${violation}）`)
}

async function 列出工具(t: string) {
  const json = await 送出(t, 'tools/list')
  return (json.result?.tools ?? []).map((x) => x.name)
}

async function 客戶(name: string) {
  const row = await db.query.clients.findFirst({ where: eq(clients.name, name) })
  expect(row).toBeDefined()
  return row!
}

async function 網站(name: string) {
  const row = await db.query.sites.findFirst({ where: eq(sites.name, name) })
  expect(row).toBeDefined()
  return row!
}

async function 聯絡人(name: string) {
  const row = await db.query.contacts.findFirst({ where: eq(contacts.name, name) })
  expect(row).toBeDefined()
  return row!
}

async function 稽核動作(actor: string) {
  const rows = await db.select().from(activityLogs).orderBy(asc(activityLogs.createdAt))
  return rows.filter((r) => r.actor === actor).map((r) => ({ actor: r.actor, action: r.action }))
}

describe('AI 透過 MCP 變更客戶與網站', () => {
  beforeEach(async () => {
    token = await 管理者已產生API權杖('Orca', 'read_write')
  })

  /* ---------------- 權限 ---------------- */

  it('唯讀權杖看不到客戶與網站的寫入工具', async () => {
    const readOnly = await 管理者已產生API權杖('Orca 唯讀', 'read')
    const names = await 列出工具(readOnly)
    for (const n of W1_TOOLS) expect(names).not.toContain(n)
  })

  it('讀寫權杖可看到客戶與網站的寫入工具', async () => {
    const names = await 列出工具(token)
    for (const n of W1_TOOLS) expect(names).toContain(n)
  })

  /* ---------------- 新增客戶 ---------------- */

  it('AI 新增客戶，回傳客戶 id 並以權杖名稱記稽核', async () => {
    const r = await 呼叫('create_client', {
      name: '小森咖啡',
      shortName: '小森',
      taxId: '12345678',
      phone: '02-1234567',
    })
    expect(r.isError).toBe(false)
    const c = await 客戶('小森咖啡')
    expect(r.data).toEqual({ clientId: c.id })
    expect(c).toMatchObject({ shortName: '小森', taxId: '12345678', phone: '02-1234567', status: 'active' })
    expect(await 稽核動作('mcp:Orca')).toContainEqual({ actor: 'mcp:Orca', action: 'client.created' })
  })

  it('客戶名稱空白時無法新增', async () => {
    應失敗(await 呼叫('create_client', { name: '  ' }), 'INVALID_ARGUMENT')
    expect(await db.select().from(clients)).toHaveLength(0)
  })

  it('統一編號不是 8 碼時無法新增', async () => {
    應失敗(await 呼叫('create_client', { name: '小森咖啡', taxId: '1234' }), 'INVALID_ARGUMENT')
  })

  /* ---------------- 更新客戶 ---------------- */

  async function 有客戶含電話備註() {
    const [row] = await db
      .insert(clients)
      .values({ name: '小森咖啡', phone: '02-1234567', note: '老客戶' })
      .returning()
    return row
  }

  it('更新客戶只改有傳的欄位，其他維持原值', async () => {
    const c = await 有客戶含電話備註()
    const r = await 呼叫('update_client', { clientId: c.id, phone: '02-7654321' })
    expect(r.data).toEqual({ ok: true, clientId: c.id })
    expect(await 客戶('小森咖啡')).toMatchObject({ phone: '02-7654321', note: '老客戶' })
    expect(await 稽核動作('mcp:Orca')).toContainEqual({ actor: 'mcp:Orca', action: 'client.updated' })
  })

  it('傳 null 清空欄位', async () => {
    const c = await 有客戶含電話備註()
    expect((await 呼叫('update_client', { clientId: c.id, note: null })).isError).toBe(false)
    expect(await 客戶('小森咖啡')).toMatchObject({ phone: '02-1234567', note: null })
  })

  it('可以把客戶設為停用', async () => {
    const c = await 有客戶('小森咖啡')
    expect((await 呼叫('update_client', { clientId: c.id, status: 'inactive' })).isError).toBe(false)
    expect((await 客戶('小森咖啡')).status).toBe('inactive')
  })

  it('更新不存在的客戶', async () => {
    應失敗(await 呼叫('update_client', { clientId: randomUUID(), name: '不存在' }), 'NOT_FOUND')
  })

  /* ---------------- 聯絡人 ---------------- */

  it('AI 新增聯絡人，回傳聯絡人 id', async () => {
    const c = await 有客戶('小森咖啡')
    const r = await 呼叫('create_contact', {
      clientId: c.id,
      name: '王經理',
      role: 'finance',
      email: 'wang@example.com',
      receiveQuotes: true,
    })
    expect(r.isError).toBe(false)
    const ct = await 聯絡人('王經理')
    expect(r.data).toEqual({ contactId: ct.id, clientId: c.id })
    const rows = await db.select().from(contacts).where(eq(contacts.clientId, c.id))
    expect(rows.map((x) => ({ name: x.name, role: x.role, email: x.email, isPrimary: x.isPrimary, receiveQuotes: x.receiveQuotes }))).toEqual([
      { name: '王經理', role: 'finance', email: 'wang@example.com', isPrimary: false, receiveQuotes: true },
    ])
    expect(await 稽核動作('mcp:Orca')).toContainEqual({ actor: 'mcp:Orca', action: 'contact.created' })
  })

  it('勾接收報價單卻沒有 Email 時無法新增', async () => {
    const c = await 有客戶('小森咖啡')
    應失敗(await 呼叫('create_contact', { clientId: c.id, name: '王經理', receiveQuotes: true }), 'INVALID_ARGUMENT')
    expect(await db.select().from(contacts)).toHaveLength(0)
  })

  it('為不存在的客戶新增聯絡人', async () => {
    應失敗(await 呼叫('create_contact', { clientId: randomUUID(), name: '王經理' }), 'NOT_FOUND')
  })

  it('主要聯絡人只能有一位', async () => {
    const c = await 有客戶('小森咖啡')
    await db.insert(contacts).values({ clientId: c.id, name: '甲', isPrimary: true })
    expect((await 呼叫('create_contact', { clientId: c.id, name: '乙', isPrimary: true })).isError).toBe(false)
    const primary = await db.select().from(contacts).where(eq(contacts.isPrimary, true))
    expect(primary.map((x) => x.name)).toEqual(['乙'])
  })

  it('更新聯絡人只改有傳的欄位', async () => {
    const c = await 有客戶('小森咖啡')
    const [ct] = await db
      .insert(contacts)
      .values({ clientId: c.id, name: '王經理', email: 'wang@example.com', phone: '0912000000' })
      .returning()
    const r = await 呼叫('update_contact', { contactId: ct.id, phone: '0922000000' })
    expect(r.data).toEqual({ ok: true, contactId: ct.id, clientId: c.id })
    expect(await 聯絡人('王經理')).toMatchObject({ email: 'wang@example.com', phone: '0922000000' })
    expect(await 稽核動作('mcp:Orca')).toContainEqual({ actor: 'mcp:Orca', action: 'contact.updated' })
  })

  it('清空接收報價單聯絡人的 Email 時無法更新', async () => {
    const c = await 有客戶('小森咖啡')
    const [ct] = await db
      .insert(contacts)
      .values({ clientId: c.id, name: '王經理', email: 'wang@example.com', receiveQuotes: true })
      .returning()
    應失敗(await 呼叫('update_contact', { contactId: ct.id, email: null }), 'INVALID_ARGUMENT')
    expect((await 聯絡人('王經理')).email).toBe('wang@example.com')
  })

  it('更新不存在的聯絡人', async () => {
    應失敗(await 呼叫('update_contact', { contactId: randomUUID(), phone: '0922000000' }), 'NOT_FOUND')
  })

  /* ---------------- 新增網站 ---------------- */

  it('新增有網址的網站會自動開啟存活監控', async () => {
    const c = await 有客戶('小森咖啡')
    const r = await 呼叫('create_site', {
      clientId: c.id,
      name: '小森官網',
      primaryUrl: 'https://forest.example',
      sftpHost: '203.0.113.5',
      sftpPort: 2222,
      sftpUser: 'forest',
    })
    expect(r.isError).toBe(false)
    const s = await 網站('小森官網')
    expect(r.data).toEqual({ siteId: s.id, monitorEnabled: true })
    expect(s).toMatchObject({
      clientId: c.id,
      primaryUrl: 'https://forest.example',
      status: 'live',
      monitorEnabled: true,
      sftpPort: 2222,
    })
    expect(await 稽核動作('mcp:Orca')).toContainEqual({ actor: 'mcp:Orca', action: 'site.created' })
  })

  it('沒有網址的網站不開監控', async () => {
    const c = await 有客戶('小森咖啡')
    const r = await 呼叫('create_site', { clientId: c.id, name: '小森官網', status: 'building' })
    expect(r.data).toMatchObject({ monitorEnabled: false })
    expect(await 網站('小森官網')).toMatchObject({ status: 'building', monitorEnabled: false })
  })

  it('網址格式錯誤時無法新增', async () => {
    const c = await 有客戶('小森咖啡')
    應失敗(
      await 呼叫('create_site', { clientId: c.id, name: '小森官網', primaryUrl: 'forest.example' }),
      'INVALID_ARGUMENT',
    )
    expect(await db.select().from(sites)).toHaveLength(0)
  })

  it('為不存在的客戶新增網站', async () => {
    應失敗(await 呼叫('create_site', { clientId: randomUUID(), name: '小森官網' }), 'NOT_FOUND')
  })

  /* ---------------- 更新網站 ---------------- */

  async function 有網站(values: Partial<typeof sites.$inferInsert> = {}) {
    const c = await 有客戶('小森咖啡')
    const [row] = await db.insert(sites).values({ clientId: c.id, name: '小森官網', ...values }).returning()
    return row
  }

  it('更新網站只改有傳的欄位，其他維持原值', async () => {
    const s = await 有網站({ primaryUrl: 'https://forest.example', note: '主機在 A2' })
    const r = await 呼叫('update_site', { siteId: s.id, stagingUrl: 'https://staging.forest.example' })
    expect(r.data).toEqual({ ok: true, siteId: s.id })
    expect(await 網站('小森官網')).toMatchObject({
      primaryUrl: 'https://forest.example',
      stagingUrl: 'https://staging.forest.example',
      note: '主機在 A2',
    })
    expect(await 稽核動作('mcp:Orca')).toContainEqual({ actor: 'mcp:Orca', action: 'site.updated' })
  })

  it('沒有網址時不能開啟監控', async () => {
    const s = await 有網站()
    應失敗(await 呼叫('update_site', { siteId: s.id, monitorEnabled: true }), 'INVALID_ARGUMENT')
    expect((await 網站('小森官網')).monitorEnabled).toBe(false)
  })

  it('清空網址時必須一併關閉監控', async () => {
    const s = await 有網站({ primaryUrl: 'https://forest.example', monitorEnabled: true })
    // 只清網址、監控仍開：擋下
    應失敗(await 呼叫('update_site', { siteId: s.id, primaryUrl: null }), 'INVALID_ARGUMENT')
    expect((await 呼叫('update_site', { siteId: s.id, primaryUrl: null, monitorEnabled: false })).isError).toBe(false)
    expect(await 網站('小森官網')).toMatchObject({ primaryUrl: null, monitorEnabled: false })
  })

  it('更新不存在的網站', async () => {
    應失敗(await 呼叫('update_site', { siteId: randomUUID(), name: '不存在' }), 'NOT_FOUND')
  })
})
