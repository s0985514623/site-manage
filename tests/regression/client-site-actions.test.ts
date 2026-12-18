import { asc, eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'

import { db } from '@/db'
import { activityLogs, clients, contacts, sites } from '@/db/schema'
import * as clientActions from '@/server/actions/clients'
import * as siteActions from '@/server/actions/sites'
import * as clientService from '@/server/clients'
import * as siteService from '@/server/sites'

import { 有客戶, 有專案, 有報價單, 有網站 } from '../support/given'

/**
 * 客戶／網站的寫入原本整段寫在 Server Action 裡，抽成服務層（@/server/clients、@/server/sites）
 * 給 MCP 共用。這裡鎖住後台 action 的既有行為，並驗證服務層的 patch 語意。
 */

/** redirect() 在 Next 裡會丟例外中斷；測試換成可辨認的例外 */
class Redirected extends Error {
  constructor(readonly url: string) {
    super(`redirect:${url}`)
  }
}
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Redirected(url)
  }),
}))

const OWNER = 'owner@example.com'
const EMPTY = {}

function form(values: Record<string, string>): FormData {
  const fd = new FormData()
  for (const [k, v] of Object.entries(values)) fd.set(k, v)
  return fd
}

async function redirectOf(run: Promise<unknown>): Promise<string> {
  try {
    await run
  } catch (error) {
    if (error instanceof Redirected) return error.url
    throw error
  }
  throw new Error('預期會 redirect')
}

async function actions(action: string) {
  return db.select().from(activityLogs).where(eq(activityLogs.action, action)).orderBy(asc(activityLogs.createdAt))
}

const clientForm = (extra: Record<string, string> = {}) =>
  form({
    name: '小森咖啡',
    shortName: '小森',
    representative: '王小森',
    taxId: '12345678',
    phone: '02-1234-5678',
    address: '台北市',
    note: '備註',
    ...extra,
  })

describe('客戶 action（抽服務層後行為不變）', () => {
  it('新增客戶後導向客戶頁並寫稽核', async () => {
    const url = await redirectOf(clientActions.createClient(EMPTY, clientForm()))
    const [row] = await db.select().from(clients)
    expect(url).toBe(`/clients/${row.id}`)
    expect(row).toMatchObject({ name: '小森咖啡', shortName: '小森', taxId: '12345678', status: 'active' })
    expect((await actions('client.created')).map((l) => [l.actor, l.entityId])).toEqual([[OWNER, row.id]])
  })

  it('空白欄位存成 null', async () => {
    await redirectOf(clientActions.createClient(EMPTY, form({ name: ' 小森咖啡 ' })))
    const [row] = await db.select().from(clients)
    expect(row).toMatchObject({ name: '小森咖啡', shortName: null, taxId: null, note: null })
  })

  it('客戶名稱空白時回傳錯誤、不新增', async () => {
    const r = await clientActions.createClient(EMPTY, clientForm({ name: '  ' }))
    expect(r).toEqual({ error: '請填寫客戶名稱', violationType: 'INVALID_ARGUMENT' })
    expect(await db.select().from(clients)).toHaveLength(0)
  })

  it('統一編號不是 8 碼時回傳錯誤', async () => {
    const r = await clientActions.createClient(EMPTY, clientForm({ taxId: '1234567' }))
    expect(r.error).toBe('統一編號需為 8 位數字')
  })

  it('編輯客戶覆寫所有欄位，勾選停用改為 inactive', async () => {
    const c = await 有客戶('小森咖啡')
    const r = await clientActions.updateClient(
      EMPTY,
      form({ id: c.id, name: '小森咖啡館', shortName: '', taxId: '87654321', note: '', inactive: 'on' }),
    )
    expect(r).toEqual({ ok: true })
    const row = await db.query.clients.findFirst({ where: eq(clients.id, c.id) })
    expect(row).toMatchObject({ name: '小森咖啡館', shortName: null, taxId: '87654321', status: 'inactive' })
    expect(await actions('client.updated')).toHaveLength(1)
  })

  it('編輯時沒勾停用就恢復 active', async () => {
    const c = await 有客戶('小森咖啡', 'inactive')
    await clientActions.updateClient(EMPTY, form({ id: c.id, name: '小森咖啡' }))
    expect((await db.query.clients.findFirst({ where: eq(clients.id, c.id) }))?.status).toBe('active')
  })

  it('編輯時驗證失敗不寫入', async () => {
    const c = await 有客戶('小森咖啡')
    const r = await clientActions.updateClient(EMPTY, form({ id: c.id, name: '' }))
    expect(r.error).toBe('請填寫客戶名稱')
    expect((await db.query.clients.findFirst({ where: eq(clients.id, c.id) }))?.name).toBe('小森咖啡')
  })

  it('有報價單的客戶不能刪除', async () => {
    const c = await 有客戶('小森咖啡')
    await 有報價單({ quote_no: 'Q1', client: '小森咖啡', status: 'draft', valid_until: '2026-12-31', total: '100' })
    const r = await clientActions.deleteClient(EMPTY, form({ id: c.id }))
    expect(r.error).toContain('已有報價單紀錄')
    expect(await db.select().from(clients)).toHaveLength(1)
  })

  it('有專案的客戶不能刪除', async () => {
    const c = await 有客戶('小森咖啡')
    await 有專案({ name: '改版', client: '小森咖啡', category: 'other' })
    const r = await clientActions.deleteClient(EMPTY, form({ id: c.id }))
    expect(r.error).toContain('還有專案')
  })

  it('刪除客戶後導向客戶列表', async () => {
    const c = await 有客戶('小森咖啡')
    expect(await redirectOf(clientActions.deleteClient(EMPTY, form({ id: c.id })))).toBe('/clients')
    expect(await db.select().from(clients)).toHaveLength(0)
    expect(await actions('client.deleted')).toHaveLength(1)
  })
})

