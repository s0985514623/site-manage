import { and, asc, eq, isNull } from 'drizzle-orm'

import { db } from '@/db'
import { services, sites, type Service } from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { CYCLE_UNIT, daysUntil, type BillingCycle } from '@/lib/dates'
import { toCents } from '@/lib/money'
import {
  QuoteConflictError,
  collectQuoteGroupForSite,
  createQuoteForGroup,
  type ItemOverride,
  type QuoteGroup,
} from '@/lib/quote-builder'
import { getSettings } from '@/lib/settings'
import { fail, type ActionState } from '@/server/actions/helpers'

/** 一個項目一次最多續幾期（年繳 = 最多 10 年） */
export const MAX_RENEWAL_PERIODS = 10

/** 管理者在開立表單上勾選的項目，以及各自的期數與單價 */
export type RenewalSelection = {
  serviceId: string
  periods: number
  unitPrice: string
}[]

export type RenewalCandidate = {
  id: string
  identifier: string
  type: Service['type']
  expiresAt: string
  billingCycle: BillingCycle
  /** 報價單上的單位：年、月、季… */
  unit: string
  priceAmount: string | null
  currency: string
  /** 預設勾選：與排程相同的視窗合併規則會開進同一張單的項目 */
  preselected: boolean
}

/** 該網站還沒被報價單涵蓋、可以開進續約報價的我方代管項目（依到期日排序） */
async function uncoveredServices(siteId: string): Promise<Service[]> {
  return db
    .select()
    .from(services)
    .where(
      and(
        eq(services.siteId, siteId),
        eq(services.isOurs, true),
        eq(services.status, 'active'),
        eq(services.renewalState, 'upcoming'),
        isNull(services.currentQuoteId),
      ),
    )
    .orderBy(asc(services.expiresAt))
}

/**
 * 開立表單要列出的候選項目。沒設售價的也列出來，管理者可以當場填價格。
 * 回傳 null 代表網站不存在。
 */
export async function listRenewalCandidates(
  siteId: string,
): Promise<RenewalCandidate[] | null> {
  const site = await db.query.sites.findFirst({
    where: eq(sites.id, siteId),
    columns: { id: true },
  })
  if (!site) return null

  const [list, group] = await Promise.all([
    uncoveredServices(siteId),
    collectQuoteGroupForSite(siteId),
  ])
  const preselected = new Set(
    group && !('reason' in group) ? group.items.map((s) => s.id) : [],
  )

  return list.map((s) => ({
    id: s.id,
    identifier: s.identifier,
    type: s.type,
    expiresAt: s.expiresAt,
    billingCycle: s.billingCycle as BillingCycle,
    unit: CYCLE_UNIT[s.billingCycle as BillingCycle],
    priceAmount: s.priceAmount,
    currency: s.currency,
    preselected: preselected.has(s.id),
  }))
}

/**
 * 管理者手動開立續約報價單。
 *
 * 與排程（/api/cron/quote-draft）共用分組與寫入邏輯，差別：
 * - 不檢查觸發天數：按下按鈕就代表現在要開。
 * - 產生後停在草稿、不推 LINE：管理者人已經在後台，直接到報價單頁寄出即可。
 *
 * 帶 selection 時改用管理者勾選的項目，每項可調整期數（預設一年／一期）與單價；
 * 沒帶則沿用排程的視窗合併規則、每項一期、單價取服務項目售價。
 */
