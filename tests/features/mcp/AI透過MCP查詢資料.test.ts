import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import {
  activityLogs,
  apiTokens,
  clients,
  contacts,
  credentials,
  invoiceTracks,
  invoiceVoids,
  plans,
  providers,
  quoteAttachments,
  quoteFiles,
  quotes,
  settings,
  sites,
  updateImages,
  updates,
} from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { encrypt } from '@/lib/crypto'
import { updateSettings } from '@/lib/settings'
import { generateAgentToken } from '@/server/agent/token'
import { createApiToken } from '@/server/api-tokens'
import { handleMcpPost } from '@/server/mcp/handler'
import { ALL_TOOLS } from '@/server/mcp/tools'

import { 今天是 } from '../../support/clock'
import {
  專案id,
  客戶id,
  有客戶,
  有專案,
  有報價單,
  有服務項目,
  有網站,
  有里程碑,
  網站id,
  報價單,
} from '../../support/given'

const OWNER = 'owner@example.com'
let token = ''

type ToolResponse = { isError: boolean; text: string; raw: string }

async function 呼叫工具(name: string, args: Record<string, unknown> = {}): Promise<ToolResponse> {
  const request = new Request('https://site.test/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const response = await handleMcpPost(request)
  const raw = await response.text()
  const json = JSON.parse(raw) as {
    result?: { content?: { text: string }[]; isError?: boolean }
    error?: { message: string }
  }
  return {
    isError: json.result?.isError === true || json.error !== undefined,
    text: json.result?.content?.[0]?.text ?? json.error?.message ?? '',
    raw,
  }
}

/** 成功的工具呼叫 → 解析 JSON */
async function 查詢<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await 呼叫工具(name, args)
  if (r.isError) throw new Error(`${name} 失敗：${r.text}`)
  return JSON.parse(r.text) as T
}

type PageOf<T> = { items: T[]; total: number; nextOffset: number | null }
const 名稱 = (page: PageOf<{ name: string }>) => page.items.map((i) => i.name)

async function 有聯絡人(clientName: string, name: string, email: string, phone: string) {
  const [row] = await db
    .insert(contacts)
    .values({ clientId: await 客戶id(clientName), name, email, phone, receiveQuotes: true })
    .returning()
  return row
}

async function 有近況(target: { projectId: string } | { siteId: string }, body: string, at: string) {
  const [row] = await db
    .insert(updates)
    .values({ ...target, body, createdBy: OWNER, createdAt: new Date(at) })
    .returning()
  return row
}

beforeEach(async () => {
  今天是('2026-12-18')
  await 有客戶('小森咖啡')
  await 有客戶('大河診所')
  await 有客戶('舊客戶', 'inactive')
  await db.update(clients).set({ note: '老闆偏好 LINE' }).where(eq(clients.name, '小森咖啡'))
  await 有網站('小森咖啡官網', '小森咖啡', 'live')
  await 有網站('大河診所官網', '大河診所', 'paused')
  await db
    .update(sites)
    .set({ primaryUrl: 'https://komori.example', stagingUrl: 'https://staging.komori.example' })
    .where(eq(sites.name, '小森咖啡官網'))
  await db.update(sites).set({ primaryUrl: 'https://river.example' }).where(eq(sites.name, '大河診所官網'))

  const r = await createApiToken({ name: 'Orca', scope: 'read' }, OWNER)
  token = r.token!
  // 背景資料的稽核（api_token.created）不算在各 Example 裡
  await db.delete(activityLogs)
})

