'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'

import { requireUser } from '@/auth'
import { db } from '@/db'
import { activityLogs, quoteItems, quotes, services } from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { advanceByCycle, type BillingCycle } from '@/lib/dates'
import { checkUploadFile, type CheckedFile } from '@/lib/upload-file'
import { registerPayment } from '@/server/quotes/payment'
import { deleteQuote } from '@/server/quotes/delete'
import {
  createRenewalQuote,
  listRenewalCandidates,
  type RenewalCandidate,
  type RenewalSelection,
} from '@/server/quotes/renewal'
import { uploadQuote } from '@/server/quotes/upload'
import { syncService } from '@/server/gcal-sync'
import { cancelQuote, sendQuoteToClient } from '@/server/send-quote'
import { type ActionState } from './helpers'

function read(formData: FormData, key: string): string {
  const v = formData.get(key)
  return typeof v === 'string' ? v : ''
}

/**
 * 從後台手動寄出報價單。
 *
 * 與 LINE 審核是兩條並行的路徑，共用同一個 sendQuoteToClient。
 * 這條路徑的授權來自登入 session，所以不需要一次性 token；
 * 但介面上必須先展開確認區塊並看到收件人，才會出現送出按鈕。
 */
export async function sendQuote(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')

  // 狀態檢查、搶佔（防連點重複寄出）都在 sendQuoteToClient 裡
  const result = await sendQuoteToClient(id, email)
  if (!result.ok) return { error: result.error, violationType: result.violationType }

  revalidatePath('/quotes')
  revalidatePath(`/quotes/${id}`)
  return { ok: true }
}

/** 開立續約報價單表單打開時，載入該網站可續約的項目 */
export async function loadRenewalCandidates(
  siteId: string,
): Promise<RenewalCandidate[] | null> {
  await requireUser()
  return listRenewalCandidates(siteId)
}

/**
 * 手動開立續約報價單（網站頁、到期總表的按鈕）。
 * 成功後直接跳到報價單頁，讓管理者檢查內容後寄出。
 */
export async function createRenewalQuoteAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const siteId = read(formData, 'siteId')

  // 開立表單送出勾選的項目；每項帶「期數」與「單價」，欄位名稱以項目 id 結尾
  const selection: RenewalSelection = formData
    .getAll('serviceId')
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .map((serviceId) => ({
      serviceId,
      periods: Number(read(formData, `periods:${serviceId}`)),
      unitPrice: read(formData, `unitPrice:${serviceId}`),
    }))

  const result = await createRenewalQuote(siteId, email, selection)
  if (!result.ok) return { error: result.error, violationType: result.violationType }

  revalidatePath('/quotes')
  revalidatePath('/services')
  revalidatePath(`/sites/${siteId}`)
  redirect(`/quotes/${result.quoteId}`)
}

export async function cancelQuoteAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')

  const result = await cancelQuote(id, email)
  if (!result.ok) return { error: result.error }

  revalidatePath('/quotes')
  revalidatePath(`/quotes/${id}`)
  revalidatePath('/services')
  return { ok: true }
}

/** 永久刪除報價單。規則見 src/server/quotes/delete.ts；成功後回到報價單列表 */
export async function deleteQuoteAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')

  const result = await deleteQuote(id, email)
  if (!result.ok) return { error: result.error, violationType: result.violationType }

  revalidatePath('/quotes')
  revalidatePath('/services')
  revalidatePath('/invoices')
  if (result.siteId) revalidatePath(`/sites/${result.siteId}`)
  if (result.projectId) revalidatePath(`/projects/${result.projectId}`)
  redirect('/quotes')
}

/** 客戶回覆同意。只改狀態，續約推進另外按「標記已續約」 */
export async function markAccepted(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')

  // accepted_at 是專案報價「未收款提醒」的起算點，只記第一次同意的時間
  await db
    .update(quotes)
    .set({
      status: 'accepted',
      acceptedAt: sql`coalesce(${quotes.acceptedAt}, ${new Date().toISOString()}::timestamptz)`,
      updatedAt: new Date(),
    })
    .where(eq(quotes.id, id))
  await db
    .update(services)
    .set({ renewalState: 'accepted', updatedAt: new Date() })
    .where(eq(services.currentQuoteId, id))

  await logActivity(email, 'quote.accepted', 'quote', id)
  revalidatePath(`/quotes/${id}`)
  revalidatePath('/services')
  return { ok: true }
}

