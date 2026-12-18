import { and, asc, count, desc, eq, ilike, lte, ne, or, type SQL } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { clients, credentials, mailChecks, services, sites, updates } from '@/db/schema'
import {
  iso,
  SERVICE_COLUMNS,
  toLogin,
  toMailCheck,
  toService,
  toSiteSummary,
} from '../dto'
import {
  DATE_SHAPE,
  idShape,
  likePattern,
  notFound,
  pageParams,
  pageShape,
  requireId,
  toPage,
} from '../read/common'
import { latestUpdates } from '../read/update-query'
import { defineTool } from '../registry'

/** 線 R：網站、服務項目 */

const SITE_STATUS = ['building', 'live', 'paused', 'closed'] as const
const SERVICE_TYPES = ['domain', 'hosting', 'ssl', 'maintenance', 'email', 'license', 'cdn', 'other'] as const
const RENEWAL_STATES = ['upcoming', 'drafted', 'pending_approval', 'sent', 'accepted', 'renewed', 'declined'] as const

/** 網站摘要需要的欄位（不含備註；備註在 get_site） */
const SITE_COLUMNS = {
  id: true,
  name: true,
  clientId: true,
  primaryUrl: true,
  stagingUrl: true,
  sftpHost: true,
  sftpPort: true,
  sftpUser: true,
  cmsType: true,
  status: true,
  dnsNote: true,
  monitorEnabled: true,
  lastUptimeOk: true,
  consecutiveFailures: true,
} as const

const SITE_SERVICE_WITH = {
  columns: {
    type: true,
    identifier: true,
    provider: true,
    providerAccount: true,
    status: true,
    expiresAt: true,
  },
  with: { credentials: { columns: { label: true, url: true, username: true } } },
} as const