describe('聯絡人 action（抽服務層後行為不變）', () => {
  it('勾選接收報價單卻沒填 Email 時回傳錯誤', async () => {
    const c = await 有客戶('小森咖啡')
    const r = await clientActions.saveContact(EMPTY, form({ clientId: c.id, name: '王經理', receiveQuotes: 'on' }))
    expect(r.error).toBe('勾選「接收報價單」的聯絡人必須填寫 Email')
    expect(await db.select().from(contacts)).toHaveLength(0)
  })

  it('Email 格式錯誤時回傳錯誤', async () => {
    const c = await 有客戶('小森咖啡')
    const r = await clientActions.saveContact(EMPTY, form({ clientId: c.id, name: '王經理', email: 'not-mail' }))
    expect(r.error).toBe('Email 格式不正確')
  })

  it('新增聯絡人，角色預設 other；設為主要聯絡人時其他人取消主要', async () => {
    const c = await 有客戶('小森咖啡')
    await clientActions.saveContact(EMPTY, form({ clientId: c.id, name: '甲', isPrimary: 'on' }))
    const r = await clientActions.saveContact(
      EMPTY,
      form({ clientId: c.id, name: '乙', role: 'finance', email: 'b@example.com', isPrimary: 'on', receiveQuotes: 'on' }),
    )
    expect(r).toEqual({ ok: true })
    const rows = await db.select().from(contacts).orderBy(asc(contacts.name))
    expect(rows.map((x) => [x.name, x.role, x.isPrimary, x.receiveQuotes])).toEqual([
      ['乙', 'finance', true, true],
      ['甲', 'other', false, false],
    ])
    expect(await actions('contact.created')).toHaveLength(2)
  })

  it('編輯聯絡人只改同一客戶底下的那一位', async () => {
    const c = await 有客戶('小森咖啡')
    const other = await 有客戶('大樹書店')
    const [ct] = await db.insert(contacts).values({ clientId: c.id, name: '甲' }).returning()
    await clientActions.saveContact(EMPTY, form({ id: ct.id, clientId: c.id, name: '甲經理', phone: '0912' }))
    expect((await db.query.contacts.findFirst({ where: eq(contacts.id, ct.id) }))).toMatchObject({
      name: '甲經理',
      phone: '0912',
    })
    // 拿別的客戶 id 改不到
    await clientActions.saveContact(EMPTY, form({ id: ct.id, clientId: other.id, name: '被改' }))
    expect((await db.query.contacts.findFirst({ where: eq(contacts.id, ct.id) }))?.name).toBe('甲經理')
    expect(await actions('contact.updated')).toHaveLength(2)
  })

  it('刪除聯絡人', async () => {
    const c = await 有客戶('小森咖啡')
    const [ct] = await db.insert(contacts).values({ clientId: c.id, name: '甲' }).returning()
    expect(await clientActions.deleteContact(EMPTY, form({ id: ct.id, clientId: c.id }))).toEqual({ ok: true })
    expect(await db.select().from(contacts)).toHaveLength(0)
    expect(await actions('contact.deleted')).toHaveLength(1)
  })
})

