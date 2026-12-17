import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { quotes } from '@/db/schema'
import { quotePdfFilename } from '@/lib/pdf/render'
import { isRenewalQuote } from '@/lib/quote-display'
import { buildApprovalMessage } from '@/lib/quote-message'
import { createProjectQuote } from '@/server/projects/quote'
import { createRenewalQuote } from '@/server/quotes/renewal'
import { uploadQuote } from '@/server/quotes/upload'
import { sendQuoteToClient } from '@/server/send-quote'

import { fakeNet } from '../fakes/network'
import { 排程執行 } from '../support/cron'
import { 今天是 } from '../support/clock'
import { 有報價收件人, 有客戶, 有專案, 有服務項目, 有網站, 專案id, 系統設定為, 網站id } from '../support/given'

/**
 * 手動建立報價單改了 isRenewalQuote（原本 = 非專案；現在 = 綁網站、非專案，且有錨點或是上傳的）。
 * 鎖住既有三條路產生的報價單判斷不變：排程擬定、手動開立續約、上傳在網站底下 → 仍寫「續約」；
 * 專案報價 → 不寫「續約」。另外鎖住上傳在網站底下的報價單同意後 14 天起提醒收款（新行為）。
 */
const OWNER = 'owner@example.com'
const PDF = () => new File([Buffer.from('%PDF-1.4\n%%EOF\n')], '續約.pdf', { type: 'application/pdf' })

async function 完整報價單(id: string) {
  const q = await db.query.quotes.findFirst({
    where: eq(quotes.id, id),
    with: { client: true, site: true, project: true },
  })
  return q!
}

async function 寄出後的主旨(id: string) {
  const r = await sendQuoteToClient(id, OWNER)
  expect(r.ok).toBe(true)
  return fakeNet.mails().at(-1)!.subject
}

describe('既有報價單的續約判斷不變', () => {
  beforeEach(async () => {
    await 系統設定為({ autoSend: false, lineAdmin: true })
    await 有客戶('小森咖啡')
    await 有網站('小森咖啡官網', '小森咖啡')
    await 有報價收件人('小森咖啡', 'boss@morimori.tw')
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'morimori.com.tw',
      expiresAt: '2026-12-20',
      priceAmount: '1200',
    })
  })

  it('排程擬定的續約報價單仍寫「續約」', async () => {
    await 排程執行('quote-draft')
    const [row] = await db.select().from(quotes)
    const q = await 完整報價單(row.id)
    expect(q.anchorDate).not.toBeNull()
    expect(isRenewalQuote(q)).toBe(true)
    expect(quotePdfFilename(q)).toBe(`小森咖啡官網續約報價單v${q.quoteNo}.pdf`)
    expect(JSON.stringify(await buildApprovalMessage(q.id, 'token', []))).toContain('續約項目')
    expect(await 寄出後的主旨(q.id)).toBe(`小森咖啡 小森咖啡官網 續約報價單（${q.quoteNo}）`)
  })

  it('手動開立的續約報價單仍寫「續約」', async () => {
    const r = await createRenewalQuote(await 網站id('小森咖啡官網'), OWNER)
    expect(r.ok).toBe(true)
    const [row] = await db.select().from(quotes)
    const q = await 完整報價單(row.id)
    expect(isRenewalQuote(q)).toBe(true)
    expect(quotePdfFilename(q)).toBe(`小森咖啡官網續約報價單v${q.quoteNo}.pdf`)
    expect(JSON.stringify(await buildApprovalMessage(q.id, 'token', []))).toContain('續約項目')
    expect(await 寄出後的主旨(q.id)).toBe(`小森咖啡 小森咖啡官網 續約報價單（${q.quoteNo}）`)
  })

  it('上傳在網站底下的報價單仍寫「續約」', async () => {
    const r = await uploadQuote({ siteId: await 網站id('小森咖啡官網'), file: PDF(), total: '1200' }, OWNER)
    expect(r.ok).toBe(true)
    const q = await 完整報價單(r.quoteId!)
    expect(q.anchorDate).toBeNull()
    expect(isRenewalQuote(q)).toBe(true)
    expect(quotePdfFilename(q)).toBe(`小森咖啡官網續約報價單v${q.quoteNo}.pdf`)
    expect(await 寄出後的主旨(q.id)).toBe(`小森咖啡 小森咖啡官網 續約報價單（${q.quoteNo}）`)
  })

  it('專案報價不寫「續約」', async () => {
    await 有專案({ name: '會員集點外掛', client: '小森咖啡', site: '小森咖啡官網', category: 'custom_plugin' })
    const r = await createProjectQuote(
      await 專案id('會員集點外掛'),
      [{ description: '外掛開發', quantity: '1', unit: '式', unitPrice: '30000' }],
      OWNER,
    )
    const q = await 完整報價單(r.quoteId!)
    expect(isRenewalQuote(q)).toBe(false)
    expect(quotePdfFilename(q)).toBe(`會員集點外掛報價單v${q.quoteNo}.pdf`)
    expect(JSON.stringify(await buildApprovalMessage(q.id, 'token', []))).not.toContain('續約')
    expect(await 寄出後的主旨(q.id)).toBe(`小森咖啡 小森咖啡官網 報價單（${q.quoteNo}）`)
  })

  it('上傳在網站底下的報價單同意後 14 天起提醒收款', async () => {
    const r = await uploadQuote({ siteId: await 網站id('小森咖啡官網'), file: PDF(), total: '1200', title: '主機續約' }, OWNER)
    await db
      .update(quotes)
      .set({ status: 'accepted', sentAt: new Date('2026-11-16T10:00:00+08:00'), acceptedAt: new Date('2026-11-16T10:00:00+08:00') })
      .where(eq(quotes.id, r.quoteId!))

    今天是('2026-11-29')
    await 排程執行('payment-followup')
    expect(fakeNet.calls('line')).toHaveLength(0)

    今天是('2026-11-30')
    await 排程執行('payment-followup')
    const texts = fakeNet.lineTexts()
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('收款追蹤')
    expect(texts[0]).toContain('（主機續約）')
  })
})
