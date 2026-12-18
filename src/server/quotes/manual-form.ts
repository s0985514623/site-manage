import type { QuoteEditInput, QuoteEditItemInput } from './edit'
import { normalizeNewlines, type PaymentScheduleInput } from './validation'
import type { ManualQuoteInput, ManualQuoteItemInput } from './manual'

/**
 * 付款方式欄位（建立與編輯共用）：
 * - `paymentMode`：'single' = 一次付清、'installments' = 分期
 * - 分期時每期一組 `installmentLabel`、`installmentPercent`，依序對齊；名稱與百分比都空白的列略過
 *
 * 表單沒有 paymentMode 欄位 → undefined（編輯時 = 維持原值、建立時 = 一次付清）。
 */
export function parsePaymentScheduleForm(formData: FormData): PaymentScheduleInput | undefined {
  if (!formData.has('paymentMode')) return undefined
  if (formData.get('paymentMode') !== 'installments') return null
  const column = (key: string) => formData.getAll(key).map((v) => (typeof v === 'string' ? v : ''))
  const labels = column('installmentLabel')
  const percents = column('installmentPercent')
  return labels
    .map((label, i) => ({ label, percent: percents[i] ?? '' }))
    .filter((r) => r.label.trim() || r.percent.trim())
}

/**
 * 把「新增報價單」表單的 FormData 轉成 createManualQuote 的輸入。
 *
 * 明細是同名欄位的多列（description、specNote、quantity、unit、unitPrice、planId 各一組），
 * 依序對齊；說明、規格說明、單價、方案範本都空白的列視為空列略過
 * （數量與單位有預設值，不算有填）。
 */
export function parseManualQuoteForm(formData: FormData): ManualQuoteInput {
  const read = (key: string) => {
    const v = formData.get(key)
    return typeof v === 'string' ? normalizeNewlines(v) : ''
  }
  const column = (key: string) => formData.getAll(key).map((v) => (typeof v === 'string' ? normalizeNewlines(v) : ''))

  const descriptions = column('description')
  const specNotes = column('specNote')
  const quantities = column('quantity')
  const units = column('unit')
  const unitPrices = column('unitPrice')
  const planIds = column('planId')

  const items: ManualQuoteItemInput[] = descriptions
    .map((description, i) => ({
      description,
      specNote: specNotes[i] ?? '',
      quantity: quantities[i] ?? '',
      unit: units[i] ?? '',
      unitPrice: unitPrices[i] ?? '',
      planId: planIds[i] ?? '',
    }))
    .filter((r) => r.description.trim() || r.specNote.trim() || r.unitPrice.trim() || r.planId)

  return {
    clientId: read('clientId'),
    siteId: read('siteId'),
    projectId: read('projectId'),
    title: read('title'),
    deliveryMethod: read('deliveryMethod'),
    paymentNote: read('paymentNote'),
    paymentSchedule: parsePaymentScheduleForm(formData),
    quoteNo: read('quoteNo'),
    issueDate: read('issueDate'),
    validUntil: read('validUntil'),
    taxMode: read('taxMode'),
    currency: read('currency'),
    note: read('note'),
    // 表單一定有條款欄位（預填設定值）；清空 = 不印條款
    terms: formData.has('terms') ? read('terms') : undefined,
    items,
  }
}

/**
 * 「編輯報價單」表單（/quotes/[id]/edit）的 FormData → updateQuote 的輸入。
 *
 * 欄位名稱沿用建立表單，另外多：
 * - `expectedUpdatedAt`（hidden）：開啟編輯時的 quoteVersion()
 * - 明細每列多一個 `itemId`（hidden，新列留空），和 description 等欄位依序對齊
 *
 * 表單上沒有出現的欄位不放進結果（= 維持原值）：續約報價單的客戶／網站／專案／幣別是唯讀文字，不送出。
 * 明細：表單一定送出整份明細，所以 items 一定有值；全空白、又沒有 itemId 的列略過。
 */
export function parseQuoteEditForm(formData: FormData): QuoteEditInput {
  const optional = (key: string): string | undefined => {
    if (!formData.has(key)) return undefined
    const v = formData.get(key)
    return typeof v === 'string' ? normalizeNewlines(v) : ''
  }
  const column = (key: string) => formData.getAll(key).map((v) => (typeof v === 'string' ? normalizeNewlines(v) : ''))

  const itemIds = column('itemId')
  const descriptions = column('description')
  const specNotes = column('specNote')
  const quantities = column('quantity')
  const units = column('unit')
  const unitPrices = column('unitPrice')
  const planIds = column('planId')

  const items: QuoteEditItemInput[] = descriptions
    .map((description, i) => ({
      itemId: itemIds[i] || undefined,
      description,
      specNote: specNotes[i] ?? '',
      quantity: quantities[i] ?? '',
      unit: units[i] ?? '',
      unitPrice: unitPrices[i] ?? '',
      planId: planIds[i] || undefined,
    }))
    .filter((r) => r.itemId || r.description.trim() || r.specNote.trim() || r.unitPrice.trim() || r.planId)

  return {
    expectedUpdatedAt: optional('expectedUpdatedAt'),
    title: optional('title'),
    clientId: optional('clientId'),
    siteId: optional('siteId'),
    projectId: optional('projectId'),
    quoteNo: optional('quoteNo'),
    issueDate: optional('issueDate'),
    validUntil: optional('validUntil'),
    currency: optional('currency'),
    taxMode: optional('taxMode'),
    deliveryMethod: optional('deliveryMethod'),
    paymentNote: optional('paymentNote'),
    paymentSchedule: parsePaymentScheduleForm(formData),
    note: optional('note'),
    terms: optional('terms'),
    items,
  }
}
