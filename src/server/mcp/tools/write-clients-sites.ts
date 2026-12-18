import { z } from 'zod'

import { clientStatusEnum, contactRoleEnum, siteStatusEnum } from '@/db/schema'
import { createClient, createContact, updateClient, updateContact } from '@/server/clients'
import { createSite, updateSite } from '@/server/sites'
import type { AnyToolDef } from '../registry'
import { defineTool } from '../registry'
import { ensureOk } from '../result'

/**
 * 線 W1：客戶、聯絡人、網站寫入工具
 * （create_client、update_client、create_contact、update_contact、create_site、update_site）。
 *
 * 約定：
 *  - access: 'write'；一律呼叫服務層 @/server/clients、@/server/sites，actor 傳 ctx.actor（稽核由服務層記）。
 *  - 服務層結果用 ensureOk() 轉成錯誤；成功只回 id（不依賴 dto.ts）。
 *  - patch 語意：省略 = 不變；MCP 的 null（清空）轉成服務層的空字串。
 *  - 不提供刪除。
 */

/** MCP 的 null（清空）→ 服務層空字串；undefined（不變）原樣保留 */
function clearable(v: string | null | undefined): string | undefined {
  return v === null ? '' : v
}

/** 埠號：MCP 用數字，服務層吃字串 */
function portString(v: number | null | undefined): string | undefined {
  if (v === undefined) return undefined
  return v === null ? '' : String(v)
}

/** 物件每個值都套 clearable */
function clearAll<T extends Record<string, string | null | undefined>>(o: T) {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, clearable(v)])) as {
    [K in keyof T]: string | undefined
  }
}

const id = (what: string) => z.string().describe(`${what} id（UUID，可用讀取工具查）`)
const optText = (desc: string) => z.string().optional().describe(desc)
const patchText = (desc: string) =>
  z.string().nullable().optional().describe(`${desc}；省略 = 不變，null = 清空`)

/* ------------------------------------------------------------------ */
/* 客戶                                                                 */
/* ------------------------------------------------------------------ */

const CLIENT_FIELDS = {
  shortName: '簡稱',
  representative: '負責人',
  taxId: '統一編號（8 位數字）',
  phone: '電話',
  address: '地址',
  note: '備註（不要寫帳密，帳密請到後台的帳密欄位）',
} as const

const createClientTool = defineTool({
  name: 'create_client',
  access: 'write',
  description:
    '新增客戶。只有 name 必填；統一編號需 8 位數字。新增前建議先用 search / list_clients 確認沒有重複。回傳 { clientId }。',
  inputSchema: {
    name: z.string().describe('客戶名稱（公司或個人全名）'),
    shortName: optText(CLIENT_FIELDS.shortName),
    representative: optText(CLIENT_FIELDS.representative),
    taxId: optText(CLIENT_FIELDS.taxId),
    phone: optText(CLIENT_FIELDS.phone),
    address: optText(CLIENT_FIELDS.address),
    note: optText(CLIENT_FIELDS.note),
  },
  handler: async (args, ctx) => {
    const r = ensureOk(await createClient(args, ctx.actor))
    return { clientId: r.id }
  },
})

const updateClientTool = defineTool({
  name: 'update_client',
  access: 'write',
  description:
    '更新客戶（patch）：只改有傳的欄位，省略的維持原值，傳 null 清空。status 可設 active（往來中）或 inactive（停用；結束合作用這個，不提供刪除）。回傳 { ok, clientId }。',
  inputSchema: {
    clientId: id('客戶'),
    name: z.string().optional().describe('客戶名稱；省略 = 不變（不可清空）'),
    shortName: patchText(CLIENT_FIELDS.shortName),
    representative: patchText(CLIENT_FIELDS.representative),
    taxId: patchText(CLIENT_FIELDS.taxId),
    phone: patchText(CLIENT_FIELDS.phone),
    address: patchText(CLIENT_FIELDS.address),
    note: patchText(CLIENT_FIELDS.note),
    status: z.enum(clientStatusEnum.enumValues).optional().describe('active = 往來中、inactive = 停用'),
  },
  handler: async ({ clientId, name, status, ...rest }, ctx) => {
    ensureOk(await updateClient(clientId, { name, status, ...clearAll(rest) }, ctx.actor))
    return { ok: true, clientId }
  },
})

/* ------------------------------------------------------------------ */
/* 聯絡人                                                               */
/* ------------------------------------------------------------------ */

const ROLE_DESC = '角色：decision 決策者、finance 財務／請款、tech 技術、other 其他（預設）'
const RECEIVE_QUOTES_DESC = '是否接收報價單；true 時必須有 email'
const PRIMARY_DESC = '是否為主要聯絡人；設為 true 會取消同客戶其他人的主要身分（主要聯絡人只能一位）'

const createContactTool = defineTool({
  name: 'create_contact',
  access: 'write',
  description:
    '為客戶新增聯絡人。receiveQuotes 為 true 時必須有 email；isPrimary 為 true 會取代原本的主要聯絡人。回傳 { contactId, clientId }。',
  inputSchema: {
    clientId: id('客戶'),
    name: z.string().describe('聯絡人姓名'),
    role: z.enum(contactRoleEnum.enumValues).optional().describe(ROLE_DESC),
    email: optText('Email'),
    phone: optText('電話'),
    isPrimary: z.boolean().optional().describe(PRIMARY_DESC),
    receiveQuotes: z.boolean().optional().describe(RECEIVE_QUOTES_DESC),
  },
  handler: async (args, ctx) => {
    const r = ensureOk(await createContact(args, ctx.actor))
    return { contactId: r.id, clientId: args.clientId }
  },
})

