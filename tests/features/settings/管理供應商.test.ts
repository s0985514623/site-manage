import { asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { providers, services } from '@/db/schema'
import { deleteProvider, saveProvider } from '@/server/actions/providers'

import { 有客戶, 有服務項目, 有網站 } from '../../support/given'

const 預設 = ['A2', 'Kinsta', '路可', 'Gandi', 'GoDaddy', 'Cloudflare', 'HiNet', '精立']

/** per-test 會清空所有資料表，這裡補回 migration 0010 種下的預設值 */
beforeEach(async () => {
  await db.insert(providers).values([
    { name: 'A2', serviceTypes: ['hosting'], locked: true, sortOrder: 1 },
    { name: 'Kinsta', serviceTypes: ['hosting'], locked: true, sortOrder: 2 },
    { name: '路可', serviceTypes: ['hosting'], locked: true, sortOrder: 3 },
    { name: 'Gandi', serviceTypes: ['domain'], sortOrder: 4 },
    { name: 'GoDaddy', serviceTypes: ['domain'], sortOrder: 5 },
    { name: 'Cloudflare', serviceTypes: ['domain', 'cdn'], sortOrder: 6 },
    { name: 'HiNet', serviceTypes: ['domain'], sortOrder: 7 },
    { name: '精立', serviceTypes: ['domain'], sortOrder: 8 },
  ])
})

const 全部 = () =>
  db.query.providers.findMany({ orderBy: [asc(providers.sortOrder), asc(providers.name)] })
const 選單 = async () => (await 全部()).map((p) => p.name)

const 供應商 = async (name: string) => {
  const row = await db.query.providers.findFirst({ where: eq(providers.name, name) })
  if (!row) throw new Error(`找不到供應商 ${name}`)
  return row
}

const form = (values: Record<string, string | string[]>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(values)) {
    for (const item of Array.isArray(v) ? v : [v]) fd.append(k, item)
  }
  return fd
}

async function 官網網域項目供應商為(provider: string) {
  await 有客戶('客戶甲')
  await 有網站('官網', '客戶甲')
  return 有服務項目('官網', { type: 'domain', identifier: 'example.com', expiresAt: '2027-06-01', provider })
}

describe('管理供應商', () => {
  it('系統預設提供八個供應商', async () => {
    expect(await 選單()).toEqual(預設)
  })

  it('名稱與既有供應商只差大小寫時新增失敗', async () => {
    const r = await saveProvider({}, form({ name: 'kinsta' }))
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(await 選單()).toEqual(預設)
  })

  it('新增供應商後出現在選單', async () => {
    const r = await saveProvider({}, form({ name: 'Namecheap', serviceTypes: ['domain'], sortOrder: '9' }))
    expect(r.ok).toBe(true)
    const rows = await 全部()
    expect(rows.at(-1)).toMatchObject({ name: 'Namecheap', serviceTypes: ['domain'], locked: false })
  })

  it('供應商改名後服務項目跟著改', async () => {
    const service = await 官網網域項目供應商為('Gandi')
    const gandi = await 供應商('Gandi')
    const r = await saveProvider(
      {},
      form({ id: gandi.id, name: 'Gandi.net', serviceTypes: ['domain'], sortOrder: '4' }),
    )
    expect(r.ok).toBe(true)
    const after = await db.query.services.findFirst({ where: eq(services.id, service.id) })
    expect(after?.provider).toBe('Gandi.net')
  })

  it('鎖定的供應商改名失敗', async () => {
    const r = await saveProvider(
      {},
      form({ id: (await 供應商('路可')).id, name: '路可主機', serviceTypes: ['hosting'], sortOrder: '3' }),
    )
    expect(r.violationType).toBe('PROVIDER_LOCKED')
    expect(await 選單()).toContain('路可')
  })

  it('鎖定的供應商可以調整排序與適用類型', async () => {
    const r = await saveProvider(
      {},
      form({ id: (await 供應商('Kinsta')).id, name: 'Kinsta', serviceTypes: ['hosting', 'cdn'], sortOrder: '9' }),
    )
    expect(r.ok).toBe(true)
    expect(await 供應商('Kinsta')).toMatchObject({ sortOrder: 9, serviceTypes: ['hosting', 'cdn'], locked: true })
  })

  it('鎖定的供應商刪除失敗', async () => {
    const r = await deleteProvider({}, form({ id: (await 供應商('A2')).id }))
    expect(r.violationType).toBe('PROVIDER_LOCKED')
    expect(await 選單()).toContain('A2')
  })

  it('有服務項目在用時刪除失敗', async () => {
    await 官網網域項目供應商為('GoDaddy')
    const r = await deleteProvider({}, form({ id: (await 供應商('GoDaddy')).id }))
    expect(r.ok).toBeFalsy()
    expect(r.error).toContain('1 個服務項目')
    expect(await 選單()).toContain('GoDaddy')
  })

  it('沒有服務項目在用時可以刪除', async () => {
    const r = await deleteProvider({}, form({ id: (await 供應商('HiNet')).id }))
    expect(r.ok).toBe(true)
    expect(await 選單()).not.toContain('HiNet')
  })
})
