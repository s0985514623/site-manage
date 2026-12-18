import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm'
import { db } from '@/db'
import {
  approvals,
  clients,
  plans,
  projects,
  quoteItems,
  quotes,
  services,
  sites,
  type Quote,
  type QuoteItem,
  type Service,
} from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { formatPeriod, plusDays } from '@/lib/dates'
import { SERVICE_TYPE_LABEL } from '@/lib/labels'
import { computeTotals, fromCents, lineAmountCents, toCents, type TaxMode } from '@/lib/money'
import { renewalPaymentNote, renewalPeriod } from '@/lib/quote-builder'
import { getSettings } from '@/lib/settings'
import { fail, formError, type ActionState } from '@/server/actions/helpers'

import { MAX_RENEWAL_PERIODS } from './renewal'
import {
  CURRENCY,
  CURRENCY_MESSAGE,
  QUOTE_NO,
  QUOTE_NO_MESSAGE,
  TAX_MODES,
  UUID,
  isRealDate,
  checkPaymentSchedule,
  isUniqueViolation,
  normalizeNewlines,
  quoteItemSchema,
  type PaymentScheduleInput,
} from './validation'

/**
 * 編輯還沒寄出的報價單（後台 /quotes/[id]/edit 與 MCP update_quote 共用）。
 * 規格：specs/features/quote/管理者編輯草稿報價單.feature、specs/features/mcp/AI透過MCP修改報價單.feature
 *
 * ── 狀態（owner Q1、Q2、Q5、Q6）─────────────────────────────
 * - 只有 draft、pending_approval 可以編輯；而且 sent_at、paid_on、invoiced_on 都要是空的。
 * - 上傳的 PDF 報價單（source = uploaded）一律不能編輯。
 * - pending_approval 存檔時在同一個交易：狀態退回 draft、line_pushed_at = null、
 *   作廢未使用的 approval token（used_at = now、action = 'reject'）、
 *   涵蓋服務的 renewal_state 從 pending_approval 退回 drafted。不重推 LINE、不寄信。
 * - 其他狀態回 INVALID_QUOTE_STATUS。
 *
 * ── 兩種編輯模式（quoteEditMode）──────────────────────────
 * - general：明細都沒有 service_id（手動、專案、MCP 建的）。表頭、明細全部可改；可換客戶（Q9），
 *   網站／專案必須屬於新客戶，掛專案時網站跟著專案（規則與 createGeneratedQuote 相同）。
 * - renewal：至少一列明細有 service_id（排程、手動續約）。
 *   · clientId、siteId、projectId、currency 鎖定：傳了且和現值不同 → INVALID_ARGUMENT。
 *   · 續約明細（有 service_id 的列）：數量 = 續約期數，1～MAX_RENEWAL_PERIODS 的整數；單位不可改（不同 → INVALID_ARGUMENT）；
 *     period_start 不變、period_end 與規格說明的「使用期間為 …」那行用 renewalPeriod() 重算。
 *   · 移除續約明細 = 釋放服務（current_quote_id = null、renewal_state = upcoming），與 deleteQuote 同語意（Q3）。
 *   · 至少要留一列續約明細，否則 INVALID_ARGUMENT（不要的話請刪除報價單）。
 *   · 可新增自由明細（service_id 為空，Q4）。
 *   · 移除錨點那一列：anchor_service_id／anchor_date 改為剩下最早到期的服務；
 *     payment_note 若等於舊錨點的 renewalPaymentNote() 原文就用新錨點重算，否則保留。
 *
 * ── 輸入語意 ─────────────────────────────────────────────
 * - 表頭：undefined = 維持原值。可清空的欄位（siteId、projectId、deliveryMethod、paymentNote、note、terms）空字串 = 清空；
 *   title 空字串 = 回到預設（專案名稱／網站名稱），只掛客戶時 → INVALID_ARGUMENT；
 *   quoteNo、issueDate、validUntil、currency、taxMode、clientId 空字串視同 undefined（維持原值）。
 * - paymentSchedule：undefined = 維持原值、null = 一次付清、陣列 = 分期（規則見 checkPaymentSchedule）。
 * - 改開立日不自動重編單號（Q10）；送出和自己相同的單號不算重複。
 * - items：undefined = 明細不動；有值 = 整份新清單，陣列順序即 sort_order。
 *   既有的列帶 itemId；新列不帶。itemId 不屬於這張單 → NOT_FOUND；同一個 itemId 出現兩次 → INVALID_ARGUMENT。
 *   service_id 永遠不從輸入取得，只從既有的列繼承。新列的 planId 帶入規則同建立（只補空白欄位）。
 * - 金額用這張單自己的 tax_rate 重算（不吃目前設定）。
 * - 驗證規則一律用 ./validation（與 manual.ts 共用）。
 *
 * ── 樂觀鎖（Q11）──────────────────────────────────────────
 * - 版本 = quotes.updated_at 的 ISO 字串（quoteVersion()）。不加 version 欄位、不需要 migration。
 * - 交易內 SELECT … FOR UPDATE 讀到報價單後，在 JS 端比較 quoteVersion(row.updatedAt) === expectedUpdatedAt
 *   （postgres 存到微秒、JS Date 只有毫秒，不要在 SQL 直接比等號）。不符 → QUOTE_MODIFIED。
 * - expectedUpdatedAt：後台表單一定帶；MCP 只改表頭時選填（沒帶就不檢查），傳 items 時必填（MCP 工具層檢查，見 update_quote）。
 * - 每次寫入都把 updated_at 設成 new Date()（毫秒精度），回傳新的版本給呼叫端。
 *
 * ── 稽核（Q7）────────────────────────────────────────────
 * - 有實際變更才寫 activity_logs：action = 'quote.updated'、entity = quote，detail 見 QuoteUpdatedDetail。
 *   沒有任何變更回 { ok: true, changed: false }，不寫稽核、不動 updated_at。
 *
 * ── 失敗（violationType）────────────────────────────────
 * NOT_FOUND（報價單、客戶、網站、專案、方案範本、明細 id）、INVALID_QUOTE_STATUS、QUOTE_MODIFIED、
 * INVALID_ARGUMENT、INVALID_DATE_RANGE、SITE_CLIENT_MISMATCH、QUOTE_NO_TAKEN（含寫入時撞唯一索引 23505）。
 */

