'use server'

import { eq } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { requireUser } from '@/auth'
import { db } from '@/db'
import { quotes } from '@/db/schema'
import { updateQuote } from '@/server/quotes/edit'
import { parseQuoteEditForm } from '@/server/quotes/manual-form'
import { UUID } from '@/server/quotes/validation'
import { fail, type ActionState } from './helpers'

/** 樂觀鎖不符時給管理者看的訊息（owner Q11） */
const QUOTE_MODIFIED_MESSAGE = '這張報價單剛被改過，請重新整理頁面後再修改'

/**
 * 編輯還沒寄出的報價單（/quotes/[id]/edit）。業務規則全在 src/server/quotes/edit.ts 的 updateQuote；
 * 這裡只做：登入檢查 → 解析表單 → 呼叫服務層 → revalidate → 回報價單頁。
 */
export async function updateQuoteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const email = await requireUser()

  const raw = formData.get('id')
  const id = typeof raw === 'string' ? raw : ''
  if (!UUID.test(id)) return fail('NOT_FOUND', '找不到這張報價單')

  // 換客戶／網站／專案時，舊的頁面也要重新整理
  const before = await db.query.quotes.findFirst({
    where: eq(quotes.id, id),
    columns: { clientId: true, siteId: true, projectId: true },
  })

  const result = await updateQuote(id, parseQuoteEditForm(formData), email)
  if (!result.ok) {
    if (result.violationType === 'QUOTE_MODIFIED') return fail('QUOTE_MODIFIED', QUOTE_MODIFIED_MESSAGE)
    return { error: result.error, violationType: result.violationType }
  }

  revalidatePath('/quotes')
  revalidatePath(`/quotes/${id}`)
  const clientIds = new Set([before?.clientId, result.clientId])
  const siteIds = new Set([before?.siteId, result.siteId])
  const projectIds = new Set([before?.projectId, result.projectId])
  for (const c of clientIds) if (c) revalidatePath(`/clients/${c}`)
  for (const s of siteIds) if (s) revalidatePath(`/sites/${s}`)
  for (const p of projectIds) if (p) revalidatePath(`/projects/${p}`)
  if (result.releasedServices && result.releasedServices.length > 0) revalidatePath('/services')

  redirect(`/quotes/${id}`)
}
