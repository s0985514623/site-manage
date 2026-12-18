import { asc, eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { activityLogs, projectMilestones, updates } from '@/db/schema'
import { createApiToken } from '@/server/api-tokens'
import { handleMcpPost } from '@/server/mcp/handler'

import { 今天是 } from '../../support/clock'
import { 專案, 專案id, 有專案, 有客戶, 有網站, 有里程碑, 客戶id, 網站id } from '../../support/given'

const OWNER = 'owner@example.com'
const 不存在的id = '00000000-0000-4000-8000-000000000000'
const W2_TOOLS = ['create_project', 'update_project', 'add_milestone', 'update_milestone', 'add_update', 'create_quote']

type ToolResult = { isError: boolean; text: string; data: Record<string, unknown> }

async function 送出(token: string, method: string, params: unknown = {}) {
  const response = await handleMcpPost(
    new Request('https://site.test/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  )
  expect(response.status).toBe(200)
  return (await response.json()) as {
    result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }
    error?: { message: string }
  }
}

let token = ''

async function 呼叫工具(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const json = await 送出(token, 'tools/call', { name, arguments: args })
  if (json.error) return { isError: true, text: json.error.message, data: {} }
  const text = json.result?.content?.[0]?.text ?? ''
  const isError = json.result?.isError === true
  return { isError, text, data: isError ? {} : JSON.parse(text) }
}

async function 工具清單(t: string) {
  return ((await 送出(t, 'tools/list')).result?.tools ?? []).map((x) => x.name)
}

function 應失敗(r: ToolResult, violation: string) {
  expect(r.isError).toBe(true)
  expect(r.text).toContain(`（${violation}）`)
}

async function 稽核動作(action: string) {
  return (await db.select().from(activityLogs).orderBy(asc(activityLogs.createdAt)))
    .filter((l) => l.action === action)
    .map((l) => ({ actor: l.actor, action: l.action }))
}

async function 里程碑(projectName: string) {
  const rows = await db.query.projectMilestones.findMany({
    where: eq(projectMilestones.projectId, await 專案id(projectName)),
  })
  return rows.map((m) => ({ name: m.name, startOn: m.startOn, dueOn: m.dueOn, done: m.completedAt !== null }))
}

async function 里程碑id(name: string) {
  const m = await db.query.projectMilestones.findFirst({ where: eq(projectMilestones.name, name) })
  return m!.id
}

describe('AI 透過 MCP 新增專案與近況', () => {
  beforeEach(async () => {
    今天是('2026-12-18')
    const r = await createApiToken({ name: 'Orca', scope: 'read_write' }, OWNER)
    token = r.token!
    await 有客戶('青禾設計')
    await 有客戶('舊客戶', 'inactive')
    await 有客戶('藍海貿易')
    await 有網站('青禾官網', '青禾設計')
    await 有網站('藍海購物站', '藍海貿易')
  })

  /* ---------------- 權限 ---------------- */

  it('唯讀權杖看不到專案寫入工具', async () => {
    const ro = (await createApiToken({ name: 'Orca 唯讀', scope: 'read' }, OWNER)).token!
    const names = await 工具清單(ro)
    for (const n of W2_TOOLS) expect(names).not.toContain(n)
  })

  it('讀寫權杖可以看到專案寫入工具', async () => {
    const names = await 工具清單(token)
    for (const n of W2_TOOLS) expect(names).toContain(n)
  })

  /* ---------------- 新增專案 ---------------- */

  it('AI 新增專案', async () => {
    const r = await 呼叫工具('create_project', {
      clientId: await 客戶id('青禾設計'),
      name: '青禾新官網',
      category: 'new_site',
      siteId: await 網站id('青禾官網'),
      startDate: '2026-12-20',
      dueDate: '2027-02-28',
      estimatedAmount: 120000,
    })
    expect(r.isError).toBe(false)
    const p = await 專案('青禾新官網')
    expect(r.data.projectId).toBe(p!.id)
    expect(r.data.adminUrl).toBe(`https://site.test/projects/${p!.id}`)
    expect(p).toMatchObject({
      clientId: await 客戶id('青禾設計'),
      siteId: await 網站id('青禾官網'),
      category: 'new_site',
      status: 'not_started',
      startDate: '2026-12-20',
      dueDate: '2027-02-28',
      estimatedAmount: '120000.00',
    })
    expect(await 稽核動作('project.created')).toEqual([{ actor: 'mcp:Orca', action: 'project.created' }])
  })

  it('客戶已停用時無法新增專案', async () => {
    const r = await 呼叫工具('create_project', { clientId: await 客戶id('舊客戶'), name: '舊案', category: 'other' })
    應失敗(r, 'CLIENT_INACTIVE')
  })

  it('網站不屬於該客戶時無法新增專案', async () => {
    const r = await 呼叫工具('create_project', {
      clientId: await 客戶id('青禾設計'),
      name: '青禾新官網',
      category: 'new_site',
      siteId: await 網站id('藍海購物站'),
    })
    應失敗(r, 'SITE_CLIENT_MISMATCH')
  })

  it('截止日早於開始日時無法新增專案', async () => {
    const r = await 呼叫工具('create_project', {
      clientId: await 客戶id('青禾設計'),
      name: '青禾新官網',
      category: 'new_site',
      startDate: '2027-01-10',
      dueDate: '2027-01-01',
    })
    應失敗(r, 'INVALID_DATE_RANGE')
  })

  it('客戶不存在時無法新增專案', async () => {
    const r = await 呼叫工具('create_project', { clientId: 不存在的id, name: 'x', category: 'other' })
    應失敗(r, 'NOT_FOUND')
  })

  /* ---------------- 更新專案 ---------------- */

  it('只更新有給的欄位，null 清空', async () => {
    await 有專案({
      name: '青禾新官網',
      client: '青禾設計',
      site: '青禾官網',
      category: 'new_site',
      status: 'in_progress',
      startDate: '2026-12-01',
      dueDate: '2027-02-28',
    })
    const r = await 呼叫工具('update_project', {
      projectId: await 專案id('青禾新官網'),
      name: '青禾新官網改版',
      dueDate: '2027-03-31',
      siteId: null,
    })
    expect(r.isError).toBe(false)
    expect(r.data).toMatchObject({ ok: true, status: 'in_progress', handoverRequired: false })
    expect(await 專案('青禾新官網改版')).toMatchObject({
      siteId: null,
      status: 'in_progress',
      startDate: '2026-12-01',
      dueDate: '2027-03-31',
    })
    expect(await 稽核動作('project.updated')).toEqual([{ actor: 'mcp:Orca', action: 'project.updated' }])
    // 沒給狀態就不記狀態變更
    expect(await 稽核動作('project.status_changed')).toEqual([])
  })

  it('更新專案狀態', async () => {
    await 有專案({ name: '會員集點外掛', client: '青禾設計', category: 'custom_plugin', status: 'not_started' })
    const r = await 呼叫工具('update_project', { projectId: await 專案id('會員集點外掛'), status: 'in_progress' })
    expect(r.isError).toBe(false)
    expect(r.data).toMatchObject({ status: 'in_progress', handoverRequired: false })
    expect(r.data.message).toBeUndefined()
    expect(await 稽核動作('project.status_changed')).toEqual([
      { actor: 'mcp:Orca', action: 'project.status_changed' },
    ])
    // 只改狀態時不記欄位更新
    expect(await 稽核動作('project.updated')).toEqual([])
  })

  it('新網站專案改成已完成時回傳需要轉維運', async () => {
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site', status: 'in_review' })
    const id = await 專案id('青禾新官網')
    const r = await 呼叫工具('update_project', { projectId: id, status: 'completed' })
    expect(r.isError).toBe(false)
    expect(r.data).toMatchObject({ status: 'completed', handoverRequired: true })
    expect(r.data.message).toContain('轉維運')
    expect(r.data.message).toContain(`https://site.test/projects/${id}`)
    expect((await 專案('青禾新官網'))!.status).toBe('completed')
  })

  it('已轉維運的新網站專案再次完成不要求轉維運', async () => {
    await 有專案({
      name: '青禾新官網',
      client: '青禾設計',
      category: 'new_site',
      status: 'in_review',
      handoverCompletedAt: '2026-12-10T10:00:00Z',
    })
    const r = await 呼叫工具('update_project', { projectId: await 專案id('青禾新官網'), status: 'completed' })
    expect(r.data).toMatchObject({ status: 'completed', handoverRequired: false })
  })

  it('欄位驗證失敗時狀態也不會變更', async () => {
    await 有專案({
      name: '青禾新官網',
      client: '青禾設計',
      category: 'new_site',
      status: 'in_progress',
      startDate: '2026-12-01',
    })
    const r = await 呼叫工具('update_project', {
      projectId: await 專案id('青禾新官網'),
      dueDate: '2026-11-01',
      status: 'completed',
    })
    應失敗(r, 'INVALID_DATE_RANGE')
    expect((await 專案('青禾新官網'))!.status).toBe('in_progress')
  })

  it('沒有任何要更新的欄位時失敗', async () => {
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site' })
    const r = await 呼叫工具('update_project', { projectId: await 專案id('青禾新官網') })
    應失敗(r, 'INVALID_ARGUMENT')
  })

  it('專案不存在時無法更新', async () => {
    應失敗(await 呼叫工具('update_project', { projectId: 'not-a-uuid', name: 'x' }), 'NOT_FOUND')
    應失敗(await 呼叫工具('update_project', { projectId: 不存在的id, name: 'x' }), 'NOT_FOUND')
    應失敗(await 呼叫工具('update_project', { projectId: 不存在的id, status: 'completed' }), 'NOT_FOUND')
  })

  it('不可以透過 MCP 改專案所屬客戶', async () => {
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site' })
    const projectId = await 專案id('青禾新官網')
    const r = await 呼叫工具('update_project', { projectId, clientId: await 客戶id('藍海貿易') })
    expect(r.isError).toBe(true)
    // 連同其他欄位一起傳也整筆拒絕，不會偷偷忽略 clientId 只改名稱
    const r2 = await 呼叫工具('update_project', { projectId, name: '改名', clientId: await 客戶id('藍海貿易') })
    expect(r2.isError).toBe(true)
    const row = await db.query.projects.findFirst({ where: (p, { eq }) => eq(p.id, projectId) })
    expect(row).toMatchObject({ clientId: await 客戶id('青禾設計'), name: '青禾新官網' })
    // 工具說明裡也沒有 clientId 參數
    const tools = (await 送出(token, 'tools/list')).result?.tools as { name: string; inputSchema: { properties: object } }[]
    const schema = tools.find((t) => t.name === 'update_project')!.inputSchema
    expect(Object.keys(schema.properties)).not.toContain('clientId')
  })

  /* ---------------- 里程碑 ---------------- */

  it('在專案新增時程', async () => {
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site' })
    const r = await 呼叫工具('add_milestone', {
      projectId: await 專案id('青禾新官網'),
      name: '前端開發',
      startOn: '2027-01-05',
      dueOn: '2027-01-31',
    })
    expect(r.isError).toBe(false)
    expect(r.data.milestoneId).toBe(await 里程碑id('前端開發'))
    expect(await 里程碑('青禾新官網')).toEqual([
      { name: '前端開發', startOn: '2027-01-05', dueOn: '2027-01-31', done: false },
    ])
    expect(await 稽核動作('milestone.created')).toEqual([{ actor: 'mcp:Orca', action: 'milestone.created' }])
  })

  it('開始日晚於結束日時無法新增里程碑', async () => {
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site' })
    const r = await 呼叫工具('add_milestone', {
      projectId: await 專案id('青禾新官網'),
      name: '設計',
      startOn: '2027-02-01',
      dueOn: '2027-01-01',
    })
    應失敗(r, 'INVALID_DATE_RANGE')
    expect(await 里程碑('青禾新官網')).toEqual([])
  })

  it('更新里程碑只改有給的欄位', async () => {
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site' })
    await 有里程碑('青禾新官網', '前端開發', '2027-01-31', '2027-01-05')
    const r = await 呼叫工具('update_milestone', { milestoneId: await 里程碑id('前端開發'), dueOn: '2027-02-15' })
    expect(r.isError).toBe(false)
    expect(await 里程碑('青禾新官網')).toEqual([
      { name: '前端開發', startOn: '2027-01-05', dueOn: '2027-02-15', done: false },
    ])
    expect(await 稽核動作('milestone.updated')).toEqual([{ actor: 'mcp:Orca', action: 'milestone.updated' }])

    // startOn: null 改成單日里程碑
    await 呼叫工具('update_milestone', { milestoneId: await 里程碑id('前端開發'), startOn: null })
    expect((await 里程碑('青禾新官網'))[0]).toMatchObject({ startOn: null, dueOn: '2027-02-15' })
  })

  it('標記里程碑完成與取消完成', async () => {
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site' })
    await 有里程碑('青禾新官網', '設計稿確認', '2027-01-10')
    const id = await 里程碑id('設計稿確認')

    expect((await 呼叫工具('update_milestone', { milestoneId: id, done: true })).isError).toBe(false)
    // 已經完成，再給一次 done: true 不會被切回未完成
    expect((await 呼叫工具('update_milestone', { milestoneId: id, done: true })).isError).toBe(false)
    expect((await 里程碑('青禾新官網'))[0].done).toBe(true)
    expect(await 稽核動作('milestone.completed')).toEqual([{ actor: 'mcp:Orca', action: 'milestone.completed' }])
    // 只改完成狀態不記欄位更新
    expect(await 稽核動作('milestone.updated')).toEqual([])

    await 呼叫工具('update_milestone', { milestoneId: id, done: false })
    expect((await 里程碑('青禾新官網'))[0].done).toBe(false)
    expect(await 稽核動作('milestone.reopened')).toEqual([{ actor: 'mcp:Orca', action: 'milestone.reopened' }])
  })

  it('里程碑不存在時無法更新', async () => {
    應失敗(await 呼叫工具('update_milestone', { milestoneId: 不存在的id, name: 'x' }), 'NOT_FOUND')
    應失敗(await 呼叫工具('update_milestone', { milestoneId: 'bad', done: true }), 'NOT_FOUND')
  })

  /* ---------------- 近況 ---------------- */

  it('在專案新增近況', async () => {
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site' })
    const projectId = await 專案id('青禾新官網')
    const r = await 呼叫工具('add_update', { projectId, body: '首頁設計稿已寄給客戶' })
    expect(r.isError).toBe(false)

    const rows = await db.query.updates.findMany({ where: eq(updates.projectId, projectId), with: { images: true } })
    expect(rows.map((u) => ({ id: u.id, body: u.body, createdBy: u.createdBy, images: u.images.length }))).toEqual([
      { id: r.data.updateId, body: '首頁設計稿已寄給客戶', createdBy: 'mcp:Orca', images: 0 },
    ])
    expect(await 稽核動作('update.added')).toEqual([{ actor: 'mcp:Orca', action: 'update.added' }])
  })

  it('在網站新增近況', async () => {
    const siteId = await 網站id('青禾官網')
    const r = await 呼叫工具('add_update', { siteId, body: '已更新 WordPress 6.9' })
    expect(r.isError).toBe(false)
    const rows = await db.query.updates.findMany({ where: eq(updates.siteId, siteId) })
    expect(rows.map((u) => ({ body: u.body, createdBy: u.createdBy }))).toEqual([
      { body: '已更新 WordPress 6.9', createdBy: 'mcp:Orca' },
    ])
  })

  it('同時給專案與網站時失敗', async () => {
    await 有專案({ name: '青禾新官網', client: '青禾設計', category: 'new_site' })
    const r = await 呼叫工具('add_update', {
      projectId: await 專案id('青禾新官網'),
      siteId: await 網站id('青禾官網'),
      body: 'x',
    })
    應失敗(r, 'INVALID_ARGUMENT')
    // 兩個都沒給也一樣
    應失敗(await 呼叫工具('add_update', { body: 'x' }), 'INVALID_ARGUMENT')
    expect(await db.select().from(updates)).toEqual([])
  })

  it('空白內容時失敗', async () => {
    應失敗(await 呼叫工具('add_update', { siteId: await 網站id('青禾官網'), body: '   ' }), 'INVALID_ARGUMENT')
    expect(await db.select().from(updates)).toEqual([])
  })

  it('超過 5000 字時失敗', async () => {
    const siteId = await 網站id('青禾官網')
    應失敗(await 呼叫工具('add_update', { siteId, body: '字'.repeat(5001) }), 'INVALID_ARGUMENT')
    expect(await db.select().from(updates)).toEqual([])
    // 剛好 5000 字可以
    expect((await 呼叫工具('add_update', { siteId, body: '字'.repeat(5000) })).isError).toBe(false)
  })

  it('網站不存在時失敗', async () => {
    應失敗(await 呼叫工具('add_update', { siteId: 不存在的id, body: 'x' }), 'NOT_FOUND')
    應失敗(await 呼叫工具('add_update', { projectId: 'bad', body: 'x' }), 'NOT_FOUND')
  })
})