/** 可以編輯的報價單狀態 */
export const QUOTE_EDITABLE_STATUSES = ['draft', 'pending_approval'] as const

export type QuoteEditMode = 'general' | 'renewal'

/** 續約報價單鎖定、不能改的表頭欄位 */
export const RENEWAL_LOCKED_FIELDS = ['clientId', 'siteId', 'projectId', 'currency'] as const

/** 一列明細。數量、單價為字串（MCP 工具負責把數字轉字串） */
export type QuoteEditItemInput = {
  /** 既有明細的 id；新列不帶 */
  itemId?: string
  description: string
  specNote?: string
  quantity: string
  /** 留空 = 新列預設「式」、既有列維持原值 */
  unit?: string
  unitPrice: string
  /** 方案範本（只有新列有意義）：說明、單價、規格說明留空時帶入範本 */
  planId?: string
}

export type QuoteEditInput = {
  /** 樂觀鎖：開啟編輯時的 quoteVersion()。後台必帶，MCP 選填 */
  expectedUpdatedAt?: string

  title?: string
  clientId?: string
  siteId?: string
  projectId?: string
  quoteNo?: string
  issueDate?: string
  validUntil?: string
  currency?: string
  taxMode?: string
  deliveryMethod?: string
  paymentNote?: string
  /** 付款方式：undefined = 維持原值、null = 一次付清、陣列 = 分期 */
  paymentSchedule?: PaymentScheduleInput
  note?: string
  terms?: string

  /** undefined = 明細不動；有值 = 整份新清單（順序即排序） */
  items?: QuoteEditItemInput[]
}

/** 稽核 fields 用的欄位名稱（表頭欄位名稱，明細有變動時加 'items'） */
export type QuoteEditField = Exclude<keyof QuoteEditInput, 'expectedUpdatedAt'>

/**
 * activity_logs.detail（action = 'quote.updated'）。
 * 這些鍵都已加進 src/server/mcp/dto.ts 的 ACTIVITY_DETAIL_KEYS，MCP list_activity 會回傳；
 * 值只能是字串／數字／布林或其陣列。要留更多細節（前後快照物件）可以另外放，但不會回給 MCP。
 */
export type QuoteUpdatedDetail = {
  quoteNo: string
  fields: QuoteEditField[]
  totalBefore: string
  total: string
  itemsAdded: number
  itemsRemoved: number
  itemsChanged: number
  /** 因移除續約明細而放回待處理的服務 identifier */
  released: string[]
  revertedToDraft: boolean
}

