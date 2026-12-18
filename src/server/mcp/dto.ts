import type { MailCheckItem } from '@/db/schema'
import { env } from '@/lib/env'
import {
  displayQuoteStatus,
  QUOTE_DISPLAY_LABEL,
  quoteSubjectName,
  type QuoteDisplayStatus,
} from '@/lib/quote-display'

/**
 * MCP 讀取工具的回傳格式：逐欄 allowlist。
 *
 * 每個 to*() 只複製列出的欄位，不用展開（...row），所以就算查詢多帶了欄位
 * （例如 getSiteDetail 會帶出帳密密文、EPP Code），也不會跑到回傳裡。
 *
 * 永不回傳：credentials.secret_*、services.auth_code_encrypted、任何權杖雜湊、
 * oauth_tokens、approvals、所有檔案本體（bytea）、公司銀行帳號。
 */

/* ---------------------------- 共用小片段 ---------------------------- */

export type Ref = { id: string; name: string }

export function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null
}

/* ---------------------------- 客戶 / 聯絡人 ---------------------------- */

export type ContactRow = {
  id: string
  clientId: string
  name: string
  role: string
  email: string | null
  phone: string | null
  isPrimary: boolean
  receiveQuotes: boolean
  note: string | null
}

export function toContact(c: ContactRow) {
  return {
    id: c.id,
    clientId: c.clientId,
    name: c.name,
    role: c.role,
    email: c.email,
    phone: c.phone,
    isPrimary: c.isPrimary,
    receiveQuotes: c.receiveQuotes,
    note: c.note,
  }
}

/* ---------------------------- 網站 ---------------------------- */

export type LoginRow = { label: string; url: string | null; username: string | null }

/** 登入入口：只有用途、網址、帳號。密碼（連密文）永遠不給 */
export function toLogin(c: LoginRow) {
  return { label: c.label, url: c.url, username: c.username }
}

export type SiteRow = {
  id: string
  name: string
  clientId: string
  primaryUrl: string | null
  stagingUrl: string | null
  sftpHost: string | null
  sftpPort: number | null
  sftpUser: string | null
  cmsType: string | null
  status: 'building' | 'live' | 'paused' | 'closed'
  dnsNote: string | null
  monitorEnabled: boolean
  lastUptimeOk: boolean | null
  consecutiveFailures: number
}

export type SiteServiceRow = {
  type: string
  identifier: string
  provider: string | null
  providerAccount: string | null
  status: string
  expiresAt: string
  credentials: LoginRow[]
}

/**
 * 網站摘要。欄位名稱與值和 GET /api/agent/sites 的 AgentSite 相同（涵蓋原端點，Q10），
 * 再多帶 clientId 與最近到期日。
 */
export function toSiteSummary(site: SiteRow, clientName: string, services: SiteServiceRow[]) {
  const activeExpiries = services.filter((s) => s.status === 'active').map((s) => s.expiresAt).sort()
  return {
    id: site.id,
    name: site.name,
    clientId: site.clientId,
    client: clientName,
    status: site.status,
    url: site.primaryUrl,
    stagingUrl: site.stagingUrl,
    sftp: site.sftpHost
      ? { host: site.sftpHost, port: site.sftpPort, username: site.sftpUser }
      : null,
    cms: site.cmsType,
    dnsNote: site.dnsNote,
    hosting: services
      .filter((s) => s.type === 'hosting' && s.status === 'active')
      .map((s) => ({ name: s.identifier, provider: s.provider, account: s.providerAccount })),
    logins: services.flatMap((s) => s.credentials.map(toLogin)),
    monitor: {
      enabled: site.monitorEnabled,
      up: site.lastUptimeOk,
      consecutiveFailures: site.consecutiveFailures,
    },
    nextExpiresAt: activeExpiries[0] ?? null,
  }
}

/* ---------------------------- 服務項目 ---------------------------- */

