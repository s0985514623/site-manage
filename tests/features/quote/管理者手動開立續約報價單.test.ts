import { randomUUID } from 'node:crypto'

import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { quotePdfFilename } from '@/lib/pdf/render'
import { updateSettings } from '@/lib/settings'
import { markQuoteRenewed } from '@/server/actions/quotes'
import { createRenewalQuote } from '@/server/quotes/renewal'

import { fakeNet } from '../../fakes/network'
import { 有客戶, 有服務項目, 有網站, 系統設定為, 網站id } from '../../support/given'

const OWNER = 'owner@example.com'

async function 管理者為網站開立續約報價單(site: string) {
  return createRenewalQuote(await 網站id(site), OWNER)
}

async function 管理者勾選開立(
  site: string,
  picks: { identifier: string; periods: number; unitPrice: string }[],
) {
  const selection = await Promise.all(
    picks.map(async (p) => ({
      serviceId: (await 服務項目(p.identifier))!.id,
      periods: p.periods,
      unitPrice: p.unitPrice,
    })),
  )
  return createRenewalQuote(await 網站id(site), OWNER, selection)
}

async function 網站的報價單(site: string) {
  const id = await 網站id(site)
  return db.query.quotes.findMany({
    where: (q, { eq }) => eq(q.siteId, id),
    with: { items: true },
  })
}

async function 服務項目(identifier: string) {
  return db.query.services.findFirst({ where: (s, { eq }) => eq(s.identifier, identifier) })
}

