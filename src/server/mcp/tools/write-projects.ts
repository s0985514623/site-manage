import { eq } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { projectCategoryEnum, projectMilestones, projects, projectStatusEnum, quotes, taxModeEnum } from '@/db/schema'
import { env } from '@/lib/env'
import { addMilestone, toggleMilestoneDone, updateMilestone } from '@/server/projects/milestones'
import {
  createProject,
  handoverRequired,
  updateProject,
  updateProjectStatus,
  type ProjectInput,
} from '@/server/projects/projects'
import { createManualQuote } from '@/server/quotes/manual'
import { addUpdate, MAX_UPDATE_BODY } from '@/server/updates'
import { defineTool, type AnyToolDef } from '../registry'
import { ensureOk, ToolError } from '../result'

/**
 * 線 W2：專案、里程碑、近況、報價寫入工具。
 *
 * 約定：
 *  - access: 'write'；驗證與寫入全走既有服務層（projects/、updates.ts、quotes/manual.ts），
 *    actor 傳 ctx.actor，稽核由服務層記。
 *  - 服務層吃表單字串（空字串 = 清空）；這裡把 MCP 的正常型別轉過去：
 *    update_* 是 patch，省略 = 不動、null = 清空、給值 = 設定。
 *  - 近況只新增文字（images: []）；報價單建立後停在草稿，不寄出、不推 LINE。
 *  - 不提供刪除。
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** id 格式不對直接當作找不到（避免把不合法的字串丟給 Postgres 變成系統錯誤） */
function requireUuid(id: string, notFound: string): string {
  if (!UUID.test(id.trim())) throw new ToolError(notFound, 'NOT_FOUND')
  return id.trim()
}

const date = (label: string) => z.string().describe(`${label}（YYYY-MM-DD）`)
const adminUrl = (path: string) => `${env.APP_URL}${path}`

/** patch 欄位：undefined 不動、null 清空（服務層的空字串）、值 = 設定 */
function patchValue(v: string | number | null | undefined): string | undefined {
  if (v === undefined) return undefined
  if (v === null) return ''
  return String(v)
}

const categories = projectCategoryEnum.enumValues
const statuses = projectStatusEnum.enumValues

const CATEGORY_HELP = 'new_site = 新網站、custom_plugin = 客製化外掛、bug_fix = BUG 排除、other = 其他'
const STATUS_HELP = 'not_started = 待開始、in_progress = 進行中、in_review = 待驗收、completed = 已完成'

/* ------------------------------- 專案 ------------------------------- */

const createProjectTool = defineTool({
  name: 'create_project',
  access: 'write',
  description:
    '新增專案（狀態為待開始）。客戶必須是啟用中；有給網站時網站必須屬於該客戶；截止日不可早於開始日。' +
    '有截止日會同步到 Google「專案管理」日曆。回傳 projectId 與後台網址。',
  inputSchema: {
    clientId: z.string().describe('客戶 id（UUID，先用 list_clients 查）'),
    name: z.string().describe('專案名稱'),
    category: z.enum(categories).describe(CATEGORY_HELP),
    siteId: z.string().optional().describe('網站 id（選填，必須屬於該客戶）'),
    startDate: date('開始日').optional(),
    dueDate: date('截止日').optional(),
    description: z.string().optional().describe('專案說明'),
    estimatedAmount: z.number().min(0).optional().describe('預估金額（新台幣，不可為負數）'),
  },
  handler: async (args, ctx) => {
    const r = ensureOk(
      await createProject(
        {
          clientId: args.clientId,
          name: args.name,
          category: args.category,
          siteId: args.siteId,
          startDate: args.startDate,
          dueDate: args.dueDate,
          description: args.description,
          estimatedAmount: patchValue(args.estimatedAmount),
        },
        ctx.actor,
      ),
    )
    return { projectId: r.projectId, adminUrl: adminUrl(`/projects/${r.projectId}`) }
  },
})