export const readSiteTools = [
  defineTool({
    name: 'list_sites',
    access: 'read',
    description:
      '列出網站（依名稱排序、分頁）：客戶、狀態、網址、測試站網址（null = 沒有測試站，變更只能動正式站）、' +
      'SFTP 連線（不含密碼）、CMS、DNS 筆記、使用中的主機（provider = 主機商，A2／Kinsta／路可…）、' +
      '登入入口（用途／網址／帳號，不含密碼）、存活監控、最近到期日。涵蓋 /api/agent/sites 的全部資訊。' +
      '可用 clientId、status（building 建置中／live 已上線／paused 暫停／closed 已結案）、query（名稱或網址）篩選。',
    inputSchema: {
      clientId: idShape('客戶').optional(),
      status: z.enum(SITE_STATUS).optional(),
      query: z.string().optional().describe('比對網站名稱、正式站或測試站網址（部分符合）'),
      ...pageShape,
    },
    handler: async (args) => {
      const { limit, offset } = pageParams(args)
      const conditions: SQL[] = []
      if (args.clientId !== undefined) conditions.push(eq(sites.clientId, requireId(args.clientId, '客戶')))
      if (args.status) conditions.push(eq(sites.status, args.status))
      if (args.query?.trim()) {
        const p = likePattern(args.query)
        conditions.push(or(ilike(sites.name, p), ilike(sites.primaryUrl, p), ilike(sites.stagingUrl, p))!)
      }
      const where = conditions.length ? and(...conditions) : undefined
      const [{ total }] = await db.select({ total: count() }).from(sites).where(where)
      const rows = await db.query.sites.findMany({
        where,
        columns: SITE_COLUMNS,
        orderBy: [asc(sites.name), asc(sites.id)],
        limit,
        offset,
        with: {
          client: { columns: { name: true } },
          services: SITE_SERVICE_WITH,
        },
      })
      return toPage(
        rows.map((s) => toSiteSummary(s, s.client.name, s.services)),
        total,
        args,
      )
    },
  }),

  defineTool({
    name: 'get_site',
    access: 'read',
    description:
      '網站詳情：list_sites 的全部欄位，加上備註、所有服務項目（到期日、售價、成本、續約狀態、企業信箱最新檢查；不含 EPP Code）、' +
      '各服務項目的登入入口（不含密碼）、最近 10 則近況（新到舊）。',
    inputSchema: { siteId: idShape('網站') },
    handler: async (args) => {
      const id = requireId(args.siteId, '網站')
      const site = await db.query.sites.findFirst({
        where: eq(sites.id, id),
        columns: { ...SITE_COLUMNS, note: true, createdAt: true, updatedAt: true },
        with: {
          client: { columns: { name: true } },
          services: {
            columns: SERVICE_COLUMNS,
            orderBy: [asc(services.expiresAt)],
            with: {
              credentials: {
                columns: { label: true, url: true, username: true },
                orderBy: [asc(credentials.label)],
              },
              mailChecks: {
                columns: { checkedAt: true, domain: true, mailbox: true, status: true, results: true },
                orderBy: [desc(mailChecks.checkedAt)],
                limit: 1,
              },
            },
          },
        },
      })
      if (!site) notFound('網站')

      const recentUpdates = await latestUpdates(eq(updates.siteId, id), 10)

      return {
        ...toSiteSummary(site, site.client.name, site.services),
        note: site.note,
        createdAt: iso(site.createdAt),
        updatedAt: iso(site.updatedAt),
        services: site.services.map((s) => ({
          ...toService(s),
          logins: s.credentials.map(toLogin),
          latestMailCheck: s.mailChecks[0] ? toMailCheck(s.mailChecks[0]) : null,
        })),
        recentUpdates,
      }
    },
  }),

  defineTool({
    name: 'list_services',
    access: 'read',
    description:
      '服務項目／到期總表（依到期日排序、分頁）：類型、名稱、供應商、到期日、是否我方代管（isOurs）、售價、續約狀態、' +
      '涵蓋它的報價單（currentQuoteId）、網站、客戶。預設只列使用中、且網站未結案的項目（同後台到期總表）；' +
      'includeInactive = true 時含已到期／已取消與已結案網站。不含 EPP Code。',
    inputSchema: {
      siteId: idShape('網站').optional(),
      clientId: idShape('客戶').optional(),
      type: z.enum(SERVICE_TYPES).optional(),
      expiresBefore: DATE_SHAPE.optional().describe('只列到期日在這天（含）之前的項目，YYYY-MM-DD'),
      renewalState: z.enum(RENEWAL_STATES).optional(),
      includeInactive: z.boolean().optional(),
      ...pageShape,
    },
    handler: async (args) => {
      const { limit, offset } = pageParams(args)
      const conditions: SQL[] = []
      if (!args.includeInactive) {
        conditions.push(eq(services.status, 'active'), ne(sites.status, 'closed'))
      }
      if (args.siteId !== undefined) conditions.push(eq(services.siteId, requireId(args.siteId, '網站')))
      if (args.clientId !== undefined) conditions.push(eq(sites.clientId, requireId(args.clientId, '客戶')))
      if (args.type) conditions.push(eq(services.type, args.type))
      if (args.expiresBefore) conditions.push(lte(services.expiresAt, args.expiresBefore))
      if (args.renewalState) conditions.push(eq(services.renewalState, args.renewalState))
      const where = conditions.length ? and(...conditions) : undefined

      const [{ total }] = await db
        .select({ total: count() })
        .from(services)
        .innerJoin(sites, eq(services.siteId, sites.id))
        .where(where)

      const serviceCols = Object.fromEntries(
        Object.keys(SERVICE_COLUMNS).map((k) => [k, services[k as keyof typeof SERVICE_COLUMNS]]),
      ) as { [K in keyof typeof SERVICE_COLUMNS]: (typeof services)[K] }
      const rows = await db
        .select({
          ...serviceCols,
          siteName: sites.name,
          clientId: clients.id,
          clientName: clients.name,
        })
        .from(services)
        .innerJoin(sites, eq(services.siteId, sites.id))
        .innerJoin(clients, eq(sites.clientId, clients.id))
        .where(where)
        .orderBy(asc(services.expiresAt), asc(services.identifier), asc(services.id))
        .limit(limit)
        .offset(offset)

      return toPage(
        rows.map((r) => ({
          ...toService(r),
          site: { id: r.siteId, name: r.siteName },
          client: { id: r.clientId, name: r.clientName },
        })),
        total,
        args,
      )
    },
  }),
]