describe('管理者手動開立續約報價單', () => {
  beforeEach(async () => {
    await 系統設定為({ autoSend: true, lineAdmin: true })
    await updateSettings({ quoteTriggerDays: 45, quoteWindowDays: 60 })
    await 有客戶('小森咖啡')
    await 有網站('小森咖啡官網', '小森咖啡')
  })

  it('網站不存在時操作失敗', async () => {
    const r = await createRenewalQuote(randomUUID(), OWNER)
    expect(r.violationType).toBe('NOT_FOUND')
  })

  it('沒有可續約項目時操作失敗', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
      isOurs: false,
    })
    const r = await 管理者為網站開立續約報價單('小森咖啡官網')
    expect(r.violationType).toBe('NO_RENEWABLE_SERVICE')
  })

  it('項目都沒設售價時操作失敗', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: null,
      isOurs: true,
    })
    const r = await 管理者為網站開立續約報價單('小森咖啡官網')
    expect(r.violationType).toBe('NO_RENEWABLE_SERVICE')
  })

  it('已被報價單涵蓋的項目不會重複開單', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
      isOurs: true,
    })
    expect((await 管理者為網站開立續約報價單('小森咖啡官網')).ok).toBe(true)

    const r = await 管理者為網站開立續約報價單('小森咖啡官網')
    expect(r.violationType).toBe('NO_RENEWABLE_SERVICE')
    expect(await 網站的報價單('小森咖啡官網')).toHaveLength(1)
  })

  it('同時按兩次只會開出一張', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
      isOurs: true,
    })
    const results = await Promise.all([
      管理者為網站開立續約報價單('小森咖啡官網'),
      管理者為網站開立續約報價單('小森咖啡官網'),
    ])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.find((r) => !r.ok)?.violationType).toBe('NO_RENEWABLE_SERVICE')
    expect(await 網站的報價單('小森咖啡官網')).toHaveLength(1)
  })

  it('混合幣別時操作失敗', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
      currency: 'TWD',
      isOurs: true,
    })
    await 有服務項目('小森咖啡官網', {
      type: 'hosting',
      identifier: '雲端主機',
      expiresAt: '2026-12-31',
      priceAmount: '100',
      currency: 'USD',
      isOurs: true,
    })
    const r = await 管理者為網站開立續約報價單('小森咖啡官網')
    expect(r.violationType).toBe('MIXED_CURRENCY')
  })

  it('尚未到觸發天數也能開立', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2027-03-01',
      priceAmount: '1200',
      isOurs: true,
    })
    const r = await 管理者為網站開立續約報價單('小森咖啡官網')
    expect(r.ok).toBe(true)
    const quotes = await 網站的報價單('小森咖啡官網')
    expect(quotes).toHaveLength(1)
    expect(quotes[0].status).toBe('draft')
    expect(quotes[0].projectName).toBe('小森咖啡官網續約')
    expect(
      quotePdfFilename({ ...quotes[0], client: { name: '小森咖啡' }, site: { name: '小森咖啡官網' } }),
    ).toBe(`小森咖啡官網續約報價單v${quotes[0].quoteNo}.pdf`)
  })

  it('視窗內的項目合併、視窗外的不納入', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
      isOurs: true,
    })
    await 有服務項目('小森咖啡官網', {
      type: 'hosting',
      identifier: '雲端主機',
      expiresAt: '2027-01-31',
      priceAmount: '6000',
      isOurs: true,
    })
    await 有服務項目('小森咖啡官網', {
      type: 'maintenance',
      identifier: '年度維護',
      expiresAt: '2027-06-30',
      priceAmount: '12000',
      isOurs: true,
    })
    const r = await 管理者為網站開立續約報價單('小森咖啡官網')
    expect(r.ok).toBe(true)

    const [quote] = await 網站的報價單('小森咖啡官網')
    const covered = await Promise.all(
      quote.items.map((i) => db.query.services.findFirst({ where: (s, { eq }) => eq(s.id, i.serviceId!) })),
    )
    expect(covered.map((s) => s!.identifier).sort()).toEqual(['morimori.com.tw', '雲端主機'].sort())
    expect((await 服務項目('年度維護'))!.renewalState).toBe('upcoming')
  })

  it('自動寄模式下手動開立也不推 LINE', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
      isOurs: true,
    })
    await 管理者為網站開立續約報價單('小森咖啡官網')

    const quotes = await 網站的報價單('小森咖啡官網')
    expect(quotes).toHaveLength(1)
    expect(quotes[0].status).toBe('draft')
    expect((await 服務項目('morimori.com.tw'))!.renewalState).toBe('drafted')
    expect(fakeNet.calls('line')).toHaveLength(0)
  })

  it('勾選項目並改成多年與調整單價', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
      isOurs: true,
    })
    await 有服務項目('小森咖啡官網', {
      type: 'hosting',
      identifier: '雲端主機',
      expiresAt: '2027-01-31',
      priceAmount: '6000',
      isOurs: true,
    })
    const r = await 管理者勾選開立('小森咖啡官網', [
      { identifier: 'morimori.com.tw', periods: 3, unitPrice: '1000' },
    ])
    expect(r.ok).toBe(true)

    const [quote] = await 網站的報價單('小森咖啡官網')
    expect(quote.items).toHaveLength(1)
    const [item] = quote.items
    expect(Number(item.quantity)).toBe(3)
    expect(Number(item.unitPrice)).toBe(1000)
    expect(Number(item.amount)).toBe(3000)
    expect(item.periodStart).toBe('2026-12-21')
    expect(item.periodEnd).toBe('2029-12-20')
    expect((await 服務項目('雲端主機'))!.renewalState).toBe('upcoming')
  })

  it('沒設售價的項目可在開立時填單價', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: null,
      isOurs: true,
    })
    const r = await 管理者勾選開立('小森咖啡官網', [
      { identifier: 'morimori.com.tw', periods: 1, unitPrice: '900' },
    ])
    expect(r.ok).toBe(true)
  })

  it('期數超出範圍時操作失敗', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
      isOurs: true,
    })
    const r = await 管理者勾選開立('小森咖啡官網', [
      { identifier: 'morimori.com.tw', periods: 0, unitPrice: '1200' },
    ])
    expect(r.violationType).toBe('INVALID_ARGUMENT')
  })

  it('沒有勾選任何項目時操作失敗', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
      isOurs: true,
    })
    const r = await 管理者勾選開立('小森咖啡官網', [])
    expect(r.violationType).toBe('NO_RENEWABLE_SERVICE')
  })

  it('多年報價標記已續約時到期日推進對應年數', async () => {
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
      isOurs: true,
    })
    const r = await 管理者勾選開立('小森咖啡官網', [
      { identifier: 'morimori.com.tw', periods: 2, unitPrice: '1200' },
    ])
    const fd = new FormData()
    fd.set('id', r.quoteId!)
    expect((await markQuoteRenewed({}, fd)).ok).toBe(true)
    expect((await 服務項目('morimori.com.tw'))!.expiresAt).toBe('2028-12-20')
  })
})
