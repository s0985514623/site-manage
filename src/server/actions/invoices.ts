'use server'

import { revalidatePath } from 'next/cache'

import { requireUser } from '@/auth'
import {
  addInvoiceTrack,
  clearInvoice,
  deleteInvoiceTrack,
  recordInvoice,
  voidBlankNumber,
  voidInvoice,
} from '@/server/invoices'
import { type ActionState } from './helpers'

function read(formData: FormData, key: string): string {
  const v = formData.get(key)
  return typeof v === 'string' ? v : ''
}

function revalidateInvoicePages(quoteId?: string) {
  if (quoteId) revalidatePath(`/quotes/${quoteId}`)
  revalidatePath('/quotes')
  revalidatePath('/invoices')
}

/** 報價單頁：登記已開發票 */
export async function recordInvoiceAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')
  const result = await recordInvoice(
    id,
    { invoicedOn: read(formData, 'invoicedOn'), invoiceNo: read(formData, 'invoiceNo') },
    email,
  )
  if (result.ok) revalidateInvoicePages(id)
  return result
}

/** 報價單頁：清除發票紀錄（打錯時） */
export async function clearInvoiceAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')
  const result = await clearInvoice(id, email)
  if (result.ok) revalidateInvoicePages(id)
  return result
}

/** 報價單頁：作廢發票（真的開出去、事後在系統外作廢） */
export async function voidInvoiceAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')
  const result = await voidInvoice(
    id,
    { reason: read(formData, 'reason'), voidedOn: read(formData, 'voidedOn') },
    email,
  )
  if (result.ok) revalidateInvoicePages(id)
  return result
}

/** 發票頁：登記沒有對應報價單的作廢號碼（印壞、開錯） */
export async function voidBlankNumberAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const result = await voidBlankNumber(
    {
      periodStart: read(formData, 'periodStart'),
      invoiceNo: read(formData, 'invoiceNo'),
      reason: read(formData, 'reason'),
      voidedOn: read(formData, 'voidedOn'),
    },
    email,
  )
  if (result.ok) revalidateInvoicePages()
  return result
}

/** 發票頁：登記一段字軌 */
export async function addInvoiceTrackAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const result = await addInvoiceTrack(
    {
      periodStart: read(formData, 'periodStart'),
      prefix: read(formData, 'prefix'),
      startNo: read(formData, 'startNo'),
      endNo: read(formData, 'endNo'),
      note: read(formData, 'note'),
    },
    email,
  )
  if (result.ok) revalidateInvoicePages()
  return result
}

/** 發票頁：刪除一段字軌 */
export async function deleteInvoiceTrackAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const result = await deleteInvoiceTrack(read(formData, 'id'), email)
  if (result.ok) revalidateInvoicePages()
  return result
}
