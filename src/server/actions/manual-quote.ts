'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { requireUser } from '@/auth'
import { createManualQuote } from '@/server/quotes/manual'
import { parseManualQuoteForm } from '@/server/quotes/manual-form'
import type { ActionState } from './helpers'

/**
 * 手動建立報價單（/quotes/new）。業務規則在 src/server/quotes/manual.ts；
 * 成功後跳到報價單頁，之後走原本的寄出／收款／發票流程。
 */
export async function createManualQuoteAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const input = parseManualQuoteForm(formData)
  const result = await createManualQuote(input, email)
  if (!result.ok) return { error: result.error, violationType: result.violationType }

  revalidatePath('/quotes')
  revalidatePath(`/clients/${input.clientId}`)
  if (input.siteId) revalidatePath(`/sites/${input.siteId}`)
  if (input.projectId) revalidatePath(`/projects/${input.projectId}`)
  redirect(`/quotes/${result.quoteId}`)
}