/** 服務項目查詢要選的欄位（刻意不含 authCodeEncrypted） */
export const SERVICE_COLUMNS = {
  id: true,
  siteId: true,
  type: true,
  identifier: true,
  provider: true,
  providerAccount: true,
  detectHost: true,
  mailbox: true,
  planId: true,
  specNote: true,
  isOurs: true,
  startedAt: true,
  expiresAt: true,
  billingCycle: true,
  autoRenew: true,
  costAmount: true,
  priceAmount: true,
  currency: true,
  status: true,
  renewalState: true,
  currentQuoteId: true,
  detectedExpiresAt: true,
  detectSource: true,
  detectError: true,
  sourceProjectId: true,
  note: true,
} as const

export type ServiceRow = {
  id: string
  siteId: string
  type: string
  identifier: string
  provider: string | null
  providerAccount: string | null
  detectHost: string | null
  mailbox: string | null
  planId: string | null
  specNote: string | null
  isOurs: boolean
  startedAt: string | null
  expiresAt: string
  billingCycle: string
  autoRenew: boolean
  costAmount: string | null
  priceAmount: string | null
  currency: string
  status: string
  renewalState: string
  currentQuoteId: string | null
  detectedExpiresAt: string | null
  detectSource: string | null
  detectError: string | null
  sourceProjectId: string | null
  note: string | null
}

export function toService(s: ServiceRow) {
  return {
    id: s.id,
    siteId: s.siteId,
    type: s.type,
    identifier: s.identifier,
    provider: s.provider,
    providerAccount: s.providerAccount,
    detectHost: s.detectHost,
    mailbox: s.mailbox,
    planId: s.planId,
    specNote: s.specNote,
    isOurs: s.isOurs,
    startedAt: s.startedAt,
    expiresAt: s.expiresAt,
    billingCycle: s.billingCycle,
    autoRenew: s.autoRenew,
    costAmount: s.costAmount,
    priceAmount: s.priceAmount,
    currency: s.currency,
    status: s.status,
    renewalState: s.renewalState,
    currentQuoteId: s.currentQuoteId,
    detectedExpiresAt: s.detectedExpiresAt,
    detectSource: s.detectSource,
    detectError: s.detectError,
    sourceProjectId: s.sourceProjectId,
    note: s.note,
  }
}

export type MailCheckRow = {
  checkedAt: Date
  domain: string
  mailbox: string
  status: string
  results: MailCheckItem[]
}

export function toMailCheck(m: MailCheckRow) {
  return {
    checkedAt: iso(m.checkedAt),
    domain: m.domain,
    mailbox: m.mailbox,
    status: m.status,
    results: m.results.map((r) => ({
      key: r.key,
      group: r.group,
      label: r.label,
      status: r.status,
      detail: r.detail,
    })),
  }
}

/* ---------------------------- 專案 / 里程碑 ---------------------------- */

export type MilestoneRow = {
  id: string
  name: string
  startOn: string | null
  dueOn: string
  completedAt: Date | null
}

export function toMilestone(m: MilestoneRow) {
  return {
    id: m.id,
    name: m.name,
    startOn: m.startOn,
    dueOn: m.dueOn,
    done: m.completedAt !== null,
    completedAt: iso(m.completedAt),
  }
}

/* ---------------------------- 近況 ---------------------------- */

export type UpdateRow = {
  id: string
  projectId: string | null
  siteId: string | null
  body: string
  createdBy: string
  createdAt: Date
  images: { filename: string; contentType: string; sizeBytes: number }[]
}

/** 圖片只回檔名、類型、大小，不回本體 */
export function toUpdate(u: UpdateRow) {
  return {
    id: u.id,
    projectId: u.projectId,
    siteId: u.siteId,
    body: u.body,
    createdBy: u.createdBy,
    createdAt: iso(u.createdAt),
    images: u.images.map((i) => ({ filename: i.filename, contentType: i.contentType, sizeBytes: i.sizeBytes })),
  }
}

/* ---------------------------- 報價單 ---------------------------- */

export type QuoteSummaryRow = {
  id: string
  quoteNo: string
  status: string
  source: string
  projectName: string | null
  issueDate: string
  validUntil: string
  total: string
  currency: string
  clientId: string
  clientName: string
  siteId: string | null
  siteName: string | null
  projectId: string | null
  projectTitle: string | null
  paidOn: string | null
  paidAmount: string | null
  invoicedOn: string | null
  invoiceNo: string | null
}

