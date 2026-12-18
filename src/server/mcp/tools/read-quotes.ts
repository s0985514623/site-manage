import { and, asc, eq, gte, lte, type SQL } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { quoteAttachments, quoteItems, quotes } from '@/db/schema'
import { periodStartOf } from '@/lib/invoice'
import { today } from '@/lib/dates'
import { isQuoteSettled, type QuoteDisplayStatus } from '@/lib/quote-display'
import { listQuoteVoids, listTrackPeriods, periodSummary } from '@/server/invoices'
import { iso, quoteAdminUrl } from '../dto'
import { DATE_SHAPE, idShape, isUuid, notFound, pageShape, paginate, requireId } from '../read/common'
import { quoteSummaries, type QuoteSummary } from '../read/quote-query'
import { ToolError } from '../result'
import { defineTool } from '../registry'

/** 線 R：報價單（含收款、發票）、發票期別 */

const DISPLAY_STATUSES = [
  'draft',
  'pending_approval',
  'sent',
  'accepted',
  'completed',
  'rejected',
  'cancelled',
  'expired',
] as const satisfies readonly QuoteDisplayStatus[]

/** 與報價單列表頁相同的篩選規則 */
function matchStatus(q: QuoteSummary, status: (typeof DISPLAY_STATUSES)[number] | 'open' | 'all') {
  if (status === 'all') return true
  if (status === 'open') return !isQuoteSettled(q.status)
  return q.status === status
}

function matchInvoice(q: QuoteSummary, invoice: 'pending' | 'unpaid' | 'invoiced') {
  if (invoice === 'pending') return Boolean(q.paidOn) && !q.invoicedOn
  if (invoice === 'invoiced') return Boolean(q.invoicedOn)
  // 先開發票再請款：發票已開、還沒收款（已取消等關閉狀態不算）
  return Boolean(q.invoicedOn) && !q.paidOn && (q.status === 'sent' || q.status === 'accepted')
}