describe('網站 action（抽服務層後行為不變）', () => {
  it('新增網站有網址時自動開監控，導向網站頁', async () => {
    const c = await 有客戶('小森咖啡')
    const url = await redirectOf(
      siteActions.createSite(
        EMPTY,
        form({ clientId: c.id, name: '官網', primaryUrl: 'https://komori.example', sftpHost: '203.0.113.10', sftpPort: '2222', sftpUser: 'komori' }),
      ),
    )
    const [row] = await db.select().from(sites)
    expect(url).toBe(`/sites/${row.id}`)
    expect(row).toMatchObject({ status: 'live', monitorEnabled: true, sftpPort: 2222, sftpHost: '203.0.113.10', stagingUrl: null })
    expect(await actions('site.created')).toHaveLength(1)
  })

  it('新增網站沒有網址時不開監控', async () => {
    const c = await 有客戶('小森咖啡')
    await redirectOf(siteActions.createSite(EMPTY, form({ clientId: c.id, name: '官網', status: 'building' })))
    const [row] = await db.select().from(sites)
    expect(row).toMatchObject({ status: 'building', monitorEnabled: false, primaryUrl: null })
  })

  it('網址格式錯誤時回傳錯誤', async () => {
    const c = await 有客戶('小森咖啡')
    const r = await siteActions.createSite(EMPTY, form({ clientId: c.id, name: '官網', primaryUrl: 'komori.example' }))
    expect(r.error).toBe('網址需以 http:// 或 https:// 開頭')
    expect(await db.select().from(sites)).toHaveLength(0)
  })

  it('填了 SFTP 埠號卻沒填主機時回傳錯誤', async () => {
    const c = await 有客戶('小森咖啡')
    const r = await siteActions.createSite(EMPTY, form({ clientId: c.id, name: '官網', sftpPort: '22' }))
    expect(r.error).toBe('填了 SFTP 埠號或帳號，就要一併填主機 IP')
  })

  it('SFTP 埠號超出範圍時回傳錯誤', async () => {
    const c = await 有客戶('小森咖啡')
    const r = await siteActions.createSite(EMPTY, form({ clientId: c.id, name: '官網', sftpHost: 'h', sftpPort: '70000' }))
    expect(r.error).toBe('SFTP 埠號需為 1–65535 的數字')
  })

  it('編輯網站：開監控但沒網址時回傳錯誤', async () => {
    await 有客戶('小森咖啡')
    const s = await 有網站('官網', '小森咖啡')
    const r = await siteActions.updateSite(EMPTY, form({ id: s.id, clientId: s.clientId, name: '官網', monitorEnabled: 'on' }))
    expect(r.error).toBe('要開啟存活監控，必須先填寫網站網址')
  })

  it('編輯網站覆寫所有欄位，沒勾監控就關閉', async () => {
    await 有客戶('小森咖啡')
    const s = await 有網站('官網', '小森咖啡')
    await db.update(sites).set({ monitorEnabled: true, primaryUrl: 'https://old.example', note: '舊' }).where(eq(sites.id, s.id))
    const r = await siteActions.updateSite(
      EMPTY,
      form({ id: s.id, clientId: s.clientId, name: '新官網', primaryUrl: 'https://new.example', status: 'paused', note: '' }),
    )
    expect(r).toEqual({ ok: true })
    const row = await db.query.sites.findFirst({ where: eq(sites.id, s.id) })
    expect(row).toMatchObject({ name: '新官網', primaryUrl: 'https://new.example', status: 'paused', note: null, monitorEnabled: false })
    expect(await actions('site.updated')).toHaveLength(1)
  })

  it('有報價單的網站不能刪除', async () => {
    await 有客戶('小森咖啡')
    const s = await 有網站('官網', '小森咖啡')
    await 有報價單({ quote_no: 'Q1', client: '小森咖啡', site: '官網', status: 'draft', valid_until: '2026-12-31', total: '100' })
    const r = await siteActions.deleteSite(EMPTY, form({ id: s.id, clientId: s.clientId }))
    expect(r.error).toContain('已有報價單紀錄')
  })

  it('刪除網站後導向客戶頁', async () => {
    await 有客戶('小森咖啡')
    const s = await 有網站('官網', '小森咖啡')
    expect(await redirectOf(siteActions.deleteSite(EMPTY, form({ id: s.id, clientId: s.clientId })))).toBe(
      `/clients/${s.clientId}`,
    )
    expect(await db.select().from(sites)).toHaveLength(0)
  })
})