describe('AI 透過 MCP 查詢資料', () => {
  /* ---------------- 前置（參數） ---------------- */

  it('查詢不存在的客戶回 NOT_FOUND', async () => {
    const r = await 呼叫工具('get_client', { clientId: '00000000-0000-4000-8000-000000000000' })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('NOT_FOUND')
  })

  it('查詢格式錯誤的 id 回 NOT_FOUND', async () => {
    const r = await 呼叫工具('get_site', { siteId: 'not-a-uuid' })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('NOT_FOUND')
  })

  it('每頁筆數超過 100 時查詢失敗', async () => {
    const r = await 呼叫工具('list_clients', { limit: 101 })
    expect(r.isError).toBe(true)
  })

  /* ---------------- 列表分頁與篩選 ---------------- */

  it('客戶列表依名稱排序並分頁', async () => {
    const first = await 查詢<PageOf<{ name: string }>>('list_clients', { limit: 2 })
    expect(first.total).toBe(3)
    expect(first.nextOffset).toBe(2)
    expect(first.items).toHaveLength(2)

    const second = await 查詢<PageOf<{ name: string }>>('list_clients', { limit: 2, offset: 2 })
    expect(second.items).toHaveLength(1)
    expect(second.nextOffset).toBeNull()
    // 兩頁合起來就是全部、不重複
    expect(new Set([...名稱(first), ...名稱(second)])).toEqual(new Set(['小森咖啡', '大河診所', '舊客戶']))
  })

  it('客戶列表可依狀態與關鍵字篩選', async () => {
    expect(名稱(await 查詢('list_clients', { status: 'inactive' }))).toEqual(['舊客戶'])
    const byQuery = await 查詢<PageOf<{ name: string; siteCount: number }>>('list_clients', { query: '小森' })
    expect(名稱(byQuery)).toEqual(['小森咖啡'])
    expect(byQuery.items[0].siteCount).toBe(1)
    expect(byQuery.items[0]).toMatchObject({ projectCount: 0, openQuoteCount: 0 })
  })

  it('聯絡人列表回傳 email 與電話', async () => {
    await 有聯絡人('小森咖啡', '林小姐', 'lin@komori.example', '0912-000-111')
    await 有聯絡人('大河診所', '王先生', 'wang@river.example', '02-1234-5678')
    const page = await 查詢<PageOf<Record<string, unknown>>>('list_contacts', { clientId: await 客戶id('小森咖啡') })
    expect(page.total).toBe(1)
    expect(page.items[0]).toMatchObject({
      name: '林小姐',
      clientName: '小森咖啡',
      email: 'lin@komori.example',
      phone: '0912-000-111',
      receiveQuotes: true,
    })
  })

  it('網站列表可依客戶與狀態篩選', async () => {
    expect(名稱(await 查詢('list_sites', { status: 'paused' }))).toEqual(['大河診所官網'])
    expect(名稱(await 查詢('list_sites', { clientId: await 客戶id('小森咖啡') }))).toEqual(['小森咖啡官網'])
    expect(名稱(await 查詢('list_sites', { query: 'river' }))).toEqual(['大河診所官網'])
  })

  it('服務項目列表依到期日排序並可篩選到期日', async () => {
    await 有服務項目('小森咖啡官網', { type: 'domain', identifier: 'komori.com', expiresAt: '2027-03-01' })
    await 有服務項目('小森咖啡官網', { type: 'hosting', identifier: 'A2 基本方案', expiresAt: '2027-01-10' })

    const all = await 查詢<PageOf<{ identifier: string; site: { name: string } }>>('list_services')
    expect(all.items.map((s) => s.identifier)).toEqual(['A2 基本方案', 'komori.com'])
    expect(all.items[0].site.name).toBe('小森咖啡官網')

    const soon = await 查詢<PageOf<{ identifier: string }>>('list_services', { expiresBefore: '2027-02-01' })
    expect(soon.items.map((s) => s.identifier)).toEqual(['A2 基本方案'])
  })

  it('專案列表可依狀態篩選並分頁', async () => {
    await 有專案({ name: '官網改版', client: '小森咖啡', category: 'new_site', status: 'in_progress', dueDate: '2026-12-01' })
    await 有專案({ name: '修購物車', client: '小森咖啡', category: 'bug_fix', status: 'completed', dueDate: '2026-11-01' })

    const page = await 查詢<PageOf<{ name: string; overdue: boolean }>>('list_projects', { status: 'in_progress' })
    expect(名稱(page)).toEqual(['官網改版'])
    expect(page.items[0].overdue).toBe(true)

    const first = await 查詢<PageOf<{ name: string }>>('list_projects', { limit: 1 })
    expect(first).toMatchObject({ total: 2, nextOffset: 1 })
  })

  it('搜尋可跨客戶、網站、專案、報價單', async () => {
    await 有專案({ name: '小森咖啡會員系統', client: '小森咖啡', category: 'other' })
    const q = await 有報價單({ quote_no: '261201', client: '小森咖啡', status: 'draft', valid_until: '2026-12-31', total: '1000' })
    await db.update(quotes).set({ projectName: '小森咖啡年度維護' }).where(eq(quotes.id, q.id))

    const result = await 查詢<PageOf<{ type: string; name: string }>>('search', { query: '小森' })
    expect(new Set(result.items.map((h) => h.type))).toEqual(new Set(['client', 'site', 'project', 'quote']))
    expect(result.items.find((h) => h.type === 'quote')?.name).toBe('261201 小森咖啡年度維護')

    const onlySites = await 查詢<PageOf<{ type: string }>>('search', { query: '小森', types: ['site'] })
    expect(onlySites.items.map((h) => h.type)).toEqual(['site'])
  })

  it('稽核紀錄可依對象篩選', async () => {
    const p = await 有專案({ name: '官網改版', client: '小森咖啡', category: 'new_site' })
    await logActivity(OWNER, 'project.created', 'project', p.id)
    await logActivity(OWNER, 'project.status_changed', 'project', p.id, { status: 'in_progress' })
    await logActivity(OWNER, 'client.created', 'client', await 客戶id('大河診所'))

    const page = await 查詢<PageOf<{ action: string; actor: string }>>('list_activity', {
      entityType: 'project',
      entityId: p.id,
    })
    expect(page.total).toBe(2)
    expect(page.items.map((a) => a.action)).toEqual(['project.status_changed', 'project.created'])
  })

  /* ---------------- 報價單列表篩選 ---------------- */

  async function 有三張報價單() {
    await 有報價單({ quote_no: '261101', client: '小森咖啡', status: 'sent', valid_until: '2026-12-31', total: '1000' })
    await 有報價單({ quote_no: '261102', client: '小森咖啡', status: 'accepted', valid_until: '2026-12-31', total: '2000', paid_on: '2026-11-10' })
    await db.update(quotes).set({ invoicedOn: '2026-11-11', invoiceNo: 'AB12345678' }).where(eq(quotes.quoteNo, '261102'))
    await 有報價單({ quote_no: '261103', client: '大河診所', status: 'rejected', valid_until: '2026-12-31', total: '3000' })
  }

  const 單號 = (page: PageOf<{ quoteNo: string }>) => page.items.map((q) => q.quoteNo)

  it('報價單列表預設只列未完成', async () => {
    await 有三張報價單()
    expect(單號(await 查詢('list_quotes'))).toEqual(['261101'])
    expect(new Set(單號(await 查詢('list_quotes', { status: 'all' })))).toEqual(new Set(['261101', '261102', '261103']))
  })

  it('報價單列表可篩選已完成', async () => {
    await 有三張報價單()
    const page = await 查詢<PageOf<{ quoteNo: string; status: string; statusLabel: string }>>('list_quotes', { status: 'completed' })
    expect(單號(page)).toEqual(['261102'])
    expect(page.items[0]).toMatchObject({ status: 'completed', statusLabel: '已完成' })
  })

  it('報價單列表可篩選已收款未開發票', async () => {
    await 有三張報價單()
    await 有報價單({ quote_no: '261104', client: '大河診所', status: 'accepted', valid_until: '2026-12-31', total: '500', paid_on: '2026-11-20' })
    expect(單號(await 查詢('list_quotes', { invoice: 'pending' }))).toEqual(['261104'])
    expect(new Set(單號(await 查詢('list_quotes', { payment: 'paid' })))).toEqual(new Set(['261102', '261104']))
  })

  /* ---------------- 詳情 ---------------- */

  it('客戶詳情包含聯絡人、網站、專案、最近報價單與備註', async () => {
    await 有聯絡人('小森咖啡', '林小姐', 'lin@komori.example', '0912-000-111')
    await 有專案({ name: '官網改版', client: '小森咖啡', category: 'new_site' })
    await 有報價單({ quote_no: '261101', client: '小森咖啡', status: 'sent', valid_until: '2026-12-31', total: '1000' })
    await 有服務項目('小森咖啡官網', { type: 'domain', identifier: 'komori.com', expiresAt: '2027-03-01' })

    const c = await 查詢<{
      note: string
      contacts: { name: string; email: string }[]
      sites: { name: string; nextExpiresAt: string | null }[]
      projects: { name: string }[]
      recentQuotes: { quoteNo: string }[]
    }>('get_client', { clientId: await 客戶id('小森咖啡') })
    expect(c.note).toBe('老闆偏好 LINE')
    expect(c.contacts).toEqual([expect.objectContaining({ name: '林小姐', email: 'lin@komori.example' })])
    expect(c.sites).toEqual([expect.objectContaining({ name: '小森咖啡官網', nextExpiresAt: '2027-03-01' })])
    expect(c.projects.map((p) => p.name)).toEqual(['官網改版'])
    expect(c.recentQuotes.map((q) => q.quoteNo)).toEqual(['261101'])
    const listed = await 查詢<PageOf<{ projectCount: number; openQuoteCount: number }>>('list_clients', { query: '小森' })
    expect(listed.items[0]).toMatchObject({ projectCount: 1, openQuoteCount: 1 })
  })

  it('網站詳情包含服務項目、登入入口與近況', async () => {
    const svc = await 有服務項目('小森咖啡官網', { type: 'domain', identifier: 'komori.com', expiresAt: '2027-03-01', priceAmount: '800' })
    const box = encrypt('pw')
    await db.insert(credentials).values({
      serviceId: svc.id,
      label: 'WP 後台',
      url: 'https://komori.example/wp-admin',
      username: 'admin',
      secretEncrypted: box.ciphertext,
      secretIv: box.iv,
      secretTag: box.tag,
    })
    await 有近況({ siteId: await 網站id('小森咖啡官網') }, '已更新外掛', '2026-12-10T10:00:00+08:00')

    const s = await 查詢<{
      services: { identifier: string; priceAmount: string; logins: unknown[] }[]
      logins: unknown[]
      recentUpdates: { body: string }[]
    }>('get_site', { siteId: await 網站id('小森咖啡官網') })
    expect(s.services).toEqual([expect.objectContaining({ identifier: 'komori.com', priceAmount: '800' })])
    const login = { label: 'WP 後台', url: 'https://komori.example/wp-admin', username: 'admin' }
    expect(s.services[0].logins).toEqual([login])
    expect(s.logins).toEqual([login])
    expect(s.recentUpdates.map((u) => u.body)).toEqual(['已更新外掛'])
  })

  it('專案詳情包含里程碑並標示需要轉維運', async () => {
    await 有專案({ name: '官網改版', client: '小森咖啡', category: 'new_site', status: 'completed' })
    await 有里程碑('官網改版', '設計稿確認', '2026-12-05')

    const p = await 查詢<{ handoverRequired: boolean; milestones: { name: string; done: boolean }[]; client: { name: string } }>(
      'get_project',
      { projectId: await 專案id('官網改版') },
    )
    expect(p.handoverRequired).toBe(true)
    expect(p.client.name).toBe('小森咖啡')
    expect(p.milestones).toEqual([expect.objectContaining({ name: '設計稿確認', done: false })])
  })

  it('里程碑列表依時間排序', async () => {
    await 有專案({ name: '官網改版', client: '小森咖啡', category: 'new_site' })
    await 有里程碑('官網改版', '上線', '2026-12-20')
    await 有里程碑('官網改版', '設計稿確認', '2026-12-05')
    const list = await 查詢<{ name: string }[]>('list_milestones', { projectId: await 專案id('官網改版') })
    expect(list.map((m) => m.name)).toEqual(['設計稿確認', '上線'])
  })

  it('近況由新到舊並可限制筆數', async () => {
    await 有專案({ name: '官網改版', client: '小森咖啡', category: 'new_site' })
    const projectId = await 專案id('官網改版')
    await 有近況({ projectId }, '第一則', '2026-12-01T10:00:00+08:00')
    await 有近況({ projectId }, '第二則', '2026-12-02T10:00:00+08:00')
    await 有近況({ projectId }, '第三則', '2026-12-03T10:00:00+08:00')

    const page = await 查詢<{ items: { body: string; createdAt: string }[]; total: number; hasMore: boolean }>('list_updates', {
      projectId,
      limit: 2,
    })
    expect(page.items.map((u) => u.body)).toEqual(['第三則', '第二則'])
    expect(page).toMatchObject({ total: 3, hasMore: true })

    const older = await 查詢<{ items: { body: string }[] }>('list_updates', { projectId, before: page.items[1].createdAt })
    expect(older.items.map((u) => u.body)).toEqual(['第一則'])

    // 二擇一
    expect((await 呼叫工具('list_updates', {})).text).toContain('INVALID_ARGUMENT')
  })

  it('報價單詳情包含明細、收款、發票與作廢紀錄', async () => {
    await 有三張報價單()
    const q = await 報價單('261102')
    await db.insert(invoiceVoids).values({
      invoiceNo: 'AB12345677',
      periodStart: '2026-11-01',
      invoicedOn: '2026-11-11',
      voidedOn: '2026-11-11',
      reason: '金額開錯',
      quoteId: q!.id,
      quoteNo: '261102',
      clientName: '小森咖啡',
      amount: '2000',
      actor: OWNER,
    })

    const detail = await 查詢<{
      items: { description: string }[]
      paidOn: string
      invoiceNo: string
      invoiceVoids: { invoiceNo: string; reason: string }[]
      adminUrl: string
    }>('get_quote', { quoteNo: '261102' })
    expect(detail.items.map((i) => i.description)).toEqual(['項目'])
    expect(detail.paidOn).toBe('2026-11-10')
    expect(detail.invoiceNo).toBe('AB12345678')
    expect(detail.invoiceVoids).toEqual([expect.objectContaining({ invoiceNo: 'AB12345677', reason: '金額開錯' })])
    expect(detail.adminUrl).toBe(`https://site.test/quotes/${q!.id}`)

    // 用 id 查到同一張
    expect((await 查詢<{ quoteNo: string }>('get_quote', { quoteId: q!.id })).quoteNo).toBe('261102')
  })

  it('上傳的報價單標示來源且不含檔案內容', async () => {
    const q = await 有報價單({ quote_no: '261105', client: '小森咖啡', site: '小森咖啡官網', status: 'draft', valid_until: '2026-12-31', total: '1000' })
    await db.update(quotes).set({ source: 'uploaded' }).where(eq(quotes.id, q.id))
    await db.insert(quoteFiles).values({
      quoteId: q.id,
      filename: '對方報價.pdf',
      contentType: 'application/pdf',
      sizeBytes: 16,
      data: Buffer.from('FILE-BODY-MARKER'),
      uploadedBy: OWNER,
    })

    const r = await 呼叫工具('get_quote', { quoteNo: '261105' })
    const detail = JSON.parse(r.text) as { source: string; file: Record<string, unknown> }
    expect(detail.source).toBe('uploaded')
    expect(detail.file).toMatchObject({ filename: '對方報價.pdf', sizeBytes: 16 })
    expect(Object.keys(detail.file)).not.toContain('data')
    expect(r.raw).not.toContain('FILE-BODY-MARKER')
  })

  it('發票期別列出字軌、已用與空白號碼', async () => {
    await 有三張報價單()
    await db.insert(invoiceTracks).values({ periodStart: '2026-11-01', prefix: 'AB', startNo: 12345670, endNo: 12345679 })

    const period = await 查詢<{
      unusedCount: number
      tracks: { prefix: string; used: number }[]
      invoices: { invoiceNo: string }[]
      availablePeriods: string[]
    }>('get_invoice_period', { periodStart: '2026-11-01' })
    expect(period.unusedCount).toBe(9)
    expect(period.tracks[0]).toMatchObject({ prefix: 'AB', used: 1 })
    expect(period.invoices.map((i) => i.invoiceNo)).toEqual(['AB12345678'])
    expect(period.availablePeriods).toEqual(['2026-11-01'])

    // 預設本期（今天 2026-12-18 → 2026-11-01）
    expect((await 查詢<{ periodStart: string }>('get_invoice_period')).periodStart).toBe('2026-11-01')
    // 不是單月 1 日
    expect((await 呼叫工具('get_invoice_period', { periodStart: '2026-12-01' })).text).toContain('INVALID_ARGUMENT')
  })

  it('參考資料只含報價會用到的設定', async () => {
    await updateSettings({ bankAccount: '1234-5678-BANK', companyName: '冠澄', quoteValidDays: 21 })
    await db.insert(plans).values({ name: '基本方案', specNote: '10GB 空間', priceAmount: '3000' })
    await db.insert(providers).values({ name: 'A2' })

    const r = await 呼叫工具('list_reference_data')
    const data = JSON.parse(r.text) as { plans: { name: string }[]; providers: { name: string }[]; quoteDefaults: Record<string, unknown> }
    expect(data.plans.map((p) => p.name)).toEqual(['基本方案'])
    expect(data.providers.map((p) => p.name)).toEqual(['A2'])
    expect(data.quoteDefaults).toMatchObject({ validDays: 21, taxMode: 'exclusive' })
    expect(r.raw).not.toContain('1234-5678-BANK')
    expect(r.raw).not.toContain('冠澄')
  })

  /* ---------------- 涵蓋原 /api/agent/sites ---------------- */

  it('網站列表涵蓋 AI 助理網站清單的所有欄位', async () => {
    await db
      .update(sites)
      .set({ sftpHost: '45.0.0.1', sftpPort: 2222, sftpUser: 'ren', dnsNote: 'A → A2', cmsType: 'WordPress', monitorEnabled: true, lastUptimeOk: true })
      .where(eq(sites.name, '小森咖啡官網'))
    const hosting = await 有服務項目('小森咖啡官網', { type: 'hosting', identifier: 'A2 基本方案', expiresAt: '2027-01-10', provider: 'A2', providerAccount: 'ren@a2' })
    await 有服務項目('小森咖啡官網', { type: 'hosting', identifier: '舊主機', expiresAt: '2025-01-10', provider: 'X', status: 'cancelled' })
    const box = encrypt('pw')
    await db.insert(credentials).values({
      serviceId: hosting.id,
      label: 'cPanel',
      url: 'https://a2.example',
      username: 'komori',
      secretEncrypted: box.ciphertext,
      secretIv: box.iv,
      secretTag: box.tag,
    })

    const { GET } = await import('@/app/api/agent/sites/route')
    const response = await GET(new Request('https://site.test/api/agent/sites', { headers: { authorization: `Bearer ${token}` } }))
    const { sites: agentSites } = (await response.json()) as { sites: Record<string, unknown>[] }
    expect(agentSites).toHaveLength(2)

    const mcp = await 查詢<PageOf<Record<string, unknown>>>('list_sites')
    expect(mcp.items).toHaveLength(agentSites.length)
    for (const agentSite of agentSites) {
      const item = mcp.items.find((s) => s.id === agentSite.id)
      expect(item).toBeDefined()
      expect(item).toMatchObject(agentSite)
    }
    // 抽查：使用中的主機才列、登入入口不含密碼
    const komori = mcp.items.find((s) => s.name === '小森咖啡官網')!
    expect(komori.hosting).toEqual([{ name: 'A2 基本方案', provider: 'A2', account: 'ren@a2' }])
    expect(komori.sftp).toEqual({ host: '45.0.0.1', port: 2222, username: 'ren' })
  })

  /* ---------------- 永不回傳機密 ---------------- */

  it('所有讀取工具都不回傳密碼、EPP Code、權杖與檔案內容', async () => {
    const siteId = await 網站id('小森咖啡官網')
    const clientId = await 客戶id('小森咖啡')
    const auth = encrypt('EPP-PLAINTEXT')
    const svc = await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'komori.com',
      expiresAt: '2027-03-01',
      authCodeEncrypted: auth.ciphertext,
    })
    const pw = encrypt('pw-PLAINTEXT')
    await db.insert(credentials).values({
      serviceId: svc.id,
      label: 'WP 後台',
      username: 'admin',
      secretEncrypted: pw.ciphertext,
      secretIv: pw.iv,
      secretTag: pw.tag,
    })
    await 有聯絡人('小森咖啡', '林小姐', 'lin@komori.example', '0912-000-111')
    const project = await 有專案({ name: '官網改版', client: '小森咖啡', site: '小森咖啡官網', category: 'new_site' })
    await 有里程碑('官網改版', '設計稿確認', '2026-12-05')
    const q = await 有報價單({ quote_no: '261105', client: '小森咖啡', site: '小森咖啡官網', project: '官網改版', status: 'accepted', valid_until: '2026-12-31', total: '1000', paid_on: '2026-12-01' })
    await db.update(quotes).set({ source: 'uploaded', invoicedOn: '2026-12-02', invoiceNo: 'AB12345678' }).where(eq(quotes.id, q.id))
    const FILE = 'FILE-BODY-MARKER'
    await db.insert(quoteFiles).values({ quoteId: q.id, filename: 'q.pdf', contentType: 'application/pdf', sizeBytes: 16, data: Buffer.from(FILE), uploadedBy: OWNER })
    await db.insert(quoteAttachments).values({ quoteId: q.id, kind: 'payment_proof', filename: 'proof.png', contentType: 'image/png', sizeBytes: 16, data: Buffer.from(FILE), uploadedBy: OWNER })
    const u1 = await 有近況({ siteId }, '網站近況', '2026-12-10T10:00:00+08:00')
    const u2 = await 有近況({ projectId: project.id }, '專案近況', '2026-12-11T10:00:00+08:00')
    for (const u of [u1, u2]) {
      await db.insert(updateImages).values({ updateId: u.id, filename: 'a.png', contentType: 'image/png', sizeBytes: 16, data: Buffer.from(FILE) })
    }
    await db.insert(invoiceTracks).values({ periodStart: '2026-11-01', prefix: 'AB', startNo: 12345670, endNo: 12345679 })
    await updateSettings({ bankAccount: '1234-5678-BANK' })
    await generateAgentToken(OWNER)
    await logActivity(OWNER, 'credential.revealed', 'credential', svc.id, { label: 'WP 後台' })

    const [tokenRow] = await db.select().from(apiTokens)
    const [settingRow] = await db.select().from(settings)
    const forbidden = [
      'pw-PLAINTEXT',
      pw.ciphertext,
      pw.iv,
      pw.tag,
      'EPP-PLAINTEXT',
      auth.ciphertext,
      tokenRow.tokenHash,
      token,
      settingRow.agentTokenHash!,
      FILE,
      Buffer.from(FILE).toString('base64'),
      '"type":"Buffer"',
      '1234-5678-BANK',
    ]

    /** 每支讀取工具一組參數；新增讀取工具忘了加進來會讓這個測試失敗 */
    const calls: Record<string, Record<string, unknown>> = {
      search: { query: '小森' },
      list_clients: {},
      get_client: { clientId },
      list_contacts: {},
      list_sites: {},
      get_site: { siteId },
      list_services: { includeInactive: true },
      list_projects: {},
      get_project: { projectId: project.id },
      list_milestones: { projectId: project.id },
      list_updates: { siteId },
      list_quotes: { status: 'all' },
      get_quote: { quoteId: q.id },
      get_invoice_period: { periodStart: '2026-11-01' },
      list_reference_data: {},
      list_activity: {},
      whoami: {},
    }
    // 對照所有 access = read 的工具（含 system 的 whoami），不只線 R 的 readTools
    expect(Object.keys(calls).sort()).toEqual(
      ALL_TOOLS.filter((t) => t.access === 'read').map((t) => t.name).sort(),
    )

    for (const [name, args] of Object.entries(calls)) {
      const r = await 呼叫工具(name, args)
      expect(r.isError, `${name}: ${r.text}`).toBe(false)
      for (const secret of forbidden) {
        expect(r.raw.includes(secret), `${name} 回應含有不該回傳的內容：${secret.slice(0, 20)}`).toBe(false)
      }
    }
    // 自由備註與聯絡人個資照常回傳（Q6）
    expect((await 呼叫工具('get_client', { clientId })).raw).toContain('lin@komori.example')
  })

  /* ---------------- 稽核 ---------------- */

  it('稽核紀錄的細節只回傳白名單欄位', async () => {
    await db.delete(activityLogs)
    await logActivity(OWNER, 'gcal.authorized', 'settings', null, { calendarId: 'secret-cal@group.calendar.google.com' })
    await logActivity(OWNER, 'gcal.authorize_failed', 'settings', null, { error: 'invalid_grant: token at 10.0.0.5' })
    await logActivity(OWNER, 'quote.send_failed', 'quote', null, { reason: 'SMTP 535 auth failed for key re_live_x' })
    await logActivity(OWNER, 'client.created', 'client', null, { name: '小森咖啡', secret: 'should-not-pass', nested: { a: 1 } })

    const r = await 呼叫工具('list_activity', {})
    expect(r.isError).toBe(false)
    for (const leaked of ['secret-cal@', 'invalid_grant', '10.0.0.5', 'SMTP 535', 're_live_x', 'should-not-pass']) {
      expect(r.raw.includes(leaked), leaked).toBe(false)
    }
    const page = JSON.parse(r.text) as PageOf<{ action: string; detail: unknown }>
    const byAction = Object.fromEntries(page.items.map((i) => [i.action, i.detail]))
    expect(byAction['client.created']).toEqual({ name: '小森咖啡' })
    expect(byAction['gcal.authorized']).toBeNull()
    expect(byAction['quote.send_failed']).toBeNull()
  })

  it('讀取工具記錄回傳筆數', async () => {
    await 查詢('list_clients')
    const logs = await db.select().from(activityLogs)
    expect(logs.map((l) => ({ actor: l.actor, action: l.action, detail: l.detail }))).toEqual([
      { actor: 'mcp:Orca', action: 'mcp.read', detail: { tool: 'list_clients', count: 3 } },
    ])
  })
})
