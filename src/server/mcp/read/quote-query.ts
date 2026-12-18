import { desc, eq, type SQL } from 'drizzle-orm'

import { db } from '@/db'
import { clients, projects, quotes, sites } from '@/db/schema'
import { toQuoteSummary } from '../dto'

/** 報價單摘要查詢（列表、客戶／專案詳情、搜尋共用），新到舊 */
export async function quoteSummaries(where?: SQL, limit?: number) {
  const q = db
    .select({
      id: quotes.id,
      quoteNo: quotes.quoteNo,
      status: quotes.status,
      source: quotes.source,
      projectName: quotes.projectName,
      issueDate: quotes.issueDate,
      validUntil: quotes.validUntil,
      total: quotes.total,
      currency: quotes.currency,
      clientId: clients.id,
      clientName: clients.name,
      siteId: sites.id,
      siteName: sites.name,
      projectId: projects.id,
      projectTitle: projects.name,
      paidOn: quotes.paidOn,
      paidAmount: quotes.paidAmount,
      invoicedOn: quotes.invoicedOn,
      invoiceNo: quotes.invoiceNo,
    })
    .from(quotes)
    .innerJoin(clients, eq(quotes.clientId, clients.id))
    .leftJoin(sites, eq(quotes.siteId, sites.id))
    .leftJoin(projects, eq(quotes.projectId, projects.id))
    .where(where)
    .orderBy(desc(quotes.createdAt), desc(quotes.quoteNo))
    .$dynamic()
  const rows = limit ? await q.limit(limit) : await q
  return rows.map(toQuoteSummary)
}

export type QuoteSummary = Awaited<ReturnType<typeof quoteSummaries>>[number]
