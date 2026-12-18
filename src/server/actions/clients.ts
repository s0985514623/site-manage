'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { requireUser } from '@/auth'
import * as service from '@/server/clients'
import type { ActionState } from './helpers'

/** 薄包裝：登入檢查 + FormData 解析 + revalidate／redirect。邏輯在 @/server/clients */

function read(formData: FormData, key: string): string {
  const v = formData.get(key)
  return typeof v === 'string' ? v : ''
}

function readBool(formData: FormData, key: string): boolean {
  return formData.get(key) === 'on' || formData.get(key) === 'true'
}

function readClient(formData: FormData): service.ClientInput {
  return {
    name: read(formData, 'name'),
    shortName: read(formData, 'shortName'),
    representative: read(formData, 'representative'),
    taxId: read(formData, 'taxId'),
    phone: read(formData, 'phone'),
    address: read(formData, 'address'),
    note: read(formData, 'note'),
  }
}

export async function createClient(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const result = await service.createClient(readClient(formData), email)
  if (!result.id) return result

  revalidatePath('/clients')
  redirect(`/clients/${result.id}`)
}

export async function updateClient(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')

  const result = await service.updateClient(
    id,
    { ...readClient(formData), status: readBool(formData, 'inactive') ? 'inactive' : 'active' },
    email,
  )
  if (result.error) return result

  revalidatePath('/clients')
  revalidatePath(`/clients/${id}`)
  return { ok: true }
}

export async function deleteClient(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const result = await service.deleteClient(read(formData, 'id'), email)
  if (result.error) return result

  revalidatePath('/clients')
  redirect('/clients')
}

export async function saveContact(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const clientId = read(formData, 'clientId')

  const result = await service.saveContact(
    {
      id: read(formData, 'id'),
      clientId,
      name: read(formData, 'name'),
      role: read(formData, 'role'),
      email: read(formData, 'email'),
      phone: read(formData, 'phone'),
      isPrimary: readBool(formData, 'isPrimary'),
      receiveQuotes: readBool(formData, 'receiveQuotes'),
    },
    email,
  )
  if (result.error) return result

  revalidatePath(`/clients/${clientId}`)
  return { ok: true }
}

export async function deleteContact(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const clientId = read(formData, 'clientId')

  await service.deleteContact(read(formData, 'id'), clientId, email)
  revalidatePath(`/clients/${clientId}`)
  return { ok: true }
}
