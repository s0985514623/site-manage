'use server'

import { revalidatePath } from 'next/cache'
import { and, eq, ne, sql } from 'drizzle-orm'
import { z } from 'zod'

import { requireUser } from '@/auth'
import { db } from '@/db'
import { providers, services, serviceTypeEnum } from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { formError, type ActionState } from './helpers'

/**
 * 供應商選單（服務項目的「供應商」下拉選單來源）。
 *
 * 服務項目存的是名稱文字，所以改名時要一併改掉服務項目上的舊名稱，
 * 否則 AI 助理 API 與 site-ops skill 用名稱比對主機商會對不上。
 */

const schema = z.object({
  name: z.string().trim().min(1, '請填寫供應商名稱').max(50, '名稱太長'),
  sortOrder: z.coerce.number().int(),
  serviceTypes: z.array(z.enum(serviceTypeEnum.enumValues, '服務類型不正確')),
})

function read(formData: FormData, key: string): string {
  const v = formData.get(key)
  return typeof v === 'string' ? v : ''
}

export async function saveProvider(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')

  const parsed = schema.safeParse({
    name: read(formData, 'name'),
    sortOrder: read(formData, 'sortOrder') || '0',
    serviceTypes: formData.getAll('serviceTypes').map(String),
  })
  if (!parsed.success) return formError(parsed.error)
  const d = parsed.data

  // 大小寫不同也算重複：kinsta 與 Kinsta 是同一家
  const dup = await db
    .select({ id: providers.id })
    .from(providers)
    .where(
      and(
        sql`lower(${providers.name}) = lower(${d.name})`,
        id ? ne(providers.id, id) : undefined,
      ),
    )
    .limit(1)
  if (dup.length > 0) {
    return { error: `已經有「${d.name}」這個供應商了`, violationType: 'INVALID_ARGUMENT' }
  }

  if (id) {
    const old = await db.query.providers.findFirst({ where: eq(providers.id, id) })
    if (!old) return { error: '找不到這個供應商', violationType: 'NOT_FOUND' }
    if (old.locked && old.name !== d.name) {
      return {
        error: `「${old.name}」是 AI 助理用來判斷主機商的名稱，不能改名`,
        violationType: 'PROVIDER_LOCKED',
      }
    }

    await db.transaction(async (tx) => {
      await tx
        .update(providers)
        .set({
          name: d.name,
          serviceTypes: d.serviceTypes,
          sortOrder: d.sortOrder,
          updatedAt: new Date(),
        })
        .where(eq(providers.id, id))
      if (old.name !== d.name) {
        await tx
          .update(services)
          .set({ provider: d.name, updatedAt: new Date() })
          .where(eq(services.provider, old.name))
      }
    })
    await logActivity(email, 'provider.updated', 'provider', id, {
      name: d.name,
      ...(old.name !== d.name ? { from: old.name } : {}),
    })
  } else {
    const [row] = await db
      .insert(providers)
      .values({ name: d.name, serviceTypes: d.serviceTypes, sortOrder: d.sortOrder })
      .returning({ id: providers.id })
    await logActivity(email, 'provider.created', 'provider', row.id, { name: d.name })
  }

  revalidatePath('/settings')
  revalidatePath('/sites', 'layout')
  revalidatePath('/services')
  return { ok: true }
}

export async function deleteProvider(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')

  const row = await db.query.providers.findFirst({ where: eq(providers.id, id) })
  if (!row) return { error: '找不到這個供應商', violationType: 'NOT_FOUND' }
  if (row.locked) {
    return {
      error: `「${row.name}」是 AI 助理用來判斷主機商的名稱，不能刪除`,
      violationType: 'PROVIDER_LOCKED',
    }
  }

  // 還有服務項目用這個名稱時不刪：刪了選單裡就選不回來，改名才是正解
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(services)
    .where(eq(services.provider, row.name))
  if (n > 0) {
    return {
      error: `還有 ${n} 個服務項目使用「${row.name}」，請先把那些項目改成其他供應商再刪除。`,
    }
  }

  await db.delete(providers).where(eq(providers.id, id))
  await logActivity(email, 'provider.deleted', 'provider', id, { name: row.name })
  revalidatePath('/settings')
  return { ok: true }
}
