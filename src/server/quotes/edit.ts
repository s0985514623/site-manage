import type { Quote } from '@/db/schema'
import type { ActionState } from '@/server/actions/helpers'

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
 * - expectedUpdatedAt：後台表單一定帶；MCP 選填（沒帶就不檢查）。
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
  void quoteId
  void input
  void actor
  throw new Error('updateQuote 尚未實作（T1）')
}