describe('客戶／網站服務層（給 MCP 用的 patch 語意）', () => {
  it('updateClient 只改傳入的欄位', async () => {
    const id = (await clientService.createClient({ name: '小森咖啡', taxId: '12345678', note: '舊備註' }, 'mcp:Orca')).id!
    expect(await clientService.updateClient(id, { phone: '02-0000' }, 'mcp:Orca')).toEqual({ ok: true })
    const row = await db.query.clients.findFirst({ where: eq(clients.id, id) })
    expect(row).toMatchObject({ name: '小森咖啡', taxId: '12345678', note: '舊備註', phone: '02-0000', status: 'active' })
    // 稽核記傳入的 actor
    expect((await actions('client.updated')).map((l) => l.actor)).toEqual(['mcp:Orca'])
  })

  it('updateClient 空字串清空欄位、可單獨停用', async () => {
    const id = (await clientService.createClient({ name: '小森咖啡', note: '舊備註' }, OWNER)).id!
    await clientService.updateClient(id, { note: '', status: 'inactive' }, OWNER)
    expect(await db.query.clients.findFirst({ where: eq(clients.id, id) })).toMatchObject({ note: null, status: 'inactive' })
  })

  it('updateClient 找不到客戶回 NOT_FOUND', async () => {
    expect((await clientService.updateClient('00000000-0000-4000-8000-000000000000', {}, OWNER)).violationType).toBe('NOT_FOUND')
    expect((await clientService.updateClient('bad', {}, OWNER)).violationType).toBe('NOT_FOUND')
  })

  it('createSite 找不到客戶回 NOT_FOUND', async () => {
    const r = await siteService.createSite({ clientId: '00000000-0000-4000-8000-000000000000', name: '官網' }, OWNER)
    expect(r.violationType).toBe('NOT_FOUND')
  })

  it('updateSite 只改傳入的欄位，監控與 SFTP 維持原值', async () => {
    const c = await 有客戶('小森咖啡')
    const id = (
      await siteService.createSite(
        { clientId: c.id, name: '官網', primaryUrl: 'https://komori.example', sftpHost: 'h.example', sftpPort: '2222' },
        OWNER,
      )
    ).id!
    expect(await siteService.updateSite(id, { note: '換主機了' }, 'mcp:Orca')).toEqual({ ok: true, clientId: c.id })
    expect(await db.query.sites.findFirst({ where: eq(sites.id, id) })).toMatchObject({
      name: '官網',
      note: '換主機了',
      monitorEnabled: true,
      sftpHost: 'h.example',
      sftpPort: 2222,
    })
  })

  it('updateSite 清空網址但監控仍開著時失敗', async () => {
    const c = await 有客戶('小森咖啡')
    const id = (await siteService.createSite({ clientId: c.id, name: '官網', primaryUrl: 'https://komori.example' }, OWNER)).id!
    const r = await siteService.updateSite(id, { primaryUrl: '' }, OWNER)
    expect(r).toMatchObject({ violationType: 'INVALID_ARGUMENT', error: '要開啟存活監控，必須先填寫網站網址' })
    expect((await siteService.updateSite(id, { primaryUrl: '', monitorEnabled: false }, OWNER)).ok).toBe(true)
  })

  it('updateSite 找不到網站回 NOT_FOUND', async () => {
    expect((await siteService.updateSite('00000000-0000-4000-8000-000000000000', {}, OWNER)).violationType).toBe('NOT_FOUND')
  })
})