export async function createRenewalQuote(
  siteId: string,
  actor: string,
  selection?: RenewalSelection,
): Promise<ActionState & { quoteId?: string }> {
  const config = await getSettings()

  let group: QuoteGroup
  let overrides: Map<string, ItemOverride> | undefined

  if (selection) {
    const built = await groupFromSelection(siteId, selection)
    if (!('group' in built)) return built
    group = built.group
    overrides = built.overrides
  } else {
    const collected = await collectQuoteGroupForSite(siteId, config)
    if (!collected) return fail('NOT_FOUND', '找不到這個網站')
    if ('reason' in collected) {
      switch (collected.reason) {
        case 'mixed_currency':
          return fail(
            'MIXED_CURRENCY',
            `項目幣別不一致（${collected.detail}），請先統一幣別或分開處理`,
          )
        case 'no_price':
          return fail(
            'NO_RENEWABLE_SERVICE',
            `這些項目沒有設定售價：${collected.detail}。請先填售價`,
          )
        case 'zero_total':
          return fail('NO_RENEWABLE_SERVICE', '項目金額合計為 0，沒有可收費的內容')
        default:
          return fail(
            'NO_RENEWABLE_SERVICE',
            '沒有可續約的項目（項目都已在其他報價單中，或不是我方代管）',
          )
      }
    }
    group = collected
  }

  try {
    const quote = await createQuoteForGroup(group, config, undefined, overrides)
    await logActivity(actor, 'quote.renewal_manual', 'quote', quote.id, {
      quoteNo: quote.quoteNo,
      siteId,
      items: quote.itemCount,
      ...(selection ? { selection } : {}),
    })
    return { ok: true, quoteId: quote.id }
  } catch (error) {
    if (error instanceof QuoteConflictError) {
      return fail('NO_RENEWABLE_SERVICE', `${error.message}，請重新整理頁面`)
    }
    throw error
  }
}

async function groupFromSelection(
  siteId: string,
  selection: RenewalSelection,
): Promise<{ group: QuoteGroup; overrides: Map<string, ItemOverride> } | ActionState> {
  const site = await db.query.sites.findFirst({
    where: eq(sites.id, siteId),
    with: { client: true },
  })
  if (!site) return fail('NOT_FOUND', '找不到這個網站')

  if (selection.length === 0) {
    return fail('NO_RENEWABLE_SERVICE', '請至少勾選一個要續約的項目')
  }
  if (new Set(selection.map((s) => s.serviceId)).size !== selection.length) {
    return fail('INVALID_ARGUMENT', '同一個項目不能重複選')
  }

  const overrides = new Map<string, ItemOverride>()
  for (const item of selection) {
    if (
      !Number.isInteger(item.periods) ||
      item.periods < 1 ||
      item.periods > MAX_RENEWAL_PERIODS
    ) {
      return fail('INVALID_ARGUMENT', `續約期數要是 1～${MAX_RENEWAL_PERIODS} 的整數`)
    }
    const price = Number(item.unitPrice)
    if (item.unitPrice.trim() === '' || !Number.isFinite(price) || price < 0) {
      return fail('INVALID_ARGUMENT', '單價要是 0 以上的數字')
    }
    overrides.set(item.serviceId, {
      periods: item.periods,
      unitPrice: price.toFixed(2),
    })
  }

  const candidates = await uncoveredServices(siteId)
  const picked = candidates.filter((s) => overrides.has(s.id))
  if (picked.length !== selection.length) {
    return fail(
      'NO_RENEWABLE_SERVICE',
      '有項目已被其他報價單涵蓋或已停用，請重新整理頁面後再選',
    )
  }

  const currencies = new Set(picked.map((s) => s.currency))
  if (currencies.size > 1) {
    return fail(
      'MIXED_CURRENCY',
      `項目幣別不一致（${[...currencies].join(' / ')}），請分開開立`,
    )
  }

  const totalCents = picked.reduce((sum, s) => {
    const o = overrides.get(s.id)!
    return sum + toCents(o.unitPrice) * o.periods
  }, 0)
  if (totalCents === 0) {
    return fail('NO_RENEWABLE_SERVICE', '項目金額合計為 0，沒有可收費的內容')
  }

  // picked 沿用 uncoveredServices 的到期日排序，第一筆就是錨點
  const anchor = picked[0]
  return {
    group: {
      siteId,
      siteName: site.name,
      clientId: site.clientId,
      clientName: site.client.name,
      clientShortName: site.client.shortName,
      anchor,
      anchorDate: anchor.expiresAt,
      anchorDays: daysUntil(anchor.expiresAt),
      items: picked,
      excludedNoPrice: [],
      currency: anchor.currency,
    },
    overrides,
  }
}
