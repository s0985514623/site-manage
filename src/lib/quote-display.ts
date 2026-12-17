/**
 * 報價單的「對象名稱」：續約報價用網站名稱，專案報價（可能沒綁網站）用專案名稱。
 *
 * 報價單的 site_id 從第 1 階段起可以是空的。所有要把「哪個網站」印出來的地方
 * （PDF、信件主旨、LINE 確認訊息、列表）都透過這裡取名稱，不直接讀 quote.site.name。
 */

type QuoteLike = {
  projectId?: string | null
  projectName?: string | null
  site?: { name: string } | null
  project?: { name: string } | null
}

export function quoteSubjectName(quote: QuoteLike): string {
  return quote.site?.name ?? quote.project?.name ?? quote.projectName ?? ''
}

/**
 * 續約報價：綁網站、不是專案報價，而且是由到期項目產生（有錨點）或上傳在網站底下。
 *
 * 專案報價、手動建立的報價單（沒有錨點）都是 false，信件與 PDF 檔名不寫「續約」。
 */
export function isRenewalQuote(quote: {
  projectId?: string | null
  siteId?: string | null
  anchorDate?: string | null
  source?: string | null
}): boolean {
  if (quote.projectId || !quote.siteId) return false
  return Boolean(quote.anchorDate) || quote.source === 'uploaded'
}

/** 顯示用狀態：資料庫狀態之外，多一個推導出來的「已完成」 */
export type QuoteDisplayStatus =
  | 'draft'
  | 'pending_approval'
  | 'sent'
  | 'accepted'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'expired'

export const QUOTE_DISPLAY_LABEL: Record<QuoteDisplayStatus, string> = {
  draft: '草稿',
  pending_approval: '等你確認',
  sent: '已寄出',
  accepted: '已同意',
  completed: '已完成',
  rejected: '客戶拒絕',
  cancelled: '已取消',
  expired: '已逾期',
}

export const QUOTE_DISPLAY_TONE = {
  draft: 'neutral',
  pending_approval: 'warning',
  sent: 'accent',
  accepted: 'safe',
  completed: 'neutral',
  rejected: 'overdue',
  cancelled: 'neutral',
  expired: 'overdue',
} as const

/**
 * 已同意＋已收款＋已開發票 = 已完成。不另存狀態欄位：三個條件任一被清掉
 * （例如清除發票紀錄）就自動回到「已同意」，不會有資料不一致。
 */
export function displayQuoteStatus(q: {
  status: string
  paidOn: string | null
  invoicedOn: string | null
}): QuoteDisplayStatus {
  if (q.status === 'accepted' && q.paidOn && q.invoicedOn) return 'completed'
  return q.status as QuoteDisplayStatus
}

/** 不用再處理的單：已完成，或已結束（拒絕、取消、逾期） */
export function isQuoteSettled(status: QuoteDisplayStatus): boolean {
  return status === 'completed' || status === 'rejected' || status === 'cancelled' || status === 'expired'
}
