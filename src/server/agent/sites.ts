import { asc } from 'drizzle-orm'

import { db } from '@/db'
import { sites } from '@/db/schema'

/**
 * 給 AI 助理看的網站清單。
 *
 * 用途是讓助理知道「有哪些網站、放在哪台主機、有沒有測試站、有哪些登入入口」，
 * 所以只挑這些欄位逐一列出，而不是把資料列整個吐出去：
 * - 不含任何密碼、EPP Code（連密文都不給）
 * - 不含售價、成本、報價、聯絡人
 * - 不含自由填寫的備註（裡面可能順手記了帳密）
 */

export type AgentSite = {
  id: string
  name: string
  client: string
  status: 'building' | 'live' | 'paused' | 'closed'
  url: string | null
  /** 沒有測試站時為 null：這種網站的變更只能直接動正式站 */
  stagingUrl: string | null
  /**
   * 只能用 SFTP 維護的網站（例如路可）的連線資訊；沒填主機 IP 時為 null。
   * 密碼不在這裡，由操作的人放在自己電腦上。
   */
  sftp: { host: string; port: number | null; username: string | null } | null
  cms: string | null
  dnsNote: string | null
  /** 使用中的主機服務項目；provider 即主機商（A2、Kinsta…） */
  hosting: { name: string; provider: string | null; account: string | null }[]
  /** 有哪些登入入口。密碼不在這裡，需要時由管理者到後台查看 */
  logins: { label: string; url: string | null; username: string | null }[]
  monitor: {
    enabled: boolean
    /** 最近一次存活檢查結果；沒檢查過為 null */
    up: boolean | null
    consecutiveFailures: number
  }
}

export async function listSitesForAgent(): Promise<AgentSite[]> {
  const rows = await db.query.sites.findMany({
    orderBy: [asc(sites.name)],
    with: {
      client: { columns: { name: true } },
      services: {
        columns: {
          type: true,
          identifier: true,
          provider: true,
          providerAccount: true,
          status: true,
        },
        with: {
          credentials: { columns: { label: true, url: true, username: true } },
        },
      },
    },
  })

  return rows.map((site) => ({
    id: site.id,
    name: site.name,
    client: site.client.name,
    status: site.status,
    url: site.primaryUrl,
    stagingUrl: site.stagingUrl,
    sftp: site.sftpHost
      ? { host: site.sftpHost, port: site.sftpPort, username: site.sftpUser }
      : null,
    cms: site.cmsType,
    dnsNote: site.dnsNote,
    hosting: site.services
      .filter((s) => s.type === 'hosting' && s.status === 'active')
      .map((s) => ({
        name: s.identifier,
        provider: s.provider,
        account: s.providerAccount,
      })),
    logins: site.services.flatMap((s) =>
      s.credentials.map((c) => ({
        label: c.label,
        url: c.url,
        username: c.username,
      })),
    ),
    monitor: {
      enabled: site.monitorEnabled,
      up: site.lastUptimeOk,
      consecutiveFailures: site.consecutiveFailures,
    },
  }))
}
