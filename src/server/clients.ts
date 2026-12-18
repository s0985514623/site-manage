import { and, eq } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { clients, contactRoleEnum, contacts, projects, quotes } from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { fail, formError, type ActionState } from '@/server/actions/helpers'

/**
 * 客戶與聯絡人的業務邏輯（驗證 + 寫入 + 稽核）。
 * 不碰 FormData、快取與 redirect：後台 Server Action 與 MCP 工具都呼叫這裡。
 *
 * 輸入沿用「表單字串」慣例：空字串 = 清空該欄位。
 * update 是 patch：沒傳（undefined）的欄位維持原值。
 */

const isUuid = (v: string) => z.uuid().safeParse(v).success

const clientSchema = z.object({
  name: z.string().trim().min(1, '請填寫客戶名稱'),
  shortName: z.string().trim(),
  representative: z.string().trim(),
  taxId: z
    .string()
    .trim()
    .refine((v) => v === '' || /^\d{8}$/.test(v), '統一編號需為 8 位數字'),
  phone: z.string().trim(),
  address: z.string().trim(),
  note: z.string().trim(),
})

export type ClientInput = {
  name: string
  shortName?: string
  representative?: string
  taxId?: string
  phone?: string
  address?: string
  note?: string
}

export type ClientPatch = Partial<ClientInput> & { status?: 'active' | 'inactive' }

function clientColumns(d: z.infer<typeof clientSchema>) {
  return {
    name: d.name,
    shortName: d.shortName || null,
    representative: d.representative || null,
    taxId: d.taxId || null,
    phone: d.phone || null,
    address: d.address || null,
    note: d.note || null,
  }
}

export async function createClient(
  input: ClientInput,
  actor: string,
): Promise<ActionState & { id?: string }> {
  const parsed = clientSchema.safeParse({
    name: input.name,
    shortName: input.shortName ?? '',
    representative: input.representative ?? '',
    taxId: input.taxId ?? '',
    phone: input.phone ?? '',
    address: input.address ?? '',
    note: input.note ?? '',
  })
  if (!parsed.success) return formError(parsed.error)

  const [row] = await db.insert(clients).values(clientColumns(parsed.data)).returning()
  await logActivity(actor, 'client.created', 'client', row.id, { name: row.name })
  return { ok: true, id: row.id }
}

export async function updateClient(
  id: string,
  patch: ClientPatch,
  actor: string,
): Promise<ActionState> {
  if (!isUuid(id)) return fail('NOT_FOUND', '找不到這個客戶')
  const current = await db.query.clients.findFirst({ where: eq(clients.id, id) })
  if (!current) return fail('NOT_FOUND', '找不到這個客戶')

  const parsed = clientSchema.safeParse({
    name: patch.name ?? current.name,
    shortName: patch.shortName ?? current.shortName ?? '',
    representative: patch.representative ?? current.representative ?? '',
    taxId: patch.taxId ?? current.taxId ?? '',
    phone: patch.phone ?? current.phone ?? '',
    address: patch.address ?? current.address ?? '',
    note: patch.note ?? current.note ?? '',
  })
  if (!parsed.success) return formError(parsed.error)
  const status = patch.status ?? current.status
  if (status !== 'active' && status !== 'inactive') {
    return fail('INVALID_ARGUMENT', '客戶狀態不正確')
  }

  await db
    .update(clients)
    .set({ ...clientColumns(parsed.data), status, updatedAt: new Date() })
    .where(eq(clients.id, id))

  await logActivity(actor, 'client.updated', 'client', id)
  return { ok: true }
}

export async function deleteClient(id: string, actor: string): Promise<ActionState> {
  if (!isUuid(id)) return fail('NOT_FOUND', '找不到這個客戶')

  /**
   * 報價單是財務紀錄，刪客戶會被 FK 的 onDelete: restrict 擋下。
   * 與其讓使用者撞上資料庫錯誤，不如先說清楚該怎麼做。
   */
  const existingQuotes = await db
    .select({ id: quotes.id })
    .from(quotes)
    .where(eq(quotes.clientId, id))
    .limit(1)

  if (existingQuotes.length > 0) {
    return {
      error:
        '這個客戶已有報價單紀錄，無法刪除。若已結束合作，請改將狀態設為「停用」，保留歷史資料。',
    }
  }

  // 專案同樣是 onDelete: restrict，需先處理。
  const existingProjects = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.clientId, id))
    .limit(1)

  if (existingProjects.length > 0) {
    return {
      error:
        '這個客戶底下還有專案，無法刪除。請先刪除相關專案；若已結束合作，請改將狀態設為「停用」。',
    }
  }

  await db.delete(clients).where(eq(clients.id, id))
  await logActivity(actor, 'client.deleted', 'client', id)
  return { ok: true }
}

/* ------------------------------------------------------------------ */
/* 聯絡人                                                               */
/* ------------------------------------------------------------------ */