export async function markRejected(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')

  await db
    .update(quotes)
    .set({ status: 'rejected', updatedAt: new Date() })
    .where(eq(quotes.id, id))
  await db
    .update(services)
    .set({ renewalState: 'declined', updatedAt: new Date() })
    .where(eq(services.currentQuoteId, id))

  await logActivity(email, 'quote.rejected', 'quote', id)
  revalidatePath(`/quotes/${id}`)
  revalidatePath('/services')
  return { ok: true }
}

/**
 * 客戶已付款、續約完成：把這張報價單涵蓋的所有項目一次推進到期日。
 *
 * 每個項目各自依自己的計費週期推進 —— 與報價單上「各項期間各自起算」
 * 的規則一致，否則資料會跟客戶手上的報價單對不起來。
 */
export async function markQuoteRenewed(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')

  const covered = await db.query.services.findMany({
    where: eq(services.currentQuoteId, id),
  })
  if (covered.length === 0) {
    return { error: '這張報價單沒有涵蓋任何項目，或項目已被處理過。' }
  }

  /**
   * 新到期日以報價明細的期間迄日為準：手動開立可以一次續多年，
   * 只推一個週期會跟客戶付錢買的期間對不上。舊單沒有迄日才退回推一個週期。
   */
  const itemRows = await db
    .select({ serviceId: quoteItems.serviceId, periodEnd: quoteItems.periodEnd })
    .from(quoteItems)
    .where(eq(quoteItems.quoteId, id))
  const periodEndByService = new Map(
    itemRows
      .filter((r) => r.serviceId && r.periodEnd)
      .map((r) => [r.serviceId!, r.periodEnd!]),
  )

  const advanced: { identifier: string; from: string; to: string }[] = []

  await db.transaction(async (tx) => {
    for (const service of covered) {
      const fromItem = periodEndByService.get(service.id)
      const next =
        fromItem && fromItem > service.expiresAt
          ? fromItem
          : advanceByCycle(service.expiresAt, service.billingCycle as BillingCycle)
      advanced.push({
        identifier: service.identifier,
        from: service.expiresAt,
        to: next,
      })
      await tx
        .update(services)
        .set({
          expiresAt: next,
          startedAt: service.expiresAt,
          status: 'active',
          renewalState: 'upcoming',
          currentQuoteId: null,
          updatedAt: new Date(),
        })
        .where(eq(services.id, service.id))
    }
    await tx
      .update(quotes)
      .set({
        status: 'accepted',
        acceptedAt: sql`coalesce(${quotes.acceptedAt}, ${new Date().toISOString()}::timestamptz)`,
        updatedAt: new Date(),
      })
      .where(eq(quotes.id, id))
  })

  await logActivity(email, 'quote.renewed', 'quote', id, { advanced })

  // 到期日變了，日曆事件要跟著移動
  for (const service of covered) await syncService(service.id)

  revalidatePath(`/quotes/${id}`)
  revalidatePath('/services')
  revalidatePath('/')
  return { ok: true }
}

/**
 * 上傳報價單的「標記已續約」。
 *
 * 上傳的 PDF 沒有明細，系統不知道它涵蓋哪些項目，所以由管理者在報價單頁
 * 勾選這個網站要推進的項目。每個項目各自依自己的計費週期推進，與
 * markQuoteRenewed 相同。一張單只能標記一次（以稽核紀錄 quote.renewed 判斷），
 * 避免重複按下把到期日推進兩個週期。
 */
