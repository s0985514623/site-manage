import { asc } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { db } from '@/db'
import { activityLogs, apiTokens, settings } from '@/db/schema'
import { generateAgentToken } from '@/server/agent/token'
import { createApiToken, listApiTokens, revokeApiToken } from '@/server/api-tokens'
import { handleMcpPost } from '@/server/mcp/handler'
import { defineTool, runTool, type AnyToolDef } from '@/server/mcp/registry'
import { ToolError } from '@/server/mcp/result'
import { createMcpServer } from '@/server/mcp/server'
import { ALL_TOOLS } from '@/server/mcp/tools'

import { 今天是 } from '../../support/clock'

const OWNER = 'owner@example.com'

type RpcResponse = {
  status: number
  raw: string
  json: {
    result?: {
      tools?: { name: string }[]
      content?: { type: string; text: string }[]
      isError?: boolean
    }
    error?: { code: number; message: string }
  }
}

async function 送出MCP請求(opts: {
  token?: string
  body?: string
  method?: 'POST' | 'GET'
  tools?: readonly AnyToolDef[]
}): Promise<RpcResponse> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  const request = new Request('https://site.test/api/mcp', {
    method: opts.method ?? 'POST',
    headers,
    body: opts.method === 'GET' ? undefined : opts.body,
  })

  let response: Response
  if (opts.method === 'GET') {
    const { GET } = await import('@/app/api/mcp/route')
    response = await GET()
  } else if (opts.tools) {
    response = await handleMcpPost(request, opts.tools)
  } else {
    const { POST } = await import('@/app/api/mcp/route')
    response = await POST(request)
  }
  const raw = await response.text()
  return { status: response.status, raw, json: raw ? JSON.parse(raw) : {} }
}

const rpc = (method: string, params: unknown = {}) =>
  JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })

function 列出MCP工具(token?: string, tools?: readonly AnyToolDef[]) {
  return 送出MCP請求({ token, body: rpc('tools/list'), tools })
}

function 呼叫工具(token: string, name: string, tools: readonly AnyToolDef[], args = {}) {
  return 送出MCP請求({ token, body: rpc('tools/call', { name, arguments: args }), tools })
}

const 工具名稱 = (r: RpcResponse) => (r.json.result?.tools ?? []).map((t) => t.name)
const 工具文字 = (r: RpcResponse) => r.json.result?.content?.[0]?.text ?? ''

async function 管理者已產生API權杖(name: string, scope: 'read' | 'read_write') {
  const r = await createApiToken({ name, scope }, OWNER)
  expect(r.ok).toBe(true)
  return r.token!
}

async function 權杖id(name: string) {
  const row = await db.query.apiTokens.findFirst({ where: (t, { eq }) => eq(t.name, name) })
  return row!.id
}

async function API權杖清單() {
  return (await listApiTokens()).map((t) => ({ name: t.name, scope: t.scope, revoked: t.revokedAt !== null }))
}

async function 稽核紀錄() {
  return db.select().from(activityLogs).orderBy(asc(activityLogs.createdAt))
}

/** 「MCP 有讀取工具 test_read 與寫入工具 test_write」：記下寫入工具有沒有被執行 */
function 測試工具() {
  const state = { written: false }
  const tools: AnyToolDef[] = [
    ...ALL_TOOLS,
    defineTool({
      name: 'test_read',
      access: 'read',
      description: '測試用讀取工具',
      inputSchema: {},
      handler: async () => ({ items: [{ secret: 'SECRET-ROW-1' }, { secret: 'SECRET-ROW-2' }, { secret: 'SECRET-ROW-3' }] }),
    }),
    defineTool({
      name: 'test_write',
      access: 'write',
      description: '測試用寫入工具',
      inputSchema: {},
      handler: async (_args, ctx) => {
        state.written = true
        const { logActivity } = await import('@/lib/activity')
        await logActivity(ctx.actor, 'test.written')
        return { ok: true }
      },
    }),
    defineTool({
      name: 'test_fail',
      access: 'read',
      description: '測試用：回傳領域錯誤',
      inputSchema: {},
      handler: async () => {
        throw new ToolError('找不到這個客戶', 'NOT_FOUND')
      },
    }),
    defineTool({
      name: 'test_crash',
      access: 'read',
      description: '測試用：非預期例外',
      inputSchema: {},
      handler: async () => {
        throw new Error('connection refused at 10.0.0.5:5432 password=hunter2')
      },
    }),
  ]
  return { tools, state }
}