export type QuoteEditResult = ActionState & {
  quoteId?: string
  quoteNo?: string
  status?: Quote['status']
  total?: string
  currency?: string
  /** 存檔後的新版本（quoteVersion），給前端／MCP 下一次編輯用 */
  updatedAt?: string
  /** false = 送出的內容和現值完全相同，沒有寫入 */
  changed?: boolean
  /** 原本是 pending_approval、這次退回草稿 */
  revertedToDraft?: boolean
  /** 被釋放的服務 identifier */
  releasedServices?: string[]
  /** 有被釋放的服務時涵蓋的網站（revalidate 用） */
  siteId?: string | null
  projectId?: string | null
  clientId?: string
}

/** 樂觀鎖版本字串 */
export function quoteVersion(updatedAt: Date): string {
  return updatedAt.toISOString()
}

/** 編輯模式：上傳的報價單回 null（不能編輯） */
export function quoteEditMode(q: {
  source: Quote['source']
  /** 明細中至少一列有 service_id */
  hasServiceItems: boolean
}): QuoteEditMode | null {
  if (q.source === 'uploaded') return null
  return q.hasServiceItems ? 'renewal' : 'general'
}

/** 報價單頁是否顯示「編輯」；服務層也用同一個判斷 */
export function isQuoteEditable(q: Pick<Quote, 'status' | 'source' | 'sentAt' | 'paidOn' | 'invoicedOn'>): boolean {
  return (
    q.source !== 'uploaded' &&
    (QUOTE_EDITABLE_STATUSES as readonly string[]).includes(q.status) &&
    !q.sentAt &&
    !q.paidOn &&
    !q.invoicedOn
  )
}

/**
 * 編輯報價單。規則見檔案開頭。
 * T1（服務層）實作；T2（後台 action）與 T3（MCP update_quote）只呼叫這個函式。
 */
export async function updateQuote(
  quoteId: string,
  input: QuoteEditInput,
  actor: string,
): Promise<QuoteEditResult> {
  if (!UUID.test(quoteId ?? '')) return fail('NOT_FOUND', '找不到這張報價單')
  input = normalizeInput(input)

  const planOf = new Map<string, PlanRow>()
  if (input.items?.some((i) => !i.itemId?.trim() && i.planId?.trim())) {
    const rows = await db
      .select({ id: plans.id, name: plans.name, specNote: plans.specNote, priceAmount: plans.priceAmount })
      .from(plans)
    for (const p of rows) planOf.set(p.id, p)
  }
  const config = await getSettings()

  let outcome: EditOutcome
  try {
    outcome = await db.transaction((tx) => applyEdit(tx, quoteId, input, planOf, config))
  } catch (error) {
    if (error instanceof EditFailure) return error.state
    // 檢查單號之後、寫入之前被別張單搶走
    if (isUniqueViolation(error)) return fail('QUOTE_NO_TAKEN', '單號剛好被另一張報價單使用，請換一個')
    throw error
  }

  if (outcome.audit) {
    await logActivity(actor, 'quote.updated', 'quote', quoteId, outcome.audit)
  }
  return outcome.result
}

/* ------------------------------------------------------------------ */
/* 內部                                                                 */
/* ------------------------------------------------------------------ */

/**
 * 所有文字欄位的換行統一成 \n。瀏覽器送出 textarea 是 \r\n，資料庫裡排程產生的是 \n；
 * 不統一的話原樣存檔也會被判定為有變更（等你確認的單被退回草稿、LINE 按鈕作廢）。
 */
