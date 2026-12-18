'use server'

import { revalidatePath } from 'next/cache'

import { requireUser } from '@/auth'
import { createApiToken, revokeApiToken } from '@/server/api-tokens'
import type { ActionState } from './helpers'

export type ApiTokenState = ActionState & {
  /** 剛產生的權杖明文，只回傳這一次 */
  token?: string
  name?: string
}

export async function createApiTokenAction(
  _prev: ApiTokenState,
  formData: FormData,
): Promise<ApiTokenState> {
  const email = await requireUser()
  const name = String(formData.get('name') ?? '')
  const result = await createApiToken({ name, scope: String(formData.get('scope') ?? '') }, email)
  if (result.error) return result
  revalidatePath('/settings')
  return { ok: true, token: result.token, name: name.trim() }
}

export async function revokeApiTokenAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const result = await revokeApiToken(String(formData.get('id') ?? ''), email)
  revalidatePath('/settings')
  return result
}
