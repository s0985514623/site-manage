import { eq } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { clients, plans, projects, quoteItems, quotes, sites } from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { plusDays, today } from '@/lib/dates'
import { computeTotals, fromCents, lineAmountCents, toCents, type TaxMode } from '@/lib/money'
import { nextQuoteNo } from '@/lib/quote-no'
import { getSettings } from '@/lib/settings'
import { fail, formError, type ActionState } from '@/server/actions/helpers'

import {
  CURRENCY,
  CURRENCY_MESSAGE,
  QUOTE_NO,
  QUOTE_NO_MESSAGE,
  TAX_MODES,
  UUID,
  isRealDate,
  isUniqueViolation,
  checkPaymentSchedule,
  quoteItemSchema,
  type PaymentScheduleInput,
} from './validation'

/**
 * 手動建立報價單（source = generated）：管理者自行輸入明細，系統畫 PDF。
 *
 * - 可以只掛客戶（臨時加購、一次性諮詢費），也可以掛網站或專案；
 *   掛專案時網站跟著專案走（與上傳報價單一致）。
 * - 建立後停在草稿、不推 LINE、不寄信，之後走原本的寄出／收款／發票流程。
 * - 不涵蓋代管服務項目（明細 service_id 一律為空），不碰 current_quote_id，
 *   不影響續約排程；要續約請用「開立續約報價單」。
 *
 * 「從專案產生報價草稿」（src/server/projects/quote.ts）也走這裡，只是稽核動作不同。
 */

export type ManualQuoteItemInput = {
  description: string
  /** 規格說明（多行）；留空且有選方案範本時帶範本內容 */
  specNote?: string
  quantity: string
  unit?: string
  unitPrice: string
  /** 方案範本：說明、單價、規格說明留空時帶入範本 */
  planId?: string
}

export type ManualQuoteInput = {
  clientId: string
  siteId?: string
  projectId?: string
  /** 報價單標題（project_name）；只掛客戶時必填，否則留空 = 專案名稱／網站名稱 */
  title?: string
  deliveryMethod?: string
  /** 匯款期限說明（印在 PDF 交付方式欄）；留空 = 不印 */
  paymentNote?: string
  /** 付款方式：undefined／null = 一次付清；陣列 = 分期（規則見 checkPaymentSchedule） */
  paymentSchedule?: PaymentScheduleInput
  /** 留空 = 依開立日自動編號（YYMMDD，同日第二張起 -2） */
  quoteNo?: string
  /** 留空 = 今天 */
  issueDate?: string
  /** 留空 = 開立日 + quote_valid_days */
  validUntil?: string
  /** 留空 = 設定的預設稅別 */
  taxMode?: string
  /** 留空 = 專案幣別，沒有專案則 TWD */
  currency?: string
  note?: string
  /** undefined = 設定的 quote_terms；空字串 = 不印條款 */
  terms?: string
  items: ManualQuoteItemInput[]
}

type CreatedAction = 'quote.created_manually' | 'quote.created_from_project'

export async function createManualQuote(
  input: ManualQuoteInput,
  actor: string,
): Promise<ActionState & { quoteId?: string }> {
  return createGeneratedQuote(input, actor, 'quote.created_manually')
}