const contactSchema = z.object({
  clientId: z.string().uuid(),
  name: z.string().trim().min(1, '請填寫聯絡人姓名'),
  role: z.enum(contactRoleEnum.enumValues),
  email: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || z.string().email().safeParse(v).success,
      'Email 格式不正確',
    ),
  phone: z.string().trim(),
  isPrimary: z.boolean(),
  receiveQuotes: z.boolean(),
})

export type ContactInput = {
  clientId: string
  /** 有值 = 編輯這位聯絡人；沒有 = 新增 */
  id?: string
  name: string
  role?: string
  email?: string
  phone?: string
  isPrimary?: boolean
  receiveQuotes?: boolean
}

/**
 * 新增或編輯聯絡人（整筆覆寫，不是 patch）。
 * 編輯時只改屬於該客戶的聯絡人；id 不存在時不新增也不報錯（沿用後台行為）。
 */
export async function saveContact(
  input: ContactInput,
  actor: string,
): Promise<ActionState & { id?: string }> {
  const id = input.id ?? ''
  const parsed = contactSchema.safeParse({
    clientId: input.clientId,
    name: input.name,
    role: input.role || 'other',
    email: input.email ?? '',
    phone: input.phone ?? '',
    isPrimary: input.isPrimary ?? false,
    receiveQuotes: input.receiveQuotes ?? false,
  })
  if (!parsed.success) return formError(parsed.error)

  const data = parsed.data

  /**
   * 勾了「接收報價單」卻沒填 Email，等於這位窗口永遠收不到報價。
   * 這種錯誤要在建立當下擋掉，不能等到寄信那天才發現。
   */
  if (data.receiveQuotes && !data.email) {
    return fail('INVALID_ARGUMENT', '勾選「接收報價單」的聯絡人必須填寫 Email')
  }

  const values = {
    clientId: data.clientId,
    name: data.name,
    role: data.role,
    email: data.email || null,
    phone: data.phone || null,
    isPrimary: data.isPrimary,
    receiveQuotes: data.receiveQuotes,
    updatedAt: new Date(),
  }

  const savedId = await db.transaction(async (tx) => {
    // 主要聯絡人只能有一位
    if (data.isPrimary) {
      await tx
        .update(contacts)
        .set({ isPrimary: false })
        .where(eq(contacts.clientId, data.clientId))
    }
    if (id) {
      await tx
        .update(contacts)
        .set(values)
        .where(and(eq(contacts.id, id), eq(contacts.clientId, data.clientId)))
      return id
    }
    const [row] = await tx.insert(contacts).values(values).returning({ id: contacts.id })
    return row.id
  })

  await logActivity(
    actor,
    id ? 'contact.updated' : 'contact.created',
    'contact',
    savedId,
    { clientId: data.clientId, name: data.name },
  )
  return { ok: true, id: savedId }
}

/**
 * 新增聯絡人（MCP 用）：先確認客戶存在，回傳新聯絡人 id。
 * 後台表單一定帶著有效的 clientId，所以 saveContact 不檢查；AI 可能給錯 id。
 */
export async function createContact(
  input: Omit<ContactInput, 'id'>,
  actor: string,
): Promise<ActionState & { id?: string }> {
  if (!isUuid(input.clientId)) return fail('NOT_FOUND', '找不到這個客戶')
  const client = await db.query.clients.findFirst({
    where: eq(clients.id, input.clientId),
    columns: { id: true },
  })
  if (!client) return fail('NOT_FOUND', '找不到這個客戶')
  return saveContact({ ...input, id: undefined }, actor)
}

export type ContactPatch = Partial<Omit<ContactInput, 'id' | 'clientId'>>

/**
 * 更新聯絡人（patch，MCP 用）：沒傳的欄位維持原值，空字串 = 清空。
 * 讀現值 → 合併 → 走 saveContact 的同一套驗證；聯絡人不能換客戶。
 */
export async function updateContact(
  id: string,
  patch: ContactPatch,
  actor: string,
): Promise<ActionState & { clientId?: string }> {
  if (!isUuid(id)) return fail('NOT_FOUND', '找不到這位聯絡人')
  const current = await db.query.contacts.findFirst({ where: eq(contacts.id, id) })
  if (!current) return fail('NOT_FOUND', '找不到這位聯絡人')

  const result = await saveContact(
    {
      id,
      clientId: current.clientId,
      name: patch.name ?? current.name,
      role: patch.role ?? current.role,
      email: patch.email ?? current.email ?? '',
      phone: patch.phone ?? current.phone ?? '',
      isPrimary: patch.isPrimary ?? current.isPrimary,
      receiveQuotes: patch.receiveQuotes ?? current.receiveQuotes,
    },
    actor,
  )
  if (result.error) return result
  return { ok: true, clientId: current.clientId }
}

export async function deleteContact(
  id: string,
  clientId: string,
  actor: string,
): Promise<ActionState> {
  await db.delete(contacts).where(eq(contacts.id, id))
  await logActivity(actor, 'contact.deleted', 'contact', id, { clientId })
  return { ok: true }
}
