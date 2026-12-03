import { asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { providers, services } from '@/db/schema'
import { deleteProvider, saveProvider } from '@/server/actions/providers'

import { 有客戶, 有服務項目, 有網站 } from '../../support/given'

/** per-test 會清空所有資料表，這裡補回 migration 0010 種下的預設值 */
beforeEach(async () => {
  await db.insert(providers).values([
    { name: 'A2', sortOrder: 1 },
    { name: 'Kinsta', sortOrder: 2 },
    { name: '路可', sortOrder: 3 },
    { name: 'Gandi', sortOrder: 4 },
    { name: 'GoDaddy', sortOrder: 5 },
    { name: 'Cloudflare', sortOrder: 6 },
    { name: 'HiNet', sortOrder: 7 },
    { name: '精立', sortOrder: 8 },
  ])
})

const 選單 = async () =>
  (await db.query.providers.findMany({ orderBy: [asc(providers.sortOrder), asc(providers.name)] })).map(
    (p) => p.name,
  )

const 供應商id = async (name: string) => {
  const row = await db.query.providers.findFirst({ where: eq(providers.name, name) })
  if (!row) throw new Error(`找不到供應商 ${name}`)
  return row.id
}

const form = (values: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(values)) fd.set(k, v)
  return fd
}

async function 官網主機項目供應商為(provider: string) {
  await 有客戶('客戶甲')
  await 有網站('官網', '客戶甲')
  return 有服務項目('官網', { type: 'hosting', identifier: '主機', expiresAt: '2027-06-01', provider })
}

describe('管理供應商', () => {
  it('系統預設提供八個供應商', async () => {
    expect(await 選單()).toEqual(['A2', 'Kinsta', '路可', 'Gandi', 'GoDaddy', 'Cloudflare', 'HiNet', '精立'])
  })

  it('名稱與既有供應商只差大小寫時新增失敗', async () => {
    const r = await saveProvider({}, form({ name: 'kinsta' }))
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(await 選單()).toEqual(['A2', 'Kinsta', '路可', 'Gandi', 'GoDaddy', 'Cloudflare', 'HiNet', '精立'])
  })

  it('新增供應商後出現在選單', async () => {
    const r = await saveProvider({}, form({ name: 'Namecheap', sortOrder: '9' }))
    expect(r.ok).toBe(true)
    expect(await 選單()).toEqual([...['A2', 'Kinsta', '路可', 'Gandi', 'GoDaddy', 'Cloudflare', 'HiNet', '精立'], 'Namecheap'])
  })

  it('供應商改名後服務項目跟著改', async () => {
    const service = await 官網主機項目供應商為('路可')
    const r = await saveProvider(
      {},
      form({ id: await 供應商id('路可'), name: '路可主機', sortOrder: '3' }),
    )
    expect(r.ok).toBe(true)
    const after = await db.query.services.findFirst({ where: eq(services.id, service.id) })
    expect(after?.provider).toBe('路可主機')
  })

  it('有服務項目在用時刪除失敗', async () => {
    await 官網主機項目供應商為('A2')
    const r = await deleteProvider({}, form({ id: await 供應商id('A2') }))
    expect(r.ok).toBeFalsy()
    expect(r.error).toContain('1 個服務項目')
    expect(await 選單()).toContain('A2')
  })

  it('沒有服務項目在用時可以刪除', async () => {
    const r = await deleteProvider({}, form({ id: await 供應商id('Kinsta') }))
    expect(r.ok).toBe(true)
    expect(await 選單()).toEqual(['A2', 'Kinsta', '路可', 'Gandi', 'GoDaddy', 'Cloudflare', 'HiNet', '精立'].filter((n) => n !== 'Kinsta'))
  })
})
