import { and, asc, count, desc, eq, ilike, or, type SQL } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { activityLogs, clients, plans, projects, providers, quotes, sites } from '@/db/schema'
import { getSettings } from '@/lib/settings'
import { toActivity } from '../dto'
import { idShape, likePattern, pageParams, pageShape, requireId, toPage } from '../read/common'
import { quoteSummaries } from '../read/quote-query'
import { ToolError } from '../result'
import { defineTool } from '../registry'

/** 線 R：跨類搜尋、參考資料、稽核紀錄 */

const SEARCH_TYPES = ['client', 'site', 'project', 'quote'] as const
type SearchType = (typeof SEARCH_TYPES)[number]
type Hit = { type: SearchType; id: string; name: string; clientId: string; clientName: string; detail: string | null }

export const readMiscTools = [
  defineTool({
    name: 'search',
    access: 'read',
    description:
      '用一個關鍵字同時找客戶（名稱／簡稱／統編）、網站（名稱／網址）、專案（名稱）、報價單（單號／標題）。' +
      '回傳 { type, id, name, clientId, clientName, detail }，再用對應的 get_* 看詳情。types 可限定類型，limit 為每類上限（預設 10）。',
    inputSchema: {
      query: z.string().trim().min(1).describe('關鍵字'),
      types: z.array(z.enum(SEARCH_TYPES)).optional(),
      limit: z.number().int().min(1).max(50).optional(),
    },
    handler: async (args) => {
      const p = likePattern(args.query)
      const per = args.limit ?? 10
      const want = new Set<SearchType>(args.types?.length ? args.types : SEARCH_TYPES)
      const hits: Hit[] = []

      if (want.has('client')) {
        const rows = await db
          .select({ id: clients.id, name: clients.name, taxId: clients.taxId })
          .from(clients)
          .where(or(ilike(clients.name, p), ilike(clients.shortName, p), ilike(clients.taxId, p)))
          .orderBy(asc(clients.name))
          .limit(per)
        hits.push(...rows.map((r) => ({ type: 'client' as const, id: r.id, name: r.name, clientId: r.id, clientName: r.name, detail: r.taxId })))
      }
      if (want.has('site')) {
        const rows = await db
          .select({ id: sites.id, name: sites.name, url: sites.primaryUrl, clientId: clients.id, clientName: clients.name })
          .from(sites)
          .innerJoin(clients, eq(sites.clientId, clients.id))
          .where(or(ilike(sites.name, p), ilike(sites.primaryUrl, p), ilike(sites.stagingUrl, p)))
          .orderBy(asc(sites.name))
          .limit(per)
        hits.push(...rows.map((r) => ({ type: 'site' as const, id: r.id, name: r.name, clientId: r.clientId, clientName: r.clientName, detail: r.url })))
      }
      if (want.has('project')) {
        const rows = await db
          .select({ id: projects.id, name: projects.name, status: projects.status, clientId: clients.id, clientName: clients.name })
          .from(projects)
          .innerJoin(clients, eq(projects.clientId, clients.id))
          .where(ilike(projects.name, p))
          .orderBy(asc(projects.name))
          .limit(per)
        hits.push(...rows.map((r) => ({ type: 'project' as const, id: r.id, name: r.name, clientId: r.clientId, clientName: r.clientName, detail: r.status })))
      }
      if (want.has('quote')) {
        const rows = await quoteSummaries(or(ilike(quotes.quoteNo, p), ilike(quotes.projectName, p)), per)
        hits.push(
          ...rows.map((r) => ({
            type: 'quote' as const,
            id: r.id,
            name: `${r.quoteNo} ${r.title}`.trim(),
            clientId: r.client.id,
            clientName: r.client.name,
            detail: r.status,
          })),
        )
      }
      return { items: hits, total: hits.length, nextOffset: null }
    },
  }),

  defineTool({
    name: 'list_reference_data',
    access: 'read',
    description:
      '參考資料：方案範本（plans，報價明細可用 planId 帶入規格說明與售價）、供應商選單（providers）、' +
      '報價預設（稅別、稅率、有效天數、條款、寄送模式）。不含公司資料、銀行帳號、權杖。',
    inputSchema: {},
    handler: async () => {
      const [planRows, providerRows, config] = await Promise.all([
        db
          .select({
            id: plans.id,
            name: plans.name,
            type: plans.type,
            specNote: plans.specNote,
            priceAmount: plans.priceAmount,
            billingCycle: plans.billingCycle,
            note: plans.note,
            active: plans.active,
          })
          .from(plans)
          .orderBy(asc(plans.sortOrder), asc(plans.name)),
        db
          .select({ id: providers.id, name: providers.name, serviceTypes: providers.serviceTypes })
          .from(providers)
          .orderBy(asc(providers.sortOrder), asc(providers.name)),
        getSettings(),
      ])
      return {
        plans: planRows,
        providers: providerRows,
        quoteDefaults: {
          taxMode: config.defaultTaxMode,
          taxRate: config.defaultTaxRate,
          validDays: config.quoteValidDays,
          terms: config.quoteTerms,
          autoSendEnabled: config.autoSendEnabled,
        },
      }
    },
  }),

  defineTool({
    name: 'list_activity',
    access: 'read',
    description:
      '稽核紀錄（新到舊、分頁）：誰（actor：email／system／mcp:<權杖名稱>…）在什麼時間做了什麼（action）、對象、細節。' +
      '可用 entityType（client／site／project／quote…）＋ entityId、actor、action 篩選。',
    inputSchema: {
      entityType: z.string().optional(),
      entityId: idShape('對象').optional(),
      actor: z.string().optional(),
      action: z.string().optional().describe('完全相符，例如 quote.created_manually'),
      ...pageShape,
    },
    handler: async (args) => {
      const { limit, offset } = pageParams(args)
      const conditions: SQL[] = []
      if (args.entityType) conditions.push(eq(activityLogs.entityType, args.entityType))
      if (args.entityId !== undefined) {
        try {
          conditions.push(eq(activityLogs.entityId, requireId(args.entityId, '對象')))
        } catch (e) {
          if (e instanceof ToolError) return toPage([], 0, args)
          throw e
        }
      }
      if (args.actor) conditions.push(eq(activityLogs.actor, args.actor))
      if (args.action) conditions.push(eq(activityLogs.action, args.action))
      const where = conditions.length ? and(...conditions) : undefined
      const [{ total }] = await db.select({ total: count() }).from(activityLogs).where(where)
      const rows = await db
        .select()
        .from(activityLogs)
        .where(where)
        .orderBy(desc(activityLogs.createdAt), desc(activityLogs.id))
        .limit(limit)
        .offset(offset)
      return toPage(rows.map(toActivity), total, args)
    },
  }),
]