const updateProjectTool = defineTool({
  name: 'update_project',
  access: 'write',
  description:
    '更新專案（patch：省略的欄位不動、傳 null 清空、給值則設定），也可以同時改狀態。' +
    '欄位驗證同新增專案；欄位驗證失敗時狀態也不會變更。' +
    '「新網站」專案改成已完成且尚未轉維運時回 handoverRequired: true——轉維運（服務項目到期日與價格）' +
    '要請管理者到後台專案頁填寫，MCP 不提供轉維運。',
  inputSchema: {
    projectId: z.string().describe('專案 id（UUID）'),
    name: z.string().optional().describe('專案名稱'),
    clientId: z.string().optional().describe('客戶 id'),
    category: z.enum(categories).optional().describe(CATEGORY_HELP),
    siteId: z.string().nullable().optional().describe('網站 id；null = 不綁網站'),
    startDate: date('開始日').nullable().optional(),
    dueDate: date('截止日').nullable().optional(),
    description: z.string().nullable().optional().describe('專案說明；null = 清空'),
    estimatedAmount: z.number().min(0).nullable().optional().describe('預估金額；null = 清空'),
    status: z.enum(statuses).optional().describe(STATUS_HELP),
  },
  handler: async (args, ctx) => {
    const projectId = requireUuid(args.projectId, '找不到這個專案')
    const patch: Partial<ProjectInput> = {
      name: args.name,
      clientId: args.clientId,
      category: args.category,
      siteId: patchValue(args.siteId),
      startDate: patchValue(args.startDate),
      dueDate: patchValue(args.dueDate),
      description: patchValue(args.description),
      estimatedAmount: patchValue(args.estimatedAmount),
    }
    const hasFields = Object.values(patch).some((v) => v !== undefined)
    if (!hasFields && !args.status) {
      throw new ToolError('沒有要更新的欄位', 'INVALID_ARGUMENT')
    }

    if (hasFields) ensureOk(await updateProject(projectId, patch, ctx.actor))
    if (args.status) ensureOk(await updateProjectStatus(projectId, args.status, ctx.actor))

    const row = await db.query.projects.findFirst({ where: eq(projects.id, projectId) })
    if (!row) throw new ToolError('找不到這個專案', 'NOT_FOUND')
    const url = adminUrl(`/projects/${projectId}`)
    const needHandover = handoverRequired(row)
    return {
      ok: true,
      status: row.status,
      handoverRequired: needHandover,
      adminUrl: url,
      ...(needHandover
        ? { message: `這是新網站專案，請管理者到後台專案頁填寫轉維運表單（服務項目到期日與價格）：${url}` }
        : {}),
    }
  },
})

/* ------------------------------ 里程碑 ------------------------------ */

const addMilestoneTool = defineTool({
  name: 'add_milestone',
  access: 'write',
  description:
    '在專案新增時程或里程碑：給開始日 + 結束日是時程（跨日），只給結束日是單日里程碑。' +
    '開始日不可晚於結束日。會同步到 Google「專案管理」日曆。',
  inputSchema: {
    projectId: z.string().describe('專案 id（UUID）'),
    name: z.string().describe('名稱，例：前端開發、設計稿確認'),
    dueOn: date('結束日／里程碑日期'),
    startOn: date('開始日（時程才需要）').optional(),
  },
  handler: async (args, ctx) => {
    const projectId = requireUuid(args.projectId, '找不到這個專案')
    const r = ensureOk(
      await addMilestone(projectId, { name: args.name, dueOn: args.dueOn, startOn: args.startOn }, ctx.actor),
    )
    return { milestoneId: r.milestoneId }
  },
})

const updateMilestoneTool = defineTool({
  name: 'update_milestone',
  access: 'write',
  description:
    '更新時程／里程碑（patch：省略的欄位不動；startOn 傳 null 改成單日里程碑）。' +
    'done: true 標記完成、false 取消完成（已經是該狀態就不變）。',
  inputSchema: {
    milestoneId: z.string().describe('里程碑 id（UUID，用 get_project 查）'),
    name: z.string().optional().describe('名稱'),
    dueOn: date('結束日').optional(),
    startOn: date('開始日').nullable().optional(),
    done: z.boolean().optional().describe('是否已完成'),
  },
  handler: async (args, ctx) => {
    const milestoneId = requireUuid(args.milestoneId, '找不到這個里程碑')
    const current = await db.query.projectMilestones.findFirst({
      where: eq(projectMilestones.id, milestoneId),
    })
    if (!current) throw new ToolError('找不到這個里程碑', 'NOT_FOUND')

    const hasFields = args.name !== undefined || args.dueOn !== undefined || args.startOn !== undefined
    if (!hasFields && args.done === undefined) {
      throw new ToolError('沒有要更新的欄位', 'INVALID_ARGUMENT')
    }

    if (hasFields) {
      ensureOk(
        await updateMilestone(
          milestoneId,
          {
            name: args.name ?? current.name,
            dueOn: args.dueOn ?? current.dueOn,
            startOn: patchValue(args.startOn) ?? current.startOn ?? '',
          },
          ctx.actor,
        ),
      )
    }
    if (args.done !== undefined && args.done !== Boolean(current.completedAt)) {
      ensureOk(await toggleMilestoneDone(milestoneId, ctx.actor))
    }
    return { ok: true }
  },
})

/* ------------------------------- 近況 ------------------------------- */

