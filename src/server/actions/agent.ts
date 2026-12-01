'use server'

import { revalidatePath } from 'next/cache'

import { requireUser } from '@/auth'
import { generateAgentToken, revokeAgentToken } from '@/server/agent/token'
import type { ActionState } from './helpers'

export type AgentTokenState = {
  error?: string
  /** 剛產生的權杖明文，只回傳這一次 */
  token?: string
}

export async function generateAgentTokenAction(): Promise<AgentTokenState> {
  const email = await requireUser()
  const token = await generateAgentToken(email)
  revalidatePath('/settings')
  return { token }
}

export async function revokeAgentTokenAction(): Promise<ActionState> {
  const email = await requireUser()
  await revokeAgentToken(email)
  revalidatePath('/settings')
  return { ok: true }
}
