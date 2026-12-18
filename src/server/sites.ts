import { eq } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { clients, sites, siteStatusEnum } from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { fail, formError, type ActionState } from '@/server/actions/helpers'

/**
 * 網站的業務邏輯（驗證 + 寫入 + 稽核）。
 * 不碰 FormData、快取與 redirect：後台 Server Action 與 MCP 工具都呼叫這裡。
 *
 * 輸入沿用「表單字串」慣例：空字串 = 清空該欄位（sftpPort 也是字串）。
 * update 是 patch：沒傳（undefined）的欄位維持原值；網站不能換客戶。
 */

const isUuid = (v: string) => z.uuid().safeParse(v).success

/** SFTP 連線資訊：三個都選填，空字串代表沒填 */
const sftpFields = {
  sftpHost: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || /^[A-Za-z0-9.:-]+$/.test(v),
      '主機 IP 只填 IP 或主機名稱，不含 sftp://、帳號與埠號',
    ),
  sftpPort: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || (/^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535),
      'SFTP 埠號需為 1–65535 的數字',
    ),
  sftpUser: z
    .string()
    .trim()
    .refine((v) => !/\s/.test(v), 'SFTP 帳號不可含空白'),
}

const siteSchema = z
  .object({
    clientId: z.string().uuid(),
    name: z.string().trim().min(1, '請填寫網站名稱'),
    primaryUrl: z
      .string()
      .trim()
      .refine((v) => v === '' || /^https?:\/\/.+/.test(v), '網址需以 http:// 或 https:// 開頭'),
    stagingUrl: z
      .string()
      .trim()
      .refine(
        (v) => v === '' || /^https?:\/\/.+/.test(v),
        '測試站網址需以 http:// 或 https:// 開頭',
      ),
    cmsType: z.string().trim(),
    status: z.enum(siteStatusEnum.enumValues),
    dnsNote: z.string().trim(),
    note: z.string().trim(),
    ...sftpFields,
  })
  .refine((d) => d.sftpHost !== '' || (d.sftpPort === '' && d.sftpUser === ''), {
    message: '填了 SFTP 埠號或帳號，就要一併填主機 IP',
    path: ['sftpHost'],
  })

type Validated = z.infer<typeof siteSchema>

export type SiteInput = {
  clientId: string
  name: string
  primaryUrl?: string
  stagingUrl?: string
  cmsType?: string
  /** building / live / paused / closed，預設 live */
  status?: string
  dnsNote?: string
  note?: string
  sftpHost?: string
  sftpPort?: string
  sftpUser?: string
}

export type SitePatch = Partial<Omit<SiteInput, 'clientId'>> & { monitorEnabled?: boolean }

function siteColumns(d: Validated) {
  return {
    name: d.name,
    primaryUrl: d.primaryUrl || null,
    stagingUrl: d.stagingUrl || null,
    cmsType: d.cmsType || null,
    status: d.status,
    dnsNote: d.dnsNote || null,
    note: d.note || null,
    sftpHost: d.sftpHost || null,
    sftpPort: d.sftpPort ? Number(d.sftpPort) : null,
    sftpUser: d.sftpUser || null,
  }
}

export async function createSite(
  input: SiteInput,
  actor: string,
): Promise<ActionState & { id?: string }> {
  const parsed = siteSchema.safeParse({
    clientId: input.clientId,
    name: input.name,
    primaryUrl: input.primaryUrl ?? '',
    stagingUrl: input.stagingUrl ?? '',
    cmsType: input.cmsType ?? '',
    status: input.status || 'live',
    dnsNote: input.dnsNote ?? '',
    note: input.note ?? '',
    sftpHost: input.sftpHost ?? '',
    sftpPort: input.sftpPort ?? '',
    sftpUser: input.sftpUser ?? '',
  })
  if (!parsed.success) return formError(parsed.error)

  const d = parsed.data
  const client = await db.query.clients.findFirst({
    where: eq(clients.id, d.clientId),
    columns: { id: true },
  })
  if (!client) return fail('NOT_FOUND', '找不到這個客戶')

  const [row] = await db
    .insert(sites)
    .values({
      clientId: d.clientId,
      ...siteColumns(d),
      // 新網站預設開啟存活監控；沒網址就沒東西可探測
      monitorEnabled: !!d.primaryUrl,
    })
    .returning()

  await logActivity(actor, 'site.created', 'site', row.id, { name: row.name })
  return { ok: true, id: row.id }
}

export async function updateSite(
  id: string,
  patch: SitePatch,
  actor: string,
): Promise<ActionState & { clientId?: string }> {
  if (!isUuid(id)) return fail('NOT_FOUND', '找不到這個網站')
  const current = await db.query.sites.findFirst({ where: eq(sites.id, id) })
  if (!current) return fail('NOT_FOUND', '找不到這個網站')

  const parsed = siteSchema.safeParse({
    clientId: current.clientId,
    name: patch.name ?? current.name,
    primaryUrl: patch.primaryUrl ?? current.primaryUrl ?? '',
    stagingUrl: patch.stagingUrl ?? current.stagingUrl ?? '',
    cmsType: patch.cmsType ?? current.cmsType ?? '',
    status: patch.status ?? current.status,
    dnsNote: patch.dnsNote ?? current.dnsNote ?? '',
    note: patch.note ?? current.note ?? '',
    sftpHost: patch.sftpHost ?? current.sftpHost ?? '',
    sftpPort: patch.sftpPort ?? (current.sftpPort === null ? '' : String(current.sftpPort)),
    sftpUser: patch.sftpUser ?? current.sftpUser ?? '',
  })
  if (!parsed.success) return formError(parsed.error)

  const d = parsed.data
  const monitorEnabled = patch.monitorEnabled ?? current.monitorEnabled

  if (monitorEnabled && !d.primaryUrl) {
    return fail('INVALID_ARGUMENT', '要開啟存活監控，必須先填寫網站網址')
  }

  await db
    .update(sites)
    .set({ ...siteColumns(d), monitorEnabled, updatedAt: new Date() })
    .where(eq(sites.id, id))

  await logActivity(actor, 'site.updated', 'site', id)
  return { ok: true, clientId: current.clientId }
}

/** 服務項目會一併 cascade 刪除，但報價單的 FK 是 restrict，會擋住 */
export async function deleteSite(id: string, clientId: string, actor: string): Promise<ActionState> {
  try {
    await db.delete(sites).where(eq(sites.id, id))
  } catch {
    return {
      error:
        '這個網站已有報價單紀錄，無法刪除。若已結束服務，請將狀態改為「已結案」以保留歷史資料。',
    }
  }

  await logActivity(actor, 'site.deleted', 'site', id, { clientId })
  return { ok: true }
}