const addUpdateTool = defineTool({
  name: 'add_update',
  access: 'write',
  description:
    `在專案或網站新增一則近況（projectId 與 siteId 二擇一）。只收文字，最多 ${MAX_UPDATE_BODY} 字。` +
    '近況是依時間排列的對話串，只能新增、不能修改，也不能刪除。',
  inputSchema: {
    projectId: z.string().optional().describe('專案 id（與 siteId 二擇一）'),
    siteId: z.string().optional().describe('網站 id（與 projectId 二擇一）'),
    body: z.string().describe(`近況內容（1–${MAX_UPDATE_BODY} 字）`),
  },
  handler: async (args, ctx) => {
    if (Boolean(args.projectId) === Boolean(args.siteId)) {
      throw new ToolError('請指定專案或網站其中一個', 'INVALID_ARGUMENT')
    }
    if (!args.body.trim()) throw new ToolError('請輸入近況內容', 'INVALID_ARGUMENT')
    const target = args.projectId ? { projectId: args.projectId } : { siteId: args.siteId! }
    const r = ensureOk(await addUpdate(target, { body: args.body, images: [] }, ctx.actor))
    return { updateId: r.updateId }
  },
})

/* ------------------------------- 報價 ------------------------------- */

const quoteItem = z.object({
  description: z.string().optional().describe('項目說明；有選方案範本且留空時帶範本名稱'),
  specNote: z.string().optional().describe('規格說明（可多行）；有選方案範本且留空時帶範本內容'),
  quantity: z.number().positive().optional().describe('數量，預設 1'),
  unit: z.string().optional().describe('單位，預設「式」'),
  unitPrice: z.number().min(0).optional().describe('單價；有選方案範本且留空時帶範本價格'),
  planId: z.string().optional().describe('方案範本 id（list_reference_data 查）'),
})

const createQuoteTool = defineTool({
  name: 'create_quote',
  access: 'write',
  description:
    '手動建立報價單。建立後一律停在草稿：不推 LINE、不寄信，請管理者到後台確認後再寄出（MCP 不提供寄出）。' +
    '可以只掛客戶（此時 title 必填），或掛網站／專案（掛專案時網站跟著專案走）。' +
    '單號留空自動編號（YYMMDD）；開立日留空 = 今天；有效期限留空 = 開立日 + 預設天數；' +
    '稅別留空 = 預設稅別；terms 省略 = 預設條款、空字串 = 不印條款。',
  inputSchema: {
    clientId: z.string().describe('客戶 id（UUID）'),
    siteId: z.string().optional().describe('網站 id（必須屬於該客戶）'),
    projectId: z.string().optional().describe('專案 id（必須屬於該客戶）'),
    title: z.string().optional().describe('報價單標題；只掛客戶時必填，否則預設為專案／網站名稱'),
    quoteNo: z.string().optional().describe('單號（英數字、底線、減號，最多 40 字）；留空自動編號'),
    issueDate: date('開立日').optional(),
    validUntil: date('有效期限').optional(),
    taxMode: z.enum(taxModeEnum.enumValues).optional().describe(
      'exclusive = 未稅另加營業稅、inclusive = 含稅、none = 免稅',
    ),
    currency: z.string().optional().describe('三碼幣別，預設專案幣別或 TWD'),
    deliveryMethod: z.string().optional().describe('交付方式'),
    note: z.string().optional().describe('備註'),
    terms: z.string().optional().describe('條款；省略 = 預設條款、空字串 = 不印條款'),
    items: z.array(quoteItem).min(1).describe('報價明細，至少一項'),
  },
  handler: async (args, ctx) => {
    const r = ensureOk(
      await createManualQuote(
        {
          clientId: args.clientId,
          siteId: args.siteId,
          projectId: args.projectId,
          title: args.title,
          quoteNo: args.quoteNo,
          issueDate: args.issueDate,
          validUntil: args.validUntil,
          taxMode: args.taxMode,
          currency: args.currency,
          deliveryMethod: args.deliveryMethod,
          note: args.note,
          terms: args.terms,
          items: args.items.map((i) => ({
            description: i.description ?? '',
            specNote: i.specNote,
            quantity: patchValue(i.quantity) ?? '',
            unit: i.unit,
            unitPrice: patchValue(i.unitPrice) ?? '',
            planId: i.planId,
          })),
        },
        ctx.actor,
      ),
    )
    const quote = await db.query.quotes.findFirst({
      where: eq(quotes.id, r.quoteId!),
      columns: { id: true, quoteNo: true, status: true, total: true, currency: true },
    })
    if (!quote) throw new ToolError('找不到剛建立的報價單', 'NOT_FOUND')
    return {
      quoteId: quote.id,
      quoteNo: quote.quoteNo,
      status: quote.status,
      total: quote.total,
      currency: quote.currency,
      adminUrl: adminUrl(`/quotes/${quote.id}`),
      message: '報價單已建立為草稿，尚未寄出；請管理者到後台確認後再寄出。',
    }
  },
})

export const writeProjectTools: AnyToolDef[] = [
  createProjectTool,
  updateProjectTool,
  addMilestoneTool,
  updateMilestoneTool,
  addUpdateTool,
  createQuoteTool,
]