export function quoteAdminUrl(id: string): string {
  return `${env.APP_URL.replace(/\/$/, '')}/quotes/${id}`
}

export function toQuoteSummary(q: QuoteSummaryRow) {
  const status: QuoteDisplayStatus = displayQuoteStatus(q)
  return {
    id: q.id,
    quoteNo: q.quoteNo,
    title: quoteSubjectName({
      site: q.siteName ? { name: q.siteName } : null,
      project: q.projectTitle ? { name: q.projectTitle } : null,
      projectName: q.projectName,
    }),
    status,
    statusLabel: QUOTE_DISPLAY_LABEL[status],
    source: q.source,
    issueDate: q.issueDate,
    validUntil: q.validUntil,
    total: q.total,
    currency: q.currency,
    client: { id: q.clientId, name: q.clientName },
    site: q.siteId ? { id: q.siteId, name: q.siteName ?? '' } : null,
    project: q.projectId ? { id: q.projectId, name: q.projectTitle ?? '' } : null,
    paidOn: q.paidOn,
    paidAmount: q.paidAmount,
    invoicedOn: q.invoicedOn,
    invoiceNo: q.invoiceNo,
  }
}

/* ---------------------------- 稽核 ---------------------------- */

export type ActivityRow = {
  id: string
  actor: string
  action: string
  entityType: string | null
  entityId: string | null
  detail: unknown
  createdAt: Date
}

/**
 * 稽核 detail 只回白名單欄位，值只收字串／數字／布林／null（或它們的陣列）。
 * 刻意不收：gcal.* 整筆 detail（日曆 ID）、error／errors（原始錯誤文字）、寄信失敗的 reason。
 * 之後誰在 logActivity 多記了新欄位，不加進這裡就不會經 MCP 回給 AI。
 */
const ACTIVITY_DETAIL_KEYS = new Set([
  'advanced', 'alreadySent', 'apiToken', 'broken', 'bytes', 'checked', 'client', 'clientId',
  'conflicts', 'count', 'created', 'cycle', 'days', 'down', 'enabled', 'endNo', 'expiresAt',
  'failed', 'filename', 'from', 'identifier', 'images', 'invoiceNo', 'invoicedOn', 'kind', 'label',
  'mode', 'name', 'noticeCount', 'ok', 'paidAmount', 'paidOn', 'periodStart', 'prefix', 'projectId',
  'pushed', 'quoteNo', 'quoteTriggerDays', 'quoteWindowDays', 'reason', 'reauthRequired',
  'recipients', 'recovered', 'removed', 'scope', 'secretChanged', 'siteId', 'sizeBytes', 'source',
  'startNo', 'status', 'synced', 'to', 'tool', 'total', 'type', 'updateId', 'voidedOn',
  // quote.updated（src/server/quotes/edit.ts 的 QuoteUpdatedDetail）
  'fields', 'totalBefore', 'itemsAdded', 'itemsRemoved', 'itemsChanged', 'released', 'revertedToDraft',
])

type DetailValue = string | number | boolean | null | (string | number | boolean | null)[]

function isPrimitive(v: unknown): v is string | number | boolean | null {
  return v === null || ['string', 'number', 'boolean'].includes(typeof v)
}

export function safeActivityDetail(action: string, detail: unknown): Record<string, DetailValue> | null {
  if (action.startsWith('gcal.')) return null
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null
  const out: Record<string, DetailValue> = {}
  for (const [key, value] of Object.entries(detail)) {
    if (!ACTIVITY_DETAIL_KEYS.has(key)) continue
    if (key === 'reason' && action === 'quote.send_failed') continue
    if (isPrimitive(value)) out[key] = value
    else if (Array.isArray(value) && value.every(isPrimitive)) out[key] = value
  }
  return Object.keys(out).length ? out : null
}

export function toActivity(a: ActivityRow) {
  return {
    id: a.id,
    actor: a.actor,
    action: a.action,
    entityType: a.entityType,
    entityId: a.entityId,
    detail: safeActivityDetail(a.action, a.detail),
    createdAt: iso(a.createdAt),
  }
}