describe('MCP 權杖與驗證', () => {
  /* ---------------- 產生權杖的參數 ---------------- */

  it('權杖名稱空白時無法產生', async () => {
    const r = await createApiToken({ name: '  ', scope: 'read' }, OWNER)
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(await db.select().from(apiTokens)).toHaveLength(0)
  })

  it('權限不是唯讀或讀寫時無法產生', async () => {
    const r = await createApiToken({ name: 'Orca', scope: 'admin' }, OWNER)
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(await db.select().from(apiTokens)).toHaveLength(0)
  })

  it('權杖名稱與既有權杖相同時無法產生', async () => {
    await 管理者已產生API權杖('Orca', 'read')
    const r = await createApiToken({ name: 'Orca', scope: 'read_write' }, OWNER)
    expect(r).toMatchObject({ violationType: 'INVALID_ARGUMENT' })
    expect(r.token).toBeUndefined()
    // 前後空白去掉後也算同名
    expect((await createApiToken({ name: ' Orca ', scope: 'read' }, OWNER)).violationType).toBe('INVALID_ARGUMENT')
    expect(await db.select().from(apiTokens)).toHaveLength(1)
  })

  it('權杖名稱與已撤銷的權杖相同時也無法產生', async () => {
    await 管理者已產生API權杖('Orca', 'read')
    await revokeApiToken(await 權杖id('Orca'), OWNER)
    const r = await createApiToken({ name: 'Orca', scope: 'read' }, OWNER)
    expect(r.violationType).toBe('INVALID_ARGUMENT')
    expect(await db.select().from(apiTokens)).toHaveLength(1)
  })

  /* ---------------- 明文只回傳一次 ---------------- */

  it('產生權杖後只回傳一次明文，資料庫不保存明文', async () => {
    const token = await 管理者已產生API權杖('Orca 讀寫', 'read_write')
    expect(token.startsWith('sm_api_')).toBe(true)

    const rows = await db.select().from(apiTokens)
    const settingRows = await db.select().from(settings)
    expect(JSON.stringify([rows, settingRows])).not.toContain(token)
    expect(rows[0].tokenHash).toHaveLength(64)

    expect(await API權杖清單()).toEqual([{ name: 'Orca 讀寫', scope: 'read_write', revoked: false }])
    // 列表不帶雜湊
    expect(JSON.stringify(await listApiTokens())).not.toContain(rows[0].tokenHash)
  })

  it('可以同時有多支權杖且各自有效', async () => {
    const a = await 管理者已產生API權杖('Orca 唯讀', 'read')
    const b = await 管理者已產生API權杖('Orca 讀寫', 'read_write')
    expect((await 列出MCP工具(a)).status).toBe(200)
    expect((await 列出MCP工具(b)).status).toBe(200)
  })

  /* ---------------- 401 ---------------- */

  it('未帶權杖時回應 401', async () => {
    await 管理者已產生API權杖('Orca', 'read')
    const r = await 列出MCP工具()
    expect(r.status).toBe(401)
    expect(r.json.result).toBeUndefined()
  })

  it('權杖錯誤時回應 401', async () => {
    await 管理者已產生API權杖('Orca', 'read')
    expect((await 列出MCP工具('sm_api_wrong')).status).toBe(401)
  })

  it('權杖錯誤時不解析請求內容', async () => {
    // 不是 JSON：若先解析 body 會回 400，必須先擋在 401
    const r = await 送出MCP請求({ token: 'sm_api_wrong', body: '{not json' })
    expect(r.status).toBe(401)
  })

  it('舊的 AI 助理權杖不能連線 MCP', async () => {
    const legacy = await generateAgentToken(OWNER)
    expect((await 列出MCP工具(legacy)).status).toBe(401)
  })

  it('不需登入：proxy 放行 /api/mcp', async () => {
    const { proxy } = await import('@/proxy')
    const { NextRequest } = await import('next/server')
    const response = proxy(new NextRequest('https://site.test/api/mcp', { method: 'POST' }))
    expect(response.headers.get('location')).toBeNull()
  })

  /* ---------------- 405 ---------------- */

  it('以 GET 連線回應 405', async () => {
    const token = await 管理者已產生API權杖('Orca', 'read')
    const r = await 送出MCP請求({ token, method: 'GET' })
    expect(r.status).toBe(405)
  })

  /* ---------------- 413 ---------------- */

  it('Content-Length 超過 256KB 時回應 413', async () => {
    const token = await 管理者已產生API權杖('Orca', 'read')
    const body = rpc('tools/list') + ' '.repeat(300 * 1024)
    const r = await 送出MCP請求({ token, body })
    expect(r.status).toBe(413)
  })

  it('未帶 Content-Length 的分段請求超過 256KB 時回應 413', async () => {
    const token = await 管理者已產生API權杖('Orca', 'read')
    const CHUNK = 64 * 1024
    const TOTAL_CHUNKS = 20 // 1.25MB
    let pulled = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1
        controller.enqueue(new Uint8Array(CHUNK).fill(32))
        if (pulled === TOTAL_CHUNKS) controller.close()
      },
    })
    const request = new Request('https://site.test/api/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit)
    expect(request.headers.get('content-length')).toBeNull()

    const response = await handleMcpPost(request)
    expect(response.status).toBe(413)
    // 超過上限就停：256KB / 64KB = 4 塊，第 5 塊超過；不會把 20 塊讀完
    expect(pulled).toBeLessThan(TOTAL_CHUNKS)
    expect(pulled).toBeLessThanOrEqual(6)
  })

  it('Content-Length 謊報時以實際讀到的內容計算', async () => {
    const token = await 管理者已產生API權杖('Orca', 'read')
    const big = new TextEncoder().encode(' '.repeat(300 * 1024))
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(big)
        controller.close()
      },
    })
    const request = new Request('https://site.test/api/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': '100' },
      body: stream,
      duplex: 'half',
    } as RequestInit)
    expect(request.headers.get('content-length')).toBe('100')
    expect((await handleMcpPost(request)).status).toBe(413)
  })

  /* ---------------- id 格式 ---------------- */

  it('所有工具的 id 參數格式不正確時都回應 NOT_FOUND', async () => {
    const ctx = { tokenId: 'x', tokenName: 'Orca', scope: 'read_write' as const, actor: 'mcp:Orca' }
    const BAD = 'not-a-uuid'
    const checked: string[] = []
    for (const def of ALL_TOOLS) {
      // 名稱以 Id 結尾的參數都要是 UUID 型 id（統一編號 taxId 除外）；新增的 id 參數沒加進 ID_LABEL 會在這裡失敗
      const idKeys = Object.keys(def.inputSchema).filter((k) => k.endsWith('Id') && k !== 'taxId')
      for (const key of idKeys) {
        const r = await runTool(def, { [key]: BAD }, ctx)
        expect(r.isError, `${def.name}.${key}`).toBe(true)
        expect((r.content[0] as { text: string }).text, `${def.name}.${key}`).toMatch(/（NOT_FOUND）$/)
        checked.push(`${def.name}.${key}`)
      }
    }
    // 巢狀：報價明細的方案範本
    const createQuote = ALL_TOOLS.find((t) => t.name === 'create_quote')!
    const nested = await runTool(createQuote, { items: [{ planId: BAD }] }, ctx)
    expect((nested.content[0] as { text: string }).text).toBe('找不到這個方案範本（NOT_FOUND）')
    expect(checked.length).toBeGreaterThanOrEqual(20)

    // 走完整 HTTP 也一樣（SDK 驗證參數後才到 registry）
    const token = await 管理者已產生API權杖('Orca', 'read')
    const http = await 呼叫工具(token, 'get_client', ALL_TOOLS, { clientId: BAD })
    expect(工具文字(http)).toBe('找不到這個客戶（NOT_FOUND）')
    // 不合法的 id 不寫 mcp.read（沒有真的讀資料）
    expect((await 稽核紀錄()).filter((l) => l.action === 'mcp.read')).toEqual([])
  })

  /* ---------------- 工具清單依權限過濾 ---------------- */

  it('有效權杖可取得工具清單', async () => {
    const token = await 管理者已產生API權杖('Orca', 'read')
    const r = await 列出MCP工具(token)
    expect(r.status).toBe(200)
    expect(工具名稱(r)).toContain('whoami')

    // whoami 回傳權杖身分（spike：真的能透過 HTTP 呼叫工具）
    const who = await 呼叫工具(token, 'whoami', ALL_TOOLS)
    expect(JSON.parse(工具文字(who))).toMatchObject({ tokenName: 'Orca', scope: 'read' })
  })

  it('唯讀權杖的工具清單沒有寫入工具', async () => {
    const { tools } = 測試工具()
    const token = await 管理者已產生API權杖('Orca', 'read')
    const names = 工具名稱(await 列出MCP工具(token, tools))
    expect(names).toContain('test_read')
    expect(names).not.toContain('test_write')
  })

  it('讀寫權杖的工具清單包含寫入工具', async () => {
    const { tools } = 測試工具()
    const token = await 管理者已產生API權杖('Orca', 'read_write')
    const names = 工具名稱(await 列出MCP工具(token, tools))
    expect(names).toContain('test_read')
    expect(names).toContain('test_write')
  })

  it('唯讀權杖呼叫寫入工具會失敗', async () => {
    const { tools, state } = 測試工具()
    const token = await 管理者已產生API權杖('Orca', 'read')
    const r = await 呼叫工具(token, 'test_write', tools)
    // 工具沒註冊：SDK 回 isError 結果或 JSON-RPC 錯誤，兩者都算失敗
    expect(r.json.result?.isError === true || r.json.error !== undefined).toBe(true)
    expect(state.written).toBe(false)
  })

  it('工具清單沒有任何刪除工具', async () => {
    const token = await 管理者已產生API權杖('Orca', 'read_write')
    const names = 工具名稱(await 列出MCP工具(token))
    expect(names.length).toBeGreaterThan(0)
    expect(names.filter((n) => n.startsWith('delete_'))).toEqual([])
    // 註冊時也擋：之後誰加了 delete_ 工具會直接爆
    const bad = defineTool({ name: 'delete_client', access: 'write', description: 'x', inputSchema: {}, handler: async () => null })
    const ctx = { tokenId: 'x', tokenName: 'Orca', scope: 'read_write' as const, actor: 'mcp:Orca' }
    expect(() => createMcpServer(ctx, [bad])).toThrow('v1 不開放刪除工具')
  })

  it('整合後工具清單：17 支讀取（16 支線 R ＋ whoami）、13 支寫入，共 30 支', async () => {
    const rw = 工具名稱(await 列出MCP工具(await 管理者已產生API權杖('RW', 'read_write'))).sort()
    const ro = 工具名稱(await 列出MCP工具(await 管理者已產生API權杖('RO', 'read'))).sort()
    const writes = rw.filter((n) => !ro.includes(n))
    expect(ro).toEqual([
      'get_client', 'get_invoice_period', 'get_project', 'get_quote', 'get_site',
      'list_activity', 'list_clients', 'list_contacts', 'list_milestones', 'list_projects',
      'list_quotes', 'list_reference_data', 'list_services', 'list_sites', 'list_updates',
      'search', 'whoami',
    ])
    expect(writes).toEqual([
      'add_milestone', 'add_update', 'create_client', 'create_contact', 'create_project',
      'create_quote', 'create_site', 'update_client', 'update_contact', 'update_milestone',
      'update_project', 'update_quote', 'update_site',
    ])
    expect(rw).toHaveLength(30)
    expect(writes).toHaveLength(13)
    expect(rw.filter((n) => n.startsWith('delete_'))).toEqual([])
  })

  /* ---------------- 撤銷 ---------------- */

  it('撤銷權杖後回應 401', async () => {
    const token = await 管理者已產生API權杖('Orca', 'read')
    expect((await revokeApiToken(await 權杖id('Orca'), OWNER)).ok).toBe(true)
    expect((await 列出MCP工具(token)).status).toBe(401)
    expect(await API權杖清單()).toEqual([{ name: 'Orca', scope: 'read', revoked: true }])
  })

  it('撤銷一支權杖不影響其他權杖', async () => {
    await 管理者已產生API權杖('Orca 唯讀', 'read')
    const b = await 管理者已產生API權杖('Orca 讀寫', 'read_write')
    await revokeApiToken(await 權杖id('Orca 唯讀'), OWNER)
    expect((await 列出MCP工具(b)).status).toBe(200)
  })

  it('撤銷不存在的權杖', async () => {
    expect((await revokeApiToken('00000000-0000-4000-8000-000000000000', OWNER)).violationType).toBe('NOT_FOUND')
    expect((await revokeApiToken('not-a-uuid', OWNER)).violationType).toBe('NOT_FOUND')
    // 已撤銷的再撤銷一次也是 NOT_FOUND
    await 管理者已產生API權杖('Orca', 'read')
    const id = await 權杖id('Orca')
    await revokeApiToken(id, OWNER)
    expect((await revokeApiToken(id, OWNER)).violationType).toBe('NOT_FOUND')
  })

  /* ---------------- 最後使用時間 ---------------- */

  it('呼叫後記錄最後使用時間', async () => {
    const token = await 管理者已產生API權杖('Orca', 'read')
    expect((await listApiTokens())[0].lastUsedAt).toBeNull()
    今天是('2026-12-18', '10:00')
    await 列出MCP工具(token)
    const [row] = await listApiTokens()
    expect(row.lastUsedAt?.toISOString()).toBe(new Date('2026-12-18T10:00:00+08:00').toISOString())
  })

  /* ---------------- 稽核 ---------------- */

  it('產生與撤銷權杖寫入稽核紀錄', async () => {
    await 管理者已產生API權杖('Orca', 'read')
    await revokeApiToken(await 權杖id('Orca'), OWNER)
    const logs = await 稽核紀錄()
    expect(logs.map((l) => ({ actor: l.actor, action: l.action }))).toEqual([
      { actor: OWNER, action: 'api_token.created' },
      { actor: OWNER, action: 'api_token.revoked' },
    ])
  })

  it('讀取工具每次呼叫記一筆 mcp.read', async () => {
    const { tools } = 測試工具()
    const token = await 管理者已產生API權杖('Orca', 'read')
    await 呼叫工具(token, 'test_read', tools)
    const reads = (await 稽核紀錄()).filter((l) => l.action === 'mcp.read')
    expect(reads.map((l) => ({ actor: l.actor, detail: l.detail }))).toEqual([
      { actor: 'mcp:Orca', detail: { tool: 'test_read', count: 3 } },
    ])
    expect(JSON.stringify(await 稽核紀錄())).not.toContain('SECRET-ROW')
  })

  it('寫入工具以 mcp:<權杖名稱> 為操作者', async () => {
    const { tools, state } = 測試工具()
    const token = await 管理者已產生API權杖('Orca 讀寫', 'read_write')
    const r = await 呼叫工具(token, 'test_write', tools)
    expect(r.json.result?.isError).toBeFalsy()
    expect(state.written).toBe(true)
    const written = (await 稽核紀錄()).filter((l) => l.action === 'test.written')
    expect(written.map((l) => l.actor)).toEqual(['mcp:Orca 讀寫'])
    // 寫入工具不另外記 mcp.read
    expect((await 稽核紀錄()).filter((l) => l.action === 'mcp.read')).toEqual([])
  })

  /* ---------------- 錯誤格式 ---------------- */

  it('工具回傳領域錯誤時標示失敗並附上原因', async () => {
    const { tools } = 測試工具()
    const token = await 管理者已產生API權杖('Orca', 'read')
    const r = await 呼叫工具(token, 'test_fail', tools)
    expect(r.json.result?.isError).toBe(true)
    expect(工具文字(r)).toBe('找不到這個客戶（NOT_FOUND）')
  })

  it('工具發生非預期例外時只回傳系統錯誤', async () => {
    const { tools } = 測試工具()
    const token = await 管理者已產生API權杖('Orca', 'read')
    const r = await 呼叫工具(token, 'test_crash', tools)
    expect(r.json.result?.isError).toBe(true)
    expect(工具文字(r)).toBe('系統錯誤，請稍後再試')
    expect(r.raw).not.toContain('hunter2')
  })
})
