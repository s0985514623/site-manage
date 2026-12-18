import { and, asc, count, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { clients, contacts, projects, quotes, sites } from '@/db/schema'
import { isQuoteSettled, displayQuoteStatus } from '@/lib/quote-display'
import { iso, toContact } from '../dto'
import { idShape, likePattern, notFound, pageParams, pageShape, requireId, toPage } from '../read/common'
import { quoteSummaries } from '../read/quote-query'
import { defineTool } from '../registry'

/** 線 R：客戶、聯絡人 */

const CONTACT_COLUMNS = {
  id: true,
  clientId: true,
  name: true,
  role: true,
  email: true,
  phone: true,
  isPrimary: true,
  receiveQuotes: true,
  note: true,
} as const

export const readClientTools = [
  defineTool({
    name: 'list_clients',
    access: 'read',
    description:
      '列出客戶（依名稱排序、分頁）。可用 query 比對名稱／簡稱／統編，status 篩選 active（往來中）或 inactive（停用）。' +
      '回傳每位客戶的網站數、專案數、未完成報價單數。要看聯絡人與明細用 get_client。',
    inputSchema: {
      query: z.string().optional().describe('比對名稱、簡稱、統一編號（部分符合）'),
      status: z.enum(['active', 'inactive']).optional(),
      ...pageShape,
    },
    handler: async (args) => {
      const { limit, offset } = pageParams(args)
      const conditions: SQL[] = []
      if (args.status) conditions.push(eq(clients.status, args.status))
      if (args.query?.trim()) {
        const p = likePattern(args.query)
        conditions.push(or(ilike(clients.name, p), ilike(clients.shortName, p), ilike(clients.taxId, p))!)
      }
      const where = conditions.length ? and(...conditions) : undefined

      const [{ total }] = await db.select({ total: count() }).from(clients).where(where)
      const rows = await db
        .select({
          id: clients.id,
          name: clients.name,
          shortName: clients.shortName,
          taxId: clients.taxId,
          status: clients.status,
          siteCount: sql<number>`(select count(*)::int from sites s where s.client_id = "clients"."id")`,
          projectCount: sql<number>`(select count(*)::int from projects p where p.client_id = "clients"."id")`,
        })
        .from(clients)
        .where(where)
        .orderBy(asc(clients.name), asc(clients.id))
        .limit(limit)
        .offset(offset)

      // 未完成 = 報價單列表頁的預設篩選（不是已完成、也不是拒絕／取消／逾期）
      const ids = rows.map((r) => r.id)
      const openCounts = new Map<string, number>()
      if (ids.length) {
        const qs = await db
          .select({ clientId: quotes.clientId, status: quotes.status, paidOn: quotes.paidOn, invoicedOn: quotes.invoicedOn })
          .from(quotes)
          .where(inArray(quotes.clientId, ids))
        for (const q of qs) {
          if (!isQuoteSettled(displayQuoteStatus(q))) openCounts.set(q.clientId, (openCounts.get(q.clientId) ?? 0) + 1)
        }
      }
      return toPage(
        rows.map((r) => ({ ...r, openQuoteCount: openCounts.get(r.id) ?? 0 })),
        total,
        args,
      )
    },
  }),

  defineTool({
    name: 'get_client',
    access: 'read',
    description:
      '客戶詳情：基本資料（含備註）、所有聯絡人（含 email／電話、是否接收報價單）、網站摘要、專案摘要、最近 10 張報價單。',
    inputSchema: { clientId: idShape('客戶') },
    handler: async (args) => {
      const id = requireId(args.clientId, '客戶')
      const client = await db.query.clients.findFirst({
        where: eq(clients.id, id),
        columns: {
          id: true,
          name: true,
          shortName: true,
          taxId: true,
          representative: true,
          address: true,
          phone: true,
          note: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      })
      if (!client) notFound('客戶')

      const [clientContacts, clientSites, clientProjects, recentQuotes] = await Promise.all([
        db.query.contacts.findMany({
          where: eq(contacts.clientId, id),
          columns: CONTACT_COLUMNS,
          orderBy: [asc(contacts.name)],
        }),
        db
          .select({
            id: sites.id,
            name: sites.name,
            status: sites.status,
            url: sites.primaryUrl,
            nextExpiresAt: sql<string | null>`(select min(sv.expires_at)::text from services sv where sv.site_id = "sites"."id" and sv.status = 'active')`,
          })
          .from(sites)
          .where(eq(sites.clientId, id))
          .orderBy(asc(sites.name)),
        db
          .select({
            id: projects.id,
            name: projects.name,
            category: projects.category,
            status: projects.status,
            dueDate: projects.dueDate,
          })
          .from(projects)
          .where(eq(projects.clientId, id))
          .orderBy(sql`${projects.dueDate} asc nulls last`, asc(projects.name)),
        quoteSummaries(eq(quotes.clientId, id), 10),
      ])

      return {
        ...client,
        createdAt: iso(client.createdAt),
        updatedAt: iso(client.updatedAt),
        contacts: clientContacts.map(toContact),
        sites: clientSites,
        projects: clientProjects,
        recentQuotes,
      }
    },
  }),

  defineTool({
    name: 'list_contacts',
    access: 'read',
    description:
      '列出聯絡人（依客戶、姓名排序、分頁）：姓名、角色、email、電話、是否主要聯絡人、是否接收報價單。' +
      '可用 clientId 限定客戶、query 比對姓名／email／電話。',
    inputSchema: {
      clientId: idShape('客戶').optional(),
      query: z.string().optional().describe('比對姓名、email、電話（部分符合）'),
      ...pageShape,
    },
    handler: async (args) => {
      const { limit, offset } = pageParams(args)
      const conditions: SQL[] = []
      if (args.clientId !== undefined) conditions.push(eq(contacts.clientId, requireId(args.clientId, '客戶')))
      if (args.query?.trim()) {
        const p = likePattern(args.query)
        conditions.push(or(ilike(contacts.name, p), ilike(contacts.email, p), ilike(contacts.phone, p))!)
      }
      const where = conditions.length ? and(...conditions) : undefined
      const [{ total }] = await db.select({ total: count() }).from(contacts).where(where)
      const rows = await db
        .select({
          id: contacts.id,
          clientId: contacts.clientId,
          clientName: clients.name,
          name: contacts.name,
          role: contacts.role,
          email: contacts.email,
          phone: contacts.phone,
          isPrimary: contacts.isPrimary,
          receiveQuotes: contacts.receiveQuotes,
          note: contacts.note,
        })
        .from(contacts)
        .innerJoin(clients, eq(contacts.clientId, clients.id))
        .where(where)
        .orderBy(asc(clients.name), asc(contacts.name), asc(contacts.id))
        .limit(limit)
        .offset(offset)
      return toPage(
        rows.map((r) => ({ ...toContact(r), clientName: r.clientName })),
        total,
        args,
      )
    },
  }),
]
