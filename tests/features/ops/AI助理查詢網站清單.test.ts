import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { credentials, settings, sites } from '@/db/schema'
import { encrypt } from '@/lib/crypto'
import type { AgentSite } from '@/server/agent/sites'
import { generateAgentToken, revokeAgentToken } from '@/server/agent/token'
import { createApiToken, revokeApiToken } from '@/server/api-tokens'

import { 有客戶, 有服務項目, 有網站 } from '../../support/given'

const OWNER = 'owner@example.com'

async function 查詢網站清單(token?: string) {
  const { GET } = await import('@/app/api/agent/sites/route')
  const response = await GET(
    new Request('https://site.test/api/agent/sites', {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
  )
  const raw = await response.text()
  return {
    status: response.status,
    raw,
    sites: ((JSON.parse(raw) as { sites?: AgentSite[] }).sites ?? []) as AgentSite[],
  }
}

const 管理者已產生AI助理權杖 = () => generateAgentToken(OWNER)

async function 服務項目有登入憑證(
  identifier: string,
  row: { label: string; url: string; username: string; secret: string },
) {
  const service = await db.query.services.findFirst({
    where: (s, { eq }) => eq(s.identifier, identifier),
  })
  const box = encrypt(row.secret)
  await db.insert(credentials).values({
    serviceId: service!.id,
    label: row.label,
    url: row.url,
    username: row.username,
    secretEncrypted: box.ciphertext,
    secretIv: box.iv,
    secretTag: box.tag,
  })
  return box
}

describe('AI 助理查詢網站清單', () => {
  beforeEach(async () => {
    await 有客戶('小森咖啡')
    const a = await 有網站('小森咖啡官網', '小森咖啡')
    await db
      .update(sites)
      .set({ primaryUrl: 'https://komori.example', stagingUrl: 'https://staging.komori.example' })
      .where(eq(sites.id, a.id))
    const b = await 有網站('小森咖啡訂位', '小森咖啡')
    await db.update(sites).set({ primaryUrl: 'https://book.example' }).where(eq(sites.id, b.id))
  })

  it('未帶權杖時回應 401', async () => {
    await 管理者已產生AI助理權杖()
    const r = await 查詢網站清單()
    expect(r.status).toBe(401)
    expect(r.sites).toEqual([])
  })

  it('權杖錯誤時回應 401', async () => {
    await 管理者已產生AI助理權杖()
    expect((await 查詢網站清單('sm_agent_wrong')).status).toBe(401)
  })

  it('尚未產生權杖時一律回應 401', async () => {
    expect((await 查詢網站清單('sm_agent_anything')).status).toBe(401)
    // 連「雜湊欄位是空的」這件事也不能被空權杖猜中
    expect((await 查詢網站清單('')).status).toBe(401)
  })

  it('帶正確權杖可取得網站清單', async () => {
    const token = await 管理者已產生AI助理權杖()
    await 有服務項目('小森咖啡官網', {
      type: 'hosting',
      identifier: 'Kinsta 方案',
      provider: 'Kinsta',
      expiresAt: '2027-06-30',
    })
    await 有服務項目('小森咖啡官網', {
      type: 'domain',
      identifier: 'komori.example',
      provider: 'Gandi',
      expiresAt: '2027-03-01',
    })

    const r = await 查詢網站清單(token)
    expect(r.status).toBe(200)
    expect(
      r.sites.map((s) => ({
        name: s.name,
        client: s.client,
        url: s.url,
        hosting: s.hosting.map((h) => h.provider),
      })),
    ).toEqual([
      { name: '小森咖啡官網', client: '小森咖啡', url: 'https://komori.example', hosting: ['Kinsta'] },
      { name: '小森咖啡訂位', client: '小森咖啡', url: 'https://book.example', hosting: [] },
    ])
  })

  it('沒有測試站的網站 stagingUrl 為空', async () => {
    const token = await 管理者已產生AI助理權杖()
    const r = await 查詢網站清單(token)
    expect(r.sites.map((s) => [s.name, s.stagingUrl])).toEqual([
      ['小森咖啡官網', 'https://staging.komori.example'],
      ['小森咖啡訂位', null],
    ])
  })

  it('有填主機 IP 的網站回傳 SFTP 連線資訊，沒填的為空', async () => {
    const token = await 管理者已產生AI助理權杖()
    await db
      .update(sites)
      .set({ sftpHost: '203.0.113.10', sftpPort: 2222, sftpUser: 'komori' })
      .where(eq(sites.name, '小森咖啡官網'))

    const r = await 查詢網站清單(token)
    expect(r.sites.map((s) => [s.name, s.sftp])).toEqual([
      ['小森咖啡官網', { host: '203.0.113.10', port: 2222, username: 'komori' }],
      ['小森咖啡訂位', null],
    ])
  })

  it('回應列出登入入口但不含密碼', async () => {
    const token = await 管理者已產生AI助理權杖()
    await 有服務項目('小森咖啡官網', {
      type: 'hosting',
      identifier: 'Kinsta 方案',
      provider: 'Kinsta',
      expiresAt: '2027-06-30',
    })
    const box = await 服務項目有登入憑證('Kinsta 方案', {
      label: 'WP 後台',
      url: 'https://komori.example/wp-admin',
      username: 'admin',
      secret: 'S3cret-P@ss!',
    })

    const r = await 查詢網站清單(token)
    expect(r.sites.find((s) => s.name === '小森咖啡官網')!.logins).toEqual([
      { label: 'WP 後台', url: 'https://komori.example/wp-admin', username: 'admin' },
    ])
    expect(r.raw).not.toContain('S3cret-P@ss!')
    // 回應內容不應包含任何憑證密文
    for (const part of [box.ciphertext, box.iv, box.tag]) {
      expect(r.raw).not.toContain(part)
    }
    expect(r.raw).not.toMatch(/secret|encrypted/i)
  })

  it('重新產生權杖後舊權杖失效', async () => {
    const oldToken = await 管理者已產生AI助理權杖()
    const newToken = await generateAgentToken(OWNER)
    expect(newToken).not.toBe(oldToken)
    expect((await 查詢網站清單(oldToken)).status).toBe(401)
    expect((await 查詢網站清單(newToken)).status).toBe(200)
  })

  it('撤銷權杖後回應 401', async () => {
    const token = await 管理者已產生AI助理權杖()
    await revokeAgentToken(OWNER)
    expect((await 查詢網站清單(token)).status).toBe(401)
  })

  it('資料庫不保存權杖明文', async () => {
    const token = await generateAgentToken(OWNER)
    const [row] = await db.select().from(settings)
    expect(JSON.stringify(row)).not.toContain(token)
    expect(row.agentTokenHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('不需登入：proxy 放行 /api/agent/*', async () => {
    const { proxy } = await import('@/proxy')
    const { NextRequest } = await import('next/server')
    const response = proxy(new NextRequest('https://site.test/api/agent/sites'))
    expect(response.headers.get('location')).toBeNull()
  })
  it('以 API 權杖也能查詢網站清單', async () => {
    const { token } = await createApiToken({ name: 'site-ops', scope: 'read' }, OWNER)
    const r = await 查詢網站清單(token)
    expect(r.status).toBe(200)
    expect(r.sites.map((s) => s.name)).toEqual(['小森咖啡官網', '小森咖啡訂位'])
    // 稽核看得出是哪支 API 權杖查的
    const log = await db.query.activityLogs.findFirst({ where: (l, { eq }) => eq(l.action, 'agent.sites_listed') })
    expect(log?.detail).toMatchObject({ apiToken: 'site-ops' })
  })

  it('已撤銷的 API 權杖查詢網站清單回應 401', async () => {
    const { token, id } = await createApiToken({ name: 'site-ops', scope: 'read' }, OWNER)
    await revokeApiToken(id!, OWNER)
    expect((await 查詢網站清單(token)).status).toBe(401)
  })

})