function normalizeInput(input: QuoteEditInput): QuoteEditInput {
  const out: QuoteEditInput = { ...input }
  for (const key of Object.keys(out) as (keyof QuoteEditInput)[]) {
    const v = out[key]
    if (typeof v === 'string') (out as Record<string, unknown>)[key] = normalizeNewlines(v)
  }
  if (input.items) {
    out.items = input.items.map((i) => ({
      ...i,
      description: normalizeNewlines(i.description),
      specNote: normalizeNewlines(i.specNote),
    }))
  }
  return out
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type PlanRow = { id: string; name: string; specNote: string; priceAmount: string | null }
type EditOutcome = {
  result: QuoteEditResult
  audit?: QuoteUpdatedDetail & { changes: Record<string, { from: unknown; to: unknown }> }
}

/** 交易內的失敗：拋出讓交易回滾，外層轉成 ActionState */
class EditFailure extends Error {
  constructor(readonly state: ActionState) {
    super(state.error)
  }
}

function bail(...args: Parameters<typeof fail>): never {
  throw new EditFailure(fail(...args))
}

/** 存檔後的一列明細 */
type PlannedItem = {
  id?: string
  serviceId: string | null
  description: string
  specNote: string | null
  periodStart: string | null
  periodEnd: string | null
  quantity: string
  unit: string
  unitPrice: string
  amount: string
  cents: number
}

const qty = (v: string) => Number(v).toFixed(2)
const price = (v: string) => fromCents(toCents(v))
/** 付款方式比對用的字串（jsonb 會重排物件鍵的順序，所以逐欄取值，不直接 stringify） */
const scheduleKey = (v: { label: string; percent: number }[] | null) =>
  v === null ? 'single' : JSON.stringify(v.map((i) => [i.label, i.percent]))
/** 可清空的文字欄位：undefined = 維持原值、空白 = 清空 */
const textOr = (v: string | undefined, current: string | null) =>
  v === undefined ? current : v.trim() || null

async function applyEdit(
  tx: Tx,
  quoteId: string,
  input: QuoteEditInput,
  planOf: Map<string, PlanRow>,
  config: Awaited<ReturnType<typeof getSettings>>,
): Promise<EditOutcome> {
  /* ---------- 鎖住報價單，檢查狀態與版本 ---------- */
  // FOR UPDATE：與寄出、LINE 取消、另一個編輯互相排隊。寄出在搶佔（同樣 FOR UPDATE）之後才讀報價單與收件人，
  // 所以寄出的一定是存檔後的內容；LINE 路徑只收 pending_approval，被這裡退回草稿的單不會被寄出或取消
  const [quote] = await tx.select().from(quotes).where(eq(quotes.id, quoteId)).for('update')
  if (!quote) bail('NOT_FOUND', '找不到這張報價單')

  const existing = await tx
    .select()
    .from(quoteItems)
    .where(eq(quoteItems.quoteId, quoteId))
    .orderBy(asc(quoteItems.sortOrder), asc(quoteItems.id))

  const mode = quoteEditMode({ source: quote.source, hasServiceItems: existing.some((i) => i.serviceId) })
  if (!mode) bail('INVALID_QUOTE_STATUS', '上傳的 PDF 報價單不能編輯，打錯請刪除後重新上傳')
  if (!isQuoteEditable(quote)) {
    bail('INVALID_QUOTE_STATUS', '只有草稿或等你確認的報價單可以編輯；已寄出的請取消後重開')
  }
  if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== quoteVersion(quote.updatedAt)) {
    bail('QUOTE_MODIFIED', '這張報價單剛被改過，請重新整理後再編輯')
  }

  /* ---------- 表頭格式 ---------- */
  const quoteNoIn = input.quoteNo?.trim() || undefined
  if (quoteNoIn && !QUOTE_NO.test(quoteNoIn)) bail('INVALID_ARGUMENT', QUOTE_NO_MESSAGE)

  const issueIn = input.issueDate?.trim()
  if (issueIn && !isRealDate(issueIn)) bail('INVALID_ARGUMENT', '開立日期格式不正確')
  const validIn = input.validUntil?.trim()
  if (validIn && !isRealDate(validIn)) bail('INVALID_ARGUMENT', '有效期限格式不正確')
  const issueDate = issueIn || quote.issueDate
  const validUntil = validIn || quote.validUntil
  // 只改其中一個時也要和另一個的現值比
  if (validUntil < issueDate) bail('INVALID_DATE_RANGE', '有效期限不可早於開立日期')

  const taxModeIn = input.taxMode?.trim()
  if (taxModeIn && !TAX_MODES.includes(taxModeIn)) bail('INVALID_ARGUMENT', '稅別不正確')
  const taxMode = (taxModeIn || quote.taxMode) as TaxMode

  const currencyIn = input.currency?.trim().toUpperCase()
  if (currencyIn && !CURRENCY.test(currencyIn)) bail('INVALID_ARGUMENT', CURRENCY_MESSAGE)
  const currency = currencyIn || quote.currency

  let paymentSchedule = quote.paymentSchedule ?? null
  if (input.paymentSchedule !== undefined) {
    const checked = checkPaymentSchedule(input.paymentSchedule)
    if (!checked.ok) bail('INVALID_ARGUMENT', checked.error)
    paymentSchedule = checked.value
  }
  const scheduleChanged = scheduleKey(paymentSchedule) !== scheduleKey(quote.paymentSchedule ?? null)

  /* ---------- 客戶、網站、專案 ---------- */
  let clientId = quote.clientId
  let siteId = quote.siteId
  let projectId = quote.projectId

  if (mode === 'renewal') {
    const locked: string[] = []
    if (input.clientId?.trim() && input.clientId.trim() !== quote.clientId) locked.push('客戶')
    if (input.siteId !== undefined && (input.siteId.trim() || null) !== quote.siteId) locked.push('網站')
    if (input.projectId !== undefined && (input.projectId.trim() || null) !== quote.projectId) locked.push('專案')
    if (currency !== quote.currency) locked.push('幣別')
    if (locked.length > 0) {
      bail('INVALID_ARGUMENT', `續約報價單不能改${locked.join('、')}（續約項目綁定網站與售價幣別）`)
    }
  } else {
    const resolved = await resolveOwnership(tx, quote, input)
    clientId = resolved.clientId
    siteId = resolved.siteId
    projectId = resolved.projectId
  }

  let title = quote.projectName
  if (input.title !== undefined) {
    title = input.title.trim() || (await defaultTitle(tx, projectId, siteId))
    if (!title) bail('INVALID_ARGUMENT', '只掛客戶的報價單請填寫標題')
  }

  const quoteNo = quoteNoIn ?? quote.quoteNo
  if (quoteNo !== quote.quoteNo) {
    const taken = await tx.query.quotes.findFirst({
      where: and(eq(quotes.quoteNo, quoteNo), ne(quotes.id, quote.id)),
      columns: { id: true },
    })
    if (taken) bail('QUOTE_NO_TAKEN', `單號 ${quoteNo} 已經有報價單使用`)
  }

  /* ---------- 明細 ---------- */
  const serviceIds = existing.flatMap((i) => (i.serviceId ? [i.serviceId] : []))
  const serviceOf = new Map<string, Service>(
    serviceIds.length
      ? (await tx.select().from(services).where(inArray(services.id, serviceIds))).map((s) => [s.id, s])
      : [],
  )

  let planned: PlannedItem[]
  let removed: QuoteItem[] = []
  let itemsAdded = 0
  let itemsChanged = 0
  let reordered = false

  if (input.items === undefined) {
    planned = existing.map((i) => ({ ...i, cents: toCents(i.amount) }))
  } else {
    planned = planItems(input.items, existing, serviceOf, planOf)
    const keptIds = planned.flatMap((p) => (p.id ? [p.id] : []))
    const kept = new Set(keptIds)
    removed = existing.filter((i) => !kept.has(i.id))
    itemsAdded = planned.filter((p) => !p.id).length

    const before = new Map(existing.map((i) => [i.id, i]))
    itemsChanged = planned.filter((p) => {
      const prev = p.id ? before.get(p.id) : undefined
      return (
        prev !== undefined &&
        (prev.description !== p.description ||
          (prev.specNote ?? null) !== p.specNote ||
          qty(prev.quantity) !== p.quantity ||
          prev.unit !== p.unit ||
          price(prev.unitPrice) !== p.unitPrice ||
          price(prev.amount) !== p.amount ||
          prev.periodEnd !== p.periodEnd)
      )
    }).length
    // 只調整順序也算變更（保留列的相對順序和原本不同）
    const originalOrder = existing.filter((i) => kept.has(i.id)).map((i) => i.id)
    reordered = originalOrder.some((id, index) => id !== keptIds[index])

    if (mode === 'renewal' && !planned.some((p) => p.serviceId)) {
      bail('INVALID_ARGUMENT', '續約報價單至少要保留一個續約項目；整張不要的話請刪除報價單')
    }
  }
  const itemsTouched = itemsAdded > 0 || removed.length > 0 || itemsChanged > 0 || reordered

  const totals = computeTotals(
    planned.map((p) => p.cents),
    taxMode,
    quote.taxRate,
  )

  /* ---------- 錨點與匯款期限 ---------- */
  let paymentNote = textOr(input.paymentNote, quote.paymentNote)
  let anchorServiceId = quote.anchorServiceId
  let anchorDate = quote.anchorDate
  if (mode === 'renewal' && anchorServiceId && removed.some((r) => r.serviceId === anchorServiceId)) {
    const earliest = planned
      .flatMap((p) => (p.serviceId && serviceOf.has(p.serviceId) ? [serviceOf.get(p.serviceId)!] : []))
      .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))[0]
    if (earliest) {
      anchorServiceId = earliest.id
      anchorDate = earliest.expiresAt
    }
  }
  // 匯款期限還是系統依舊錨點產生的原文才跟著改；管理者改過的保留
  if (anchorDate && quote.anchorDate && anchorDate !== quote.anchorDate) {
    if (paymentNote === renewalPaymentNote(config, quote.anchorDate)) {
      paymentNote = renewalPaymentNote(config, anchorDate)
    }
  }

  /* ---------- 比對變更 ---------- */
  const next: Record<Exclude<QuoteEditField, 'items' | 'paymentSchedule'>, string | null> = {
    title,
    clientId,
    siteId,
    projectId,
    quoteNo,
    issueDate,
    validUntil,
    currency,
    taxMode,
    deliveryMethod: textOr(input.deliveryMethod, quote.deliveryMethod),
    paymentNote,
    note: textOr(input.note, quote.note),
    terms: textOr(input.terms, quote.terms),
  }
  const prev: typeof next = {
    title: quote.projectName,
    clientId: quote.clientId,
    siteId: quote.siteId,
    projectId: quote.projectId,
    quoteNo: quote.quoteNo,
    issueDate: quote.issueDate,
    validUntil: quote.validUntil,
    currency: quote.currency,
    taxMode: quote.taxMode,
    deliveryMethod: quote.deliveryMethod,
    paymentNote: quote.paymentNote,
    note: quote.note,
    terms: quote.terms,
  }
  const headerFields: Exclude<QuoteEditField, 'items'>[] = (Object.keys(next) as (keyof typeof next)[]).filter(
    (k) => next[k] !== prev[k],
  )
  if (scheduleChanged) headerFields.push('paymentSchedule')
  const fields: QuoteEditField[] = itemsTouched ? [...headerFields, 'items'] : headerFields

  const base: QuoteEditResult = {
    ok: true,
    quoteId: quote.id,
    quoteNo: quote.quoteNo,
    status: quote.status,
    total: quote.total,
    currency: quote.currency,
    updatedAt: quoteVersion(quote.updatedAt),
    changed: false,
    revertedToDraft: false,
    releasedServices: [],
    siteId: quote.siteId,
    projectId: quote.projectId,
    clientId: quote.clientId,
  }
  if (fields.length === 0) return { result: base }

  /* ---------- 寫入 ---------- */
  // 版本一定要往前走：同一毫秒內連續編輯（或測試凍結時鐘）時舊版本才會失效
  const now = new Date()
  const updatedAt = now.getTime() > quote.updatedAt.getTime() ? now : new Date(quote.updatedAt.getTime() + 1)
  const revertedToDraft = quote.status === 'pending_approval'

  await tx
    .update(quotes)
    .set({
      projectName: title,
      clientId,
      siteId,
      projectId,
      quoteNo,
      issueDate,
      validUntil,
      currency,
      taxMode,
      deliveryMethod: next.deliveryMethod,
      paymentNote,
      paymentSchedule,
      note: next.note,
      terms: next.terms,
      anchorServiceId,
      anchorDate,
      subtotal: totals.subtotal,
      taxAmount: totals.taxAmount,
      total: totals.total,
      updatedAt,
      ...(revertedToDraft ? { status: 'draft' as const, linePushedAt: null } : {}),
    })
    .where(eq(quotes.id, quote.id))

  if (input.items !== undefined) {
    if (removed.length > 0) {
      await tx.delete(quoteItems).where(inArray(quoteItems.id, removed.map((r) => r.id)))
    }
    for (const [sortOrder, p] of planned.entries()) {
      const values = {
        description: p.description,
        specNote: p.specNote,
        periodStart: p.periodStart,
        periodEnd: p.periodEnd,
        quantity: p.quantity,
        unit: p.unit,
        unitPrice: p.unitPrice,
        amount: p.amount,
        sortOrder,
      }
      if (p.id) await tx.update(quoteItems).set(values).where(eq(quoteItems.id, p.id))
      else await tx.insert(quoteItems).values({ ...values, quoteId: quote.id, serviceId: null })
    }
  }

  // 移除的續約明細：服務放回待處理（與刪除報價單同語意，Q3）
  const removedServiceIds = removed.flatMap((r) => (r.serviceId ? [r.serviceId] : []))
  const released = removedServiceIds.length
    ? await tx
        .update(services)
        .set({ currentQuoteId: null, renewalState: 'upcoming', updatedAt: new Date() })
        .where(and(inArray(services.id, removedServiceIds), eq(services.currentQuoteId, quote.id)))
        .returning({ identifier: services.identifier })
    : []

  // 等你確認 → 退回草稿：LINE 上的確認按鈕作廢（之後按會回「已處理過」），服務退回 drafted
  if (revertedToDraft) {
    await tx
      .update(approvals)
      .set({ usedAt: new Date(), action: 'reject' })
      .where(and(eq(approvals.quoteId, quote.id), isNull(approvals.usedAt)))
    await tx
      .update(services)
      .set({ renewalState: 'drafted', updatedAt: new Date() })
      .where(and(eq(services.currentQuoteId, quote.id), eq(services.renewalState, 'pending_approval')))
  }

  const releasedServices = released.map((r) => r.identifier)
  const changes: Record<string, { from: unknown; to: unknown }> = {}
  for (const k of headerFields) {
    changes[k] =
      k === 'paymentSchedule'
        ? { from: quote.paymentSchedule ?? null, to: paymentSchedule }
        : { from: prev[k], to: next[k] }
  }

  return {
    result: {
      ...base,
      quoteNo,
      status: revertedToDraft ? 'draft' : quote.status,
      total: totals.total,
      currency,
      updatedAt: quoteVersion(updatedAt),
      changed: true,
      revertedToDraft,
      releasedServices,
      siteId,
      projectId,
      clientId,
    },
    audit: {
      quoteNo,
      fields,
      totalBefore: quote.total,
      total: totals.total,
      itemsAdded,
      itemsRemoved: removed.length,
      itemsChanged,
      released: releasedServices,
      revertedToDraft,
      // 只留後台查（不在 MCP 白名單）
      changes,
    },
  }
}