const updateContactTool = defineTool({
  name: 'update_contact',
  access: 'write',
  description:
    '更新聯絡人（patch）：只改有傳的欄位，省略的維持原值，傳 null 清空。聯絡人不能換客戶。接收報價單的聯絡人不能沒有 email。回傳 { ok, contactId, clientId }。',
  inputSchema: {
    contactId: id('聯絡人'),
    name: z.string().optional().describe('姓名；省略 = 不變（不可清空）'),
    role: z
      .enum(contactRoleEnum.enumValues)
      .nullable()
      .optional()
      .describe(`${ROLE_DESC}；null = 改回 other`),
    email: patchText('Email'),
    phone: patchText('電話'),
    isPrimary: z.boolean().optional().describe(PRIMARY_DESC),
    receiveQuotes: z.boolean().optional().describe(RECEIVE_QUOTES_DESC),
  },
  handler: async ({ contactId, name, role, email, phone, isPrimary, receiveQuotes }, ctx) => {
    const r = ensureOk(
      await updateContact(
        contactId,
        { name, role: clearable(role), email: clearable(email), phone: clearable(phone), isPrimary, receiveQuotes },
        ctx.actor,
      ),
    )
    return { ok: true, contactId, clientId: r.clientId }
  },
})

/* ------------------------------------------------------------------ */
/* 網站                                                                 */
/* ------------------------------------------------------------------ */

const SITE_FIELDS = {
  primaryUrl: '正式站網址（http:// 或 https:// 開頭）',
  stagingUrl: '測試站網址（http:// 或 https:// 開頭）',
  cmsType: '系統類型，例如 WordPress、Shopify',
  dnsNote: 'DNS 備註（網域代管在哪、怎麼設定）',
  note: '備註（不要寫帳密，帳密請到後台的帳密欄位）',
  sftpHost: 'SFTP 主機（只填 IP 或主機名稱，不含 sftp://、帳號、埠號）',
  sftpUser: 'SFTP 帳號（不含空白；密碼不在這裡）',
} as const
const STATUS_DESC = '狀態：building 建置中、live 已上線、paused 暫停、closed 已結案'
const PORT_DESC = 'SFTP 埠號（1–65535）；填埠號或帳號就要一併填主機'
const port = z.number().int().min(1).max(65535)

const createSiteTool = defineTool({
  name: 'create_site',
  access: 'write',
  description:
    '為客戶新增網站。clientId、name 必填；status 預設 live。有 primaryUrl 會自動開啟存活監控。回傳 { siteId, monitorEnabled }。',
  inputSchema: {
    clientId: id('客戶'),
    name: z.string().describe('網站名稱'),
    primaryUrl: optText(SITE_FIELDS.primaryUrl),
    stagingUrl: optText(SITE_FIELDS.stagingUrl),
    cmsType: optText(SITE_FIELDS.cmsType),
    status: z.enum(siteStatusEnum.enumValues).optional().describe(`${STATUS_DESC}；預設 live`),
    dnsNote: optText(SITE_FIELDS.dnsNote),
    note: optText(SITE_FIELDS.note),
    sftpHost: optText(SITE_FIELDS.sftpHost),
    sftpPort: port.optional().describe(PORT_DESC),
    sftpUser: optText(SITE_FIELDS.sftpUser),
  },
  handler: async ({ sftpPort, ...rest }, ctx) => {
    const r = ensureOk(await createSite({ ...rest, sftpPort: portString(sftpPort) }, ctx.actor))
    return { siteId: r.id, monitorEnabled: !!rest.primaryUrl?.trim() }
  },
})

const updateSiteTool = defineTool({
  name: 'update_site',
  access: 'write',
  description:
    '更新網站（patch）：只改有傳的欄位，省略的維持原值，傳 null 清空。網站不能換客戶。monitorEnabled 開啟存活監控時必須有網址；要清空網址請同時傳 monitorEnabled: false。回傳 { ok, siteId }。',
  inputSchema: {
    siteId: id('網站'),
    name: z.string().optional().describe('網站名稱；省略 = 不變（不可清空）'),
    primaryUrl: patchText(SITE_FIELDS.primaryUrl),
    stagingUrl: patchText(SITE_FIELDS.stagingUrl),
    cmsType: patchText(SITE_FIELDS.cmsType),
    status: z.enum(siteStatusEnum.enumValues).optional().describe(STATUS_DESC),
    dnsNote: patchText(SITE_FIELDS.dnsNote),
    note: patchText(SITE_FIELDS.note),
    sftpHost: patchText(SITE_FIELDS.sftpHost),
    sftpPort: port.nullable().optional().describe(`${PORT_DESC}；null = 清空`),
    sftpUser: patchText(SITE_FIELDS.sftpUser),
    monitorEnabled: z.boolean().optional().describe('是否開啟存活監控'),
  },
  handler: async ({ siteId, name, status, sftpPort, monitorEnabled, ...rest }, ctx) => {
    ensureOk(
      await updateSite(
        siteId,
        { name, status, monitorEnabled, sftpPort: portString(sftpPort), ...clearAll(rest) },
        ctx.actor,
      ),
    )
    return { ok: true, siteId }
  },
})

export const writeClientSiteTools: AnyToolDef[] = [
  createClientTool,
  updateClientTool,
  createContactTool,
  updateContactTool,
  createSiteTool,
  updateSiteTool,
]