export const readQuoteTools = [
  defineTool({
    name: 'list_quotes',
    access: 'read',
    description:
      '列出報價單（新到舊、分頁）：單號、標題、顯示狀態、開立日、有效期限、合計、幣別、客戶／網站／專案、收款（paidOn、paidAmount）、發票（invoicedOn、invoiceNo）。' +
      'status 預設 open（未完成：排除已完成與拒絕／取消／逾期，同報價單列表頁預設）；all = 全部；' +
      'completed = 已同意＋已收款＋已開發票（推導狀態）。' +
      'payment：paid 已收款／unpaid 未收款；invoice：pending 已收款未開發票／unpaid 已開發票未收款／invoiced 已開發票。' +
      '指定 payment 或 invoice 而沒指定 status 時，status 視為 all。',
    inputSchema: {
      status: z.enum([...DISPLAY_STATUSES, 'open', 'all']).optional(),
      clientId: idShape('客戶').optional(),
      siteId: idShape('網站').optional(),
      projectId: idShape('專案').optional(),
      payment: z.enum(['paid', 'unpaid']).optional(),
      invoice: z.enum(['pending', 'unpaid', 'invoiced']).optional(),
      issuedFrom: DATE_SHAPE.optional().describe('開立日起（含），YYYY-MM-DD'),
      issuedTo: DATE_SHAPE.optional().describe('開立日迄（含），YYYY-MM-DD'),
      ...pageShape,
    },
    handler: async (args) => {
      const conditions: SQL[] = []
      if (args.clientId !== undefined) conditions.push(eq(quotes.clientId, requireId(args.clientId, '客戶')))
      if (args.siteId !== undefined) conditions.push(eq(quotes.siteId, requireId(args.siteId, '網站')))
      if (args.projectId !== undefined) conditions.push(eq(quotes.projectId, requireId(args.projectId, '專案')))
      if (args.issuedFrom) conditions.push(gte(quotes.issueDate, args.issuedFrom))
      if (args.issuedTo) conditions.push(lte(quotes.issueDate, args.issuedTo))
      const rows = await quoteSummaries(conditions.length ? and(...conditions) : undefined)

      const status = args.status ?? (args.payment || args.invoice ? 'all' : 'open')
      const filtered = rows.filter(
        (q) =>
          matchStatus(q, status) &&
          (!args.payment || (args.payment === 'paid') === Boolean(q.paidOn)) &&
          (!args.invoice || matchInvoice(q, args.invoice)),
      )
      return paginate(filtered, args)
    },
  }),

  defineTool({
    name: 'get_quote',
    access: 'read',
    description:
      '報價單詳情（quoteId 或 quoteNo 擇一）：表頭全部欄位、明細、寄送紀錄（sentTo）、收款、發票、作廢紀錄、附件清單（只有檔名與大小）、後台網址。' +
      '上傳的報價單 source = uploaded，沒有明細，file 只有檔名與大小。檔案內容不回傳。',
    inputSchema: {
      quoteId: idShape('報價單').optional(),
      quoteNo: z.string().optional().describe('報價單號，例如 261118 或 261118-2'),
    },
    handler: async (args) => {
      if ((args.quoteId === undefined) === (args.quoteNo === undefined)) {
        throw new ToolError('quoteId 與 quoteNo 必須擇一', 'INVALID_ARGUMENT')
      }
      if (args.quoteId !== undefined && !isUuid(args.quoteId)) notFound('報價單')
      const where =
        args.quoteId !== undefined ? eq(quotes.id, args.quoteId) : eq(quotes.quoteNo, args.quoteNo!.trim())
      const q = await db.query.quotes.findFirst({
        where,
        columns: {
          id: true,
          deliveryMethod: true,
          paymentNote: true,
          paymentSchedule: true,
          anchorDate: true,
          taxMode: true,
          taxRate: true,
          subtotal: true,
          taxAmount: true,
          note: true,
          terms: true,
          linePushedAt: true,
          approvedAt: true,
          sentAt: true,
          sentTo: true,
          acceptedAt: true,
          createdAt: true,
          updatedAt: true,
        },
        with: {
          items: {
            columns: {
              id: true,
              serviceId: true,
              description: true,
              specNote: true,
              periodStart: true,
              periodEnd: true,
              quantity: true,
              unit: true,
              unitPrice: true,
              amount: true,
            },
            orderBy: [asc(quoteItems.sortOrder), asc(quoteItems.createdAt)],
          },
          attachments: {
            columns: { id: true, kind: true, filename: true, contentType: true, sizeBytes: true, signedOn: true, note: true, uploadedBy: true, createdAt: true },
            orderBy: [asc(quoteAttachments.createdAt)],
          },
          file: { columns: { filename: true, contentType: true, sizeBytes: true, uploadedBy: true, createdAt: true } },
        },
      })
      if (!q) notFound('報價單')

      const [[summary], voids] = await Promise.all([quoteSummaries(eq(quotes.id, q.id), 1), listQuoteVoids(q.id)])
      return {
        ...summary,
        deliveryMethod: q.deliveryMethod,
        paymentNote: q.paymentNote,
        // null = 一次付清；陣列 = 分期（名稱＋百分比）
        paymentSchedule: q.paymentSchedule ?? null,
        anchorDate: q.anchorDate,
        taxMode: q.taxMode,
        taxRate: q.taxRate,
        subtotal: q.subtotal,
        taxAmount: q.taxAmount,
        note: q.note,
        terms: q.terms,
        linePushedAt: iso(q.linePushedAt),
        approvedAt: iso(q.approvedAt),
        sentAt: iso(q.sentAt),
        sentTo: q.sentTo ?? [],
        acceptedAt: iso(q.acceptedAt),
        createdAt: iso(q.createdAt),
        updatedAt: iso(q.updatedAt),
        items: q.items.map((i) => ({
          id: i.id,
          serviceId: i.serviceId,
          description: i.description,
          specNote: i.specNote,
          periodStart: i.periodStart,
          periodEnd: i.periodEnd,
          quantity: i.quantity,
          unit: i.unit,
          unitPrice: i.unitPrice,
          amount: i.amount,
        })),
        file: q.file
          ? {
              filename: q.file.filename,
              contentType: q.file.contentType,
              sizeBytes: q.file.sizeBytes,
              uploadedBy: q.file.uploadedBy,
              uploadedAt: iso(q.file.createdAt),
            }
          : null,
        attachments: q.attachments.map((a) => ({
          id: a.id,
          kind: a.kind,
          filename: a.filename,
          contentType: a.contentType,
          sizeBytes: a.sizeBytes,
          signedOn: a.signedOn,
          note: a.note,
          uploadedBy: a.uploadedBy,
          uploadedAt: iso(a.createdAt),
        })),
        invoiceVoids: voids.map((v) => ({
          invoiceNo: v.invoiceNo,
          periodStart: v.periodStart,
          invoicedOn: v.invoicedOn,
          voidedOn: v.voidedOn,
          reason: v.reason,
          actor: v.actor,
        })),
        adminUrl: quoteAdminUrl(q.id),
      }
    },
  }),

  defineTool({
    name: 'get_invoice_period',
    access: 'read',
    description:
      '發票期別（兩個月一期，periodStart = 單月 1 日，例如 2026-11-01 = 11–12 月）：字軌、已用與空白未使用號碼、該期登記的發票、作廢號碼。' +
      'periodStart 預設本期（台北今天）。availablePeriods 列出有登記字軌的期別。',
    inputSchema: {
      periodStart: DATE_SHAPE.optional().describe('期別第一天（單月 1 日），YYYY-MM-DD'),
    },
    handler: async (args) => {
      const periodStart = args.periodStart ?? periodStartOf(today())
      if (periodStartOf(periodStart) !== periodStart) {
        throw new ToolError('期別必須是單月 1 日，例如 2026-11-01', 'INVALID_ARGUMENT')
      }
      const [summary, availablePeriods] = await Promise.all([periodSummary(periodStart), listTrackPeriods()])
      return {
        periodStart: summary.periodStart,
        availablePeriods,
        tracks: summary.tracks.map((t) => ({
          prefix: t.prefix,
          startNo: t.startNo,
          endNo: t.endNo,
          total: t.total,
          used: t.used,
          unused: t.unused.map((r) => ({ prefix: r.prefix, from: r.from, to: r.to })),
          note: t.note,
        })),
        invoices: summary.invoices.map((i) => ({
          quoteId: i.quoteId,
          quoteNo: i.quoteNo,
          invoiceNo: i.invoiceNo,
          invoicedOn: i.invoicedOn,
          clientName: i.clientName,
        })),
        voids: summary.voids.map((v) => ({
          invoiceNo: v.invoiceNo,
          invoicedOn: v.invoicedOn,
          voidedOn: v.voidedOn,
          reason: v.reason,
          quoteNo: v.quoteNo,
          clientName: v.clientName,
          amount: v.amount,
        })),
        unusedCount: summary.unusedCount,
      }
    },
  }),
]