/** 一般報價單的客戶／網站／專案（規則與 createGeneratedQuote 相同；可換客戶，Q9） */
async function resolveOwnership(
  tx: Tx,
  quote: Quote,
  input: QuoteEditInput,
): Promise<{ clientId: string; siteId: string | null; projectId: string | null }> {
  const clientId = input.clientId?.trim() || quote.clientId
  if (clientId !== quote.clientId) {
    const client = UUID.test(clientId)
      ? await tx.query.clients.findFirst({ where: eq(clients.id, clientId), columns: { id: true } })
      : undefined
    if (!client) bail('NOT_FOUND', '找不到這個客戶')
  }

  const projectId = input.projectId === undefined ? quote.projectId : input.projectId.trim() || null
  let project: { id: string; clientId: string; siteId: string | null } | undefined
  if (projectId) {
    project = UUID.test(projectId)
      ? await tx.query.projects.findFirst({
          where: eq(projects.id, projectId),
          columns: { id: true, clientId: true, siteId: true },
        })
      : undefined
    if (!project) bail('NOT_FOUND', '找不到這個專案')
    if (project.clientId !== clientId) bail('SITE_CLIENT_MISMATCH', '這個專案不屬於所選的客戶')
  }

  const siteExplicit = input.siteId !== undefined
  // 沒指定網站、專案又綁了網站：網站直接跟著專案（不檢查原本的網站）
  if (project?.siteId && !siteExplicit) {
    return { clientId, siteId: project.siteId, projectId }
  }

  const siteIn = siteExplicit ? input.siteId!.trim() || null : quote.siteId
  if (siteIn) {
    const site = UUID.test(siteIn)
      ? await tx.query.sites.findFirst({
          where: eq(sites.id, siteIn),
          columns: { id: true, clientId: true },
        })
      : undefined
    if (!site) bail('NOT_FOUND', '找不到這個網站')
    if (site.clientId !== clientId) bail('SITE_CLIENT_MISMATCH', '這個網站不屬於所選的客戶')
    if (project?.siteId && project.siteId !== site.id) {
      bail('INVALID_ARGUMENT', '所選網站與專案綁定的網站不同')
    }
  }
  // 掛專案時網站跟著專案走；專案沒綁網站才用所選的網站
  return { clientId, siteId: project?.siteId ?? siteIn, projectId }
}