/** 手動報價與專案報價共用：驗證 → 方案帶入 → 計算金額 → 編號＋寫入 → 稽核 */
export async function createGeneratedQuote(
  input: ManualQuoteInput,
  actor: string,
  action: CreatedAction,
): Promise<ActionState & { quoteId?: string }> {
  /* ---------- 明細 ---------- */
  const planRows = await db
    .select({ id: plans.id, name: plans.name, specNote: plans.specNote, priceAmount: plans.priceAmount })
    .from(plans)
  const planOf = new Map(planRows.map((p) => [p.id, p]))

  // 選了方案範本但說明／單價／規格說明留空時，帶入範本內容（之後可再調整）
  const filled = (input.items ?? []).map((i) => {
    const plan = i.planId ? planOf.get(i.planId) : undefined
    return {
      description: i.description?.trim() ? i.description : (plan?.name ?? ''),
      specNote: i.specNote?.trim() ? i.specNote : (plan?.specNote ?? undefined),
      unitPrice: i.unitPrice?.trim() ? i.unitPrice : (plan?.priceAmount ?? ''),
      quantity: i.quantity?.trim() ? i.quantity : '1',
      unit: i.unit?.trim() || undefined,
      planId: i.planId || undefined,
    }
  })
  const parsed = z.array(quoteItemSchema).min(1, '請至少填一個報價項目').safeParse(filled)
  if (!parsed.success) return formError(parsed.error)

  /* ---------- 其他欄位 ---------- */
  const issueDate = input.issueDate?.trim() || today()
  if (!isRealDate(issueDate)) return fail('INVALID_ARGUMENT', '開立日期格式不正確')
  const validRaw = input.validUntil?.trim()
  if (validRaw && !isRealDate(validRaw)) return fail('INVALID_ARGUMENT', '有效期限格式不正確')

  const taxModeRaw = input.taxMode?.trim()
  if (taxModeRaw && !TAX_MODES.includes(taxModeRaw)) return fail('INVALID_ARGUMENT', '稅別不正確')

  const currencyRaw = input.currency?.trim().toUpperCase()
  if (currencyRaw && !CURRENCY.test(currencyRaw)) {
    return fail('INVALID_ARGUMENT', CURRENCY_MESSAGE)
  }

  const schedule = checkPaymentSchedule(input.paymentSchedule ?? null)
  if (!schedule.ok) return fail('INVALID_ARGUMENT', schedule.error)

  const quoteNoInput = input.quoteNo?.trim()
  if (quoteNoInput && !QUOTE_NO.test(quoteNoInput)) {
    return fail('INVALID_ARGUMENT', QUOTE_NO_MESSAGE)
  }

  /* ---------- 客戶、網站、專案 ---------- */
  const clientId = input.clientId?.trim() ?? ''
  const client = UUID.test(clientId)
    ? await db.query.clients.findFirst({ where: eq(clients.id, clientId), columns: { id: true } })
    : undefined
  if (!client) return fail('NOT_FOUND', '找不到這個客戶')

  const projectId = input.projectId?.trim() || undefined
  const siteIdInput = input.siteId?.trim() || undefined

  let project: { id: string; name: string; clientId: string; siteId: string | null; currency: string } | undefined
  if (projectId) {
    project = UUID.test(projectId)
      ? await db.query.projects.findFirst({
          where: eq(projects.id, projectId),
          columns: { id: true, name: true, clientId: true, siteId: true, currency: true },
        })
      : undefined
    if (!project) return fail('NOT_FOUND', '找不到這個專案')
    if (project.clientId !== client.id) return fail('SITE_CLIENT_MISMATCH', '這個專案不屬於所選的客戶')
  }

  let site: { id: string; name: string } | undefined
  if (siteIdInput) {
    const row = UUID.test(siteIdInput)
      ? await db.query.sites.findFirst({
          where: eq(sites.id, siteIdInput),
          columns: { id: true, name: true, clientId: true },
        })
      : undefined
    if (!row) return fail('NOT_FOUND', '找不到這個網站')
    if (row.clientId !== client.id) return fail('SITE_CLIENT_MISMATCH', '這個網站不屬於所選的客戶')
    if (project?.siteId && project.siteId !== row.id) {
      return fail('INVALID_ARGUMENT', '所選網站與專案綁定的網站不同')
    }
    site = row
  }
  // 掛專案時網站跟著專案走；專案沒綁網站才用所選的網站
  const siteId = project?.siteId ?? site?.id ?? null

  const title = input.title?.trim() || project?.name || site?.name || ''
  if (!title) return fail('INVALID_ARGUMENT', '只掛客戶的報價單請填寫標題')

  /* ---------- 金額 ---------- */
  const config = await getSettings()
  const validUntil = validRaw || plusDays(issueDate, config.quoteValidDays)
  if (validUntil < issueDate) return fail('INVALID_DATE_RANGE', '有效期限不可早於開立日期')

  if (quoteNoInput) {
    const taken = await db.query.quotes.findFirst({
      where: eq(quotes.quoteNo, quoteNoInput),
      columns: { id: true },
    })
    if (taken) return fail('QUOTE_NO_TAKEN', `單號 ${quoteNoInput} 已經有報價單使用`)
  }

  const taxMode = (taxModeRaw || config.defaultTaxMode) as TaxMode
  const lines = parsed.data.map((i, index) => {
    const cents = lineAmountCents(i.unitPrice, i.quantity)
    return {
      description: i.description,
      specNote: i.specNote || null,
      quantity: Number(i.quantity).toFixed(2),
      unit: i.unit,
      unitPrice: fromCents(toCents(i.unitPrice)),
      amount: fromCents(cents),
      cents,
      sortOrder: index,
    }
  })
  const totals = computeTotals(
    lines.map((l) => l.cents),
    taxMode,
    config.defaultTaxRate,
  )

  /* ---------- 寫入：自動編號撞到唯一索引（同時建立）就重算一次 ---------- */
  const insertOnce = () =>
    db.transaction(async (tx) => {
      const quoteNo = quoteNoInput || (await nextQuoteNo(tx, issueDate))
      const [row] = await tx
        .insert(quotes)
        .values({
          quoteNo,
          source: 'generated',
          projectName: title,
          deliveryMethod: input.deliveryMethod?.trim() || null,
          paymentNote: input.paymentNote?.trim() || null,
          paymentSchedule: schedule.value,
          clientId: client.id,
          siteId,
          projectId: project?.id ?? null,
          status: 'draft',
          anchorDate: null,
          issueDate,
          validUntil,
          currency: currencyRaw || project?.currency || 'TWD',
          taxMode,
          taxRate: config.defaultTaxRate,
          subtotal: totals.subtotal,
          taxAmount: totals.taxAmount,
          total: totals.total,
          note: input.note?.trim() || null,
          terms: input.terms === undefined ? config.quoteTerms : input.terms.trim() || null,
        })
        .returning({ id: quotes.id, quoteNo: quotes.quoteNo })

      await tx.insert(quoteItems).values(
        lines.map((l) => ({
          quoteId: row.id,
          description: l.description,
          specNote: l.specNote,
          quantity: l.quantity,
          unit: l.unit,
          unitPrice: l.unitPrice,
          amount: l.amount,
          sortOrder: l.sortOrder,
        })),
      )
      return row
    })

  let quote: { id: string; quoteNo: string } | undefined
  for (let attempt = 0; !quote; attempt++) {
    try {
      quote = await insertOnce()
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      if (quoteNoInput) return fail('QUOTE_NO_TAKEN', '單號剛好被另一張報價單使用，請再試一次')
      if (attempt >= 4) return fail('QUOTE_NO_TAKEN', '同時建立的報價單太多，請再試一次')
    }
  }

  await logActivity(actor, action, 'quote', quote.id, {
    quoteNo: quote.quoteNo,
    clientId: client.id,
    siteId,
    projectId: project?.id ?? null,
  })
  return { ok: true, quoteId: quote.id }
}