export async function markUploadedQuoteRenewed(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')
  const serviceIds = formData
    .getAll('serviceId')
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
  if (serviceIds.length === 0) return { error: '請至少勾選一個要續約的項目' }

  const advanced: { identifier: string; from: string; to: string }[] = []

  const result = await db.transaction(async (tx) => {
    // 鎖住報價單，連點兩次時第二次會等第一次完成後看到稽核紀錄而停下
    const [quote] = await tx
      .select({ source: quotes.source, siteId: quotes.siteId, status: quotes.status })
      .from(quotes)
      .where(eq(quotes.id, id))
      .for('update')
    if (!quote) return '找不到這張報價單'
    if (quote.source !== 'uploaded') return '這張報價單不是上傳的，請用一般的「標記已續約」'
    if (!quote.siteId) return '這張報價單沒有綁網站，沒有可推進的項目'
    if (quote.status !== 'sent' && quote.status !== 'accepted') {
      return '只有已寄出或客戶已同意的報價單可以標記已續約'
    }

    const done = await tx.query.activityLogs.findFirst({
      where: and(
        eq(activityLogs.action, 'quote.renewed'),
        eq(activityLogs.entityId, id),
      ),
      columns: { id: true },
    })
    if (done) return '這張報價單已經標記過續約了'

    const picked = await tx.query.services.findMany({
      where: and(
        inArray(services.id, serviceIds),
        eq(services.siteId, quote.siteId),
        eq(services.isOurs, true),
        ne(services.status, 'cancelled'),
        or(isNull(services.currentQuoteId), eq(services.currentQuoteId, id)),
      ),
    })
    if (picked.length !== serviceIds.length) {
      return '有項目已被其他報價單涵蓋或已停用，請重新整理頁面後再選'
    }

    for (const service of picked) {
      const next = advanceByCycle(service.expiresAt, service.billingCycle as BillingCycle)
      advanced.push({ identifier: service.identifier, from: service.expiresAt, to: next })
      await tx
        .update(services)
        .set({
          expiresAt: next,
          startedAt: service.expiresAt,
          status: 'active',
          renewalState: 'upcoming',
          currentQuoteId: null,
          updatedAt: new Date(),
        })
        .where(eq(services.id, service.id))
    }
    await tx
      .update(quotes)
      .set({
        status: 'accepted',
        acceptedAt: sql`coalesce(${quotes.acceptedAt}, ${new Date().toISOString()}::timestamptz)`,
        updatedAt: new Date(),
      })
      .where(eq(quotes.id, id))
    // 稽核紀錄同時是「已標記過」的旗標，必須跟推進寫在同一個交易
    await tx.insert(activityLogs).values({
      actor: email,
      action: 'quote.renewed',
      entityType: 'quote',
      entityId: id,
      detail: { advanced, uploaded: true },
    })
    return { siteId: quote.siteId, ids: picked.map((s) => s.id) }
  })

  if (typeof result === 'string') return { error: result }

  // 到期日變了，日曆事件要跟著移動
  for (const serviceId of result.ids) await syncService(serviceId)

  revalidatePath(`/quotes/${id}`)
  revalidatePath(`/sites/${result.siteId}`)
  revalidatePath('/services')
  revalidatePath('/')
  return { ok: true }
}

/** 登記收款（可附匯款證明）。規則見 src/server/quotes/payment.ts */
export async function registerPaymentAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const id = read(formData, 'id')

  let proof: CheckedFile | undefined
  const file = formData.get('proof')
  if (file instanceof File && file.size > 0) {
    const checked = await checkUploadFile(file)
    if (!checked.ok) return { error: checked.error, violationType: 'INVALID_ARGUMENT' }
    proof = checked.file
  }

  const result = await registerPayment(
    id,
    { paidOn: read(formData, 'paidOn'), paidAmount: read(formData, 'paidAmount'), proof },
    email,
  )
  if (result.ok) {
    revalidatePath(`/quotes/${id}`)
    revalidatePath('/quotes')
  }
  return result
}

/** 上傳外部做好的報價單 PDF（專案頁、網站頁）。成功後跳到報價單頁 */
export async function uploadQuoteAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser()
  const file = formData.get('file')
  const projectId = read(formData, 'projectId')
  const siteId = read(formData, 'siteId')

  const result = await uploadQuote(
    {
      projectId,
      siteId,
      file: file instanceof File ? file : new File([], ''),
      quoteNo: read(formData, 'quoteNo'),
      title: read(formData, 'title'),
      issueDate: read(formData, 'issueDate'),
      validUntil: read(formData, 'validUntil'),
      total: read(formData, 'total'),
      alreadySent: formData.get('alreadySent') === 'on',
    },
    email,
  )
  if (!result.ok) return { error: result.error, violationType: result.violationType }

  revalidatePath('/quotes')
  if (projectId) revalidatePath(`/projects/${projectId}`)
  if (siteId) revalidatePath(`/sites/${siteId}`)
  redirect(`/quotes/${result.quoteId}`)
}