/** 標題清空時的預設：專案名稱 → 網站名稱；只掛客戶回空字串 */
async function defaultTitle(tx: Tx, projectId: string | null, siteId: string | null): Promise<string> {
  if (projectId) {
    const p = await tx.query.projects.findFirst({ where: eq(projects.id, projectId), columns: { name: true } })
    if (p) return p.name
  }
  if (siteId) {
    const s = await tx.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { name: true } })
    if (s) return s.name
  }
  return ''
}

/** 把送來的整份明細轉成存檔用的列（驗證、方案帶入、續約期數與期間重算） */
function planItems(
  rows: QuoteEditItemInput[],
  existing: QuoteItem[],
  serviceOf: Map<string, Service>,
  planOf: Map<string, PlanRow>,
): PlannedItem[] {
  if (rows.length === 0) bail('INVALID_ARGUMENT', '請至少填一個報價項目')

  const existingById = new Map(existing.map((i) => [i.id, i]))
  const seen = new Set<string>()
  for (const row of rows) {
    const id = row.itemId?.trim()
    if (!id) continue
    if (!UUID.test(id) || !existingById.has(id)) bail('NOT_FOUND', '找不到這列報價明細（不屬於這張報價單）')
    if (seen.has(id)) bail('INVALID_ARGUMENT', '同一列明細不能出現兩次')
    seen.add(id)
  }

  return rows.map((row) => {
    const prev = row.itemId?.trim() ? existingById.get(row.itemId.trim()) : undefined

    let plan: PlanRow | undefined
    const planId = row.planId?.trim()
    if (!prev && planId) {
      plan = planOf.get(planId)
      if (!plan) bail('NOT_FOUND', '找不到這個方案範本')
    }

    // 方案範本只補空白欄位（同建立）；既有列沒傳規格說明 = 維持原值
    const filled = {
      description: row.description?.trim() ? row.description : (plan?.name ?? ''),
      specNote: prev
        ? row.specNote === undefined
          ? (prev.specNote ?? undefined)
          : row.specNote
        : row.specNote?.trim()
          ? row.specNote
          : (plan?.specNote ?? undefined),
      unitPrice: row.unitPrice?.trim() ? row.unitPrice : (plan?.priceAmount ?? ''),
      quantity: row.quantity?.trim() ? row.quantity : prev ? prev.quantity : '1',
      unit: row.unit?.trim() || prev?.unit || undefined,
    }
    const parsed = quoteItemSchema.safeParse(filled)
    if (!parsed.success) throw new EditFailure(formError(parsed.error))
    const data = parsed.data

    let specNote = data.specNote || null
    let periodStart = prev?.periodStart ?? null
    let periodEnd = prev?.periodEnd ?? null

    const service = prev?.serviceId ? serviceOf.get(prev.serviceId) : undefined
    if (prev?.serviceId) {
      const periods = Number(data.quantity)
      if (!Number.isInteger(periods) || periods < 1 || periods > MAX_RENEWAL_PERIODS) {
        bail('INVALID_ARGUMENT', `續約期數要是 1～${MAX_RENEWAL_PERIODS} 的整數`)
      }
      if (data.unit !== prev.unit) bail('INVALID_ARGUMENT', '續約項目的單位跟著計費週期，不能修改')
    }
    if (prev?.serviceId && service) {
      const periods = Number(data.quantity)
      // 期間以這張單原本的起日為準：開單後服務頁若改過到期日，起訖也不會對不上
      const computed = renewalPeriod(
        prev.periodStart ? { ...service, expiresAt: plusDays(prev.periodStart, -1) } : service,
        periods,
      )
      // 起日不變（排程用 service_id + period_start 判斷同一期是否取消過）；期數有變才重算迄日
      periodStart = prev.periodStart ?? computed.periodStart
      periodEnd = periods === Number(prev.quantity) && prev.periodEnd ? prev.periodEnd : computed.periodEnd
      // 「使用期間為 …」那行由系統重寫
      const label = `${SERVICE_TYPE_LABEL[service.type]}使用期間為`
      const line = `${label} ${formatPeriod(periodStart, periodEnd)}`
      const rest = (specNote ?? '')
        .split('\n')
        .filter((l) => !l.trim().startsWith(label))
        .join('\n')
        .trim()
      specNote = rest ? `${rest}\n${line}` : line
    }

    const cents = lineAmountCents(data.unitPrice, data.quantity)
    return {
      id: prev?.id,
      serviceId: prev?.serviceId ?? null,
      description: data.description,
      specNote,
      periodStart,
      periodEnd,
      quantity: qty(data.quantity),
      unit: data.unit,
      unitPrice: price(data.unitPrice),
      amount: fromCents(cents),
      cents,
    }
  })
}
