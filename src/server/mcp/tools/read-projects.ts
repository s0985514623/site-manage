import { and, count, eq, lt, type SQL } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { projects, quotes, updates } from '@/db/schema'
import { handoverRequired, listProjects } from '@/server/projects/projects'
import { listMilestones } from '@/server/projects/milestones'
import { iso, toMilestone } from '../dto'
import {
  idShape,
  notFound,
  pageParams,
  pageShape,
  paginate,
  requireId,
} from '../read/common'
import { quoteSummaries } from '../read/quote-query'
import { latestUpdates } from '../read/update-query'
import { ToolError } from '../result'
import { defineTool } from '../registry'

/** 線 R：專案、里程碑、近況 */

const CATEGORIES = ['new_site', 'custom_plugin', 'bug_fix', 'other'] as const
const STATUSES = ['not_started', 'in_progress', 'in_review', 'completed'] as const

async function requireProject(id: string) {
  const projectId = requireId(id, '專案')
  const row = await db.query.projects.findFirst({ where: eq(projects.id, projectId), columns: { id: true } })
  if (!row) notFound('專案')
  return projectId
}

export const readProjectTools = [
  defineTool({
    name: 'list_projects',
    access: 'read',
    description:
      '列出專案（依截止日由近到遠，未設截止日排最後；分頁）：客戶、類別、狀態、截止日、是否逾期（overdue）、' +
      '是否待轉維運（handoverPending）、里程碑數。' +
      'category：new_site 新網站／custom_plugin 客製化外掛／bug_fix BUG 排除／other；' +
      'status：not_started 待開始／in_progress 進行中／in_review 待驗收／completed 已完成。query 比對專案或客戶名稱。',
    inputSchema: {
      status: z.enum(STATUSES).optional(),
      category: z.enum(CATEGORIES).optional(),
      clientId: idShape('客戶').optional(),
      query: z.string().optional().describe('比對專案名稱或客戶名稱（部分符合）'),
      ...pageShape,
    },
    handler: async (args) => {
      const clientId = args.clientId !== undefined ? requireId(args.clientId, '客戶') : undefined
      const rows = await listProjects({ status: args.status, category: args.category, clientId })
      const q = args.query?.trim().toLowerCase()
      const filtered = q
        ? rows.filter((r) => r.name.toLowerCase().includes(q) || r.clientName.toLowerCase().includes(q))
        : rows
      return paginate(
        filtered.map((r) => ({
          id: r.id,
          name: r.name,
          client: { id: r.clientId, name: r.clientName },
          category: r.category,
          status: r.status,
          dueDate: r.dueDate,
          overdue: r.overdue,
          handoverPending: r.handoverPending,
          milestoneCount: r.milestoneCount,
        })),
        args,
      )
    },
  }),

  defineTool({
    name: 'get_project',
    access: 'read',
    description:
      '專案詳情：全部欄位、里程碑／時程（依時間排序）、相關報價單、最近 10 則近況（新到舊）、' +
      'handoverRequired（新網站專案已完成但尚未轉維運 = true，轉維運要管理者到後台填表）。',
    inputSchema: { projectId: idShape('專案') },
    handler: async (args) => {
      const id = requireId(args.projectId, '專案')
      const p = await db.query.projects.findFirst({
        where: eq(projects.id, id),
        columns: {
          id: true,
          name: true,
          clientId: true,
          siteId: true,
          category: true,
          status: true,
          startDate: true,
          dueDate: true,
          description: true,
          estimatedAmount: true,
          currency: true,
          handoverCompletedAt: true,
          createdAt: true,
          updatedAt: true,
        },
        with: {
          client: { columns: { id: true, name: true } },
          site: { columns: { id: true, name: true } },
        },
      })
      if (!p) notFound('專案')

      const [milestones, relatedQuotes, recentUpdates] = await Promise.all([
        listMilestones(id),
        quoteSummaries(eq(quotes.projectId, id)),
        latestUpdates(eq(updates.projectId, id), 10),
      ])

      return {
        id: p.id,
        name: p.name,
        client: { id: p.client.id, name: p.client.name },
        site: p.site ? { id: p.site.id, name: p.site.name } : null,
        category: p.category,
        status: p.status,
        startDate: p.startDate,
        dueDate: p.dueDate,
        description: p.description,
        estimatedAmount: p.estimatedAmount,
        currency: p.currency,
        handoverCompletedAt: iso(p.handoverCompletedAt),
        handoverRequired: handoverRequired(p),
        createdAt: iso(p.createdAt),
        updatedAt: iso(p.updatedAt),
        milestones: milestones.map(toMilestone),
        quotes: relatedQuotes,
        recentUpdates,
      }
    },
  }),

  defineTool({
    name: 'list_milestones',
    access: 'read',
    description:
      '列出專案的里程碑／時程（依開始日或當天排序）：名稱、開始日（有值 = 一段時程）、結束日／當天、是否完成。',
    inputSchema: { projectId: idShape('專案') },
    handler: async (args) => {
      const id = await requireProject(args.projectId)
      return (await listMilestones(id)).map(toMilestone)
    },
  }),

  defineTool({
    name: 'list_updates',
    access: 'read',
    description:
      '列出專案或網站的近況（projectId 與 siteId 二擇一），由新到舊，預設 20 則、上限 100。' +
      '要看更早的，把上一頁最後一則的 createdAt 傳給 before。圖片只回檔名與大小。',
    inputSchema: {
      projectId: idShape('專案').optional(),
      siteId: idShape('網站').optional(),
      before: z.string().datetime({ offset: true }).optional().describe('只列這個時間（ISO 8601）之前的近況'),
      limit: pageShape.limit,
    },
    handler: async (args) => {
      if ((args.projectId === undefined) === (args.siteId === undefined)) {
        throw new ToolError('projectId 與 siteId 必須擇一', 'INVALID_ARGUMENT')
      }
      const { limit } = pageParams(args)
      let target: SQL
      if (args.projectId !== undefined) {
        target = eq(updates.projectId, await requireProject(args.projectId))
      } else {
        const siteId = requireId(args.siteId!, '網站')
        const site = await db.query.sites.findFirst({ where: (s, { eq: e }) => e(s.id, siteId), columns: { id: true } })
        if (!site) notFound('網站')
        target = eq(updates.siteId, siteId)
      }
      const where = args.before ? and(target, lt(updates.createdAt, new Date(args.before)))! : target
      const [{ total }] = await db.select({ total: count() }).from(updates).where(where)
      const items = await latestUpdates(where, limit)
      // 游標式：用 before 翻頁，nextOffset 固定 null，hasMore 表示還有更早的
      return { items, total, nextOffset: null, hasMore: items.length < total }
    },
  }),
]
