import { and, asc, desc, eq, gte, isNotNull, isNull, lt, ne } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { clients, invoiceTracks, notifications, quotes } from '@/db/schema'
import { logActivity } from '@/lib/activity'
import { today } from '@/lib/dates'
import { env, features } from '@/lib/env'
import {
  describePeriod,
  describeRange,
  displayInvoiceNo,
  formatInvoiceNo,
  inAnyTrack,
  isFirstMondayOfOddMonth,
  nextUnused,
  parseInvoiceNo,
  periodStartOf,
  previousPeriodStart,
  unusedRanges,
  type NumberRange,
} from '@/lib/invoice'
import { pushToOwner, text } from '@/lib/line'
import { countLinePush, linePushAllowed } from '@/lib/line-quota'
import { emailLayout, escapeHtml, notifyOwner } from '@/lib/mailer'
import { fail, formError, type ActionState } from '@/server/actions/helpers'

/**
 * 發票：登記已開發票（收款前後皆可）、每期字軌（配號區間）、空白未使用號碼提醒。
 *
 * 號碼唯一性以「同一期」判斷而不是全域：字軌每年會重複配發。
 * 空白號碼 = 該期字軌範圍 − 該期報價單上登記的號碼。
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** 期別結束日的隔天（不含） */
function periodEndExclusive(periodStart: string): string {
  const [y, m] = periodStart.split('-').map(Number)
  return m === 11 ? `${y + 1}-01-01` : `${y}-${String(m + 2).padStart(2, '0')}-01`
}

async function tracksOf(periodStart: string) {
  return db
    .select()
    .from(invoiceTracks)
    .where(eq(invoiceTracks.periodStart, periodStart))
    .orderBy(asc(invoiceTracks.prefix), asc(invoiceTracks.startNo))
}

/** 該期報價單上登記的號碼（以開立日判斷期別） */
async function usedNumbersOf(periodStart: string, excludeQuoteId?: string) {
  const rows = await db
    .select({ id: quotes.id, invoiceNo: quotes.invoiceNo })
    .from(quotes)
    .where(
      and(
        isNotNull(quotes.invoiceNo),
        gte(quotes.invoicedOn, periodStart),
        lt(quotes.invoicedOn, periodEndExclusive(periodStart)),
        excludeQuoteId ? ne(quotes.id, excludeQuoteId) : undefined,
      ),
    )
  return rows.map((r) => r.invoiceNo!)
}

/** 報價單頁預填用：今天所在期別的下一個空白號碼 */
export async function suggestInvoiceNo(on: string = today()): Promise<string | null> {
  const period = periodStartOf(on)
  const [tracks, used] = await Promise.all([tracksOf(period), usedNumbersOf(period)])
  return nextUnused(tracks, used)
}

/* ------------------------------------------------------------------ */
/* 報價單：登記 / 清除已開發票                                            */
/* ------------------------------------------------------------------ */

export async function recordInvoice(
  quoteId: string,
  input: { invoicedOn: string; invoiceNo: string },
  actor: string,
): Promise<ActionState> {
  const now = today()
  const parsed = z
    .object({
      invoicedOn: z
        .string()
        .trim()
        .regex(DATE, '請填寫發票開立日')
        .refine((v) => v <= now, '開立日不可晚於今天'),
      invoiceNo: z.string().trim(),
    })
    .safeParse({ invoicedOn: input.invoicedOn ?? '', invoiceNo: input.invoiceNo ?? '' })
  if (!parsed.success) return formError(parsed.error)
  const { invoicedOn } = parsed.data

  let invoiceNo: string | null = null
  if (parsed.data.invoiceNo) {
    const no = parseInvoiceNo(parsed.data.invoiceNo)
    if (!no) return fail('INVALID_ARGUMENT', '發票號碼格式為 2 碼英文 + 8 位數字，例如 AB-12345678')
    invoiceNo = formatInvoiceNo(no.prefix, no.number)

    const period = periodStartOf(invoicedOn)
    const [tracks, used] = await Promise.all([tracksOf(period), usedNumbersOf(period, quoteId)])
    if (tracks.length > 0 && !inAnyTrack(tracks, invoiceNo)) {
      return fail(
        'INVALID_ARGUMENT',
        `${displayInvoiceNo(invoiceNo)} 不在 ${describePeriod(period)} 登記的字軌內，請確認號碼或開立日`,
      )
    }
    if (used.includes(invoiceNo)) {
      return fail('INVALID_ARGUMENT', `${displayInvoiceNo(invoiceNo)} 這一期已經登記在另一張報價單上`)
    }
  }

  const quote = await db.query.quotes.findFirst({ where: eq(quotes.id, quoteId) })
  if (!quote) return fail('NOT_FOUND', '找不到這張報價單')
  // 有些客戶要先開發票才能請款，所以已寄出 / 客戶已同意就能登記，不必等收款
  if (!quote.paidOn && quote.status !== 'sent' && quote.status !== 'accepted') {
    return fail('INVALID_QUOTE_STATUS', '只有已寄出或客戶已同意的報價單可以登記發票')
  }

  // 以 invoiced_on IS NULL 條件更新：連點兩次不會覆蓋第一次的紀錄
  const [row] = await db
    .update(quotes)
    .set({ invoicedOn, invoiceNo, updatedAt: new Date() })
    .where(and(eq(quotes.id, quoteId), isNull(quotes.invoicedOn)))
    .returning({ id: quotes.id })
  if (!row) return fail('INVALID_QUOTE_STATUS', '這張報價單已經登記過發票')

  await logActivity(actor, 'quote.invoiced', 'quote', quoteId, {
    quoteNo: quote.quoteNo,
    invoicedOn,
    invoiceNo,
  })
  return { ok: true }
}

/** 打錯時用：清掉發票紀錄，回到「未開發票」 */
export async function clearInvoice(quoteId: string, actor: string): Promise<ActionState> {
  const quote = await db.query.quotes.findFirst({ where: eq(quotes.id, quoteId) })
  if (!quote) return fail('NOT_FOUND', '找不到這張報價單')
  if (!quote.invoicedOn) return { ok: true }

  await db
    .update(quotes)
    .set({ invoicedOn: null, invoiceNo: null, updatedAt: new Date() })
    .where(eq(quotes.id, quoteId))
  await logActivity(actor, 'quote.invoice_cleared', 'quote', quoteId, {
    quoteNo: quote.quoteNo,
    invoicedOn: quote.invoicedOn,
    invoiceNo: quote.invoiceNo,
  })
  return { ok: true }
}

/* ------------------------------------------------------------------ */
/* 字軌                                                                 */
/* ------------------------------------------------------------------ */

/** 一段字軌最多幾張。正常配號是 50 的倍數；上限只為擋下打錯位數 */
const MAX_TRACK_SIZE = 10_000

export async function addInvoiceTrack(
  input: { periodStart: string; prefix: string; startNo: string; endNo: string; note?: string },
  actor: string,
): Promise<ActionState> {
  const periodStart = (input.periodStart ?? '').trim()
  if (!DATE.test(periodStart) || periodStartOf(periodStart) !== periodStart) {
    return fail('INVALID_ARGUMENT', '請選擇期別')
  }
  const prefix = (input.prefix ?? '').trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(prefix)) return fail('INVALID_ARGUMENT', '字軌為 2 碼英文，例如 AB')
  const startRaw = (input.startNo ?? '').trim()
  const endRaw = (input.endNo ?? '').trim()
  if (!/^\d{8}$/.test(startRaw) || !/^\d{8}$/.test(endRaw)) {
    return fail('INVALID_ARGUMENT', '起訖號碼各為 8 位數字')
  }
  const startNo = Number(startRaw)
  const endNo = Number(endRaw)
  if (endNo < startNo) return fail('INVALID_ARGUMENT', '迄號不可小於起號')
  if (endNo - startNo + 1 > MAX_TRACK_SIZE) {
    return fail('INVALID_ARGUMENT', `一段字軌最多 ${MAX_TRACK_SIZE} 張，請確認號碼位數`)
  }

  const existing = await tracksOf(periodStart)
  const overlap = existing.find((t) => t.prefix === prefix && startNo <= t.endNo && endNo >= t.startNo)
  if (overlap) {
    return fail(
      'INVALID_ARGUMENT',
      `與已登記的 ${displayInvoiceNo(formatInvoiceNo(overlap.prefix, overlap.startNo))} ～ ${String(overlap.endNo).padStart(8, '0')} 重疊`,
    )
  }

  const [row] = await db
    .insert(invoiceTracks)
    .values({ periodStart, prefix, startNo, endNo, note: input.note?.trim() || null })
    .returning({ id: invoiceTracks.id })
  await logActivity(actor, 'invoice_track.added', 'invoice_track', row.id, {
    periodStart,
    prefix,
    startNo,
    endNo,
  })
  return { ok: true }
}

export async function deleteInvoiceTrack(id: string, actor: string): Promise<ActionState> {
  const [row] = await db.delete(invoiceTracks).where(eq(invoiceTracks.id, id)).returning()
  if (!row) return fail('NOT_FOUND', '找不到這段字軌')
  await logActivity(actor, 'invoice_track.deleted', 'invoice_track', id, {
    periodStart: row.periodStart,
    prefix: row.prefix,
    startNo: row.startNo,
    endNo: row.endNo,
  })
  return { ok: true }
}

/* ------------------------------------------------------------------ */
/* 期別總覽（發票頁、提醒共用）                                            */
/* ------------------------------------------------------------------ */

export type PeriodSummary = {
  periodStart: string
  tracks: (typeof invoiceTracks.$inferSelect & { total: number; used: number; unused: NumberRange[] })[]
  /** 該期登記的發票（含不在字軌內的） */
  invoices: { quoteId: string; quoteNo: string; invoiceNo: string; invoicedOn: string; clientName: string }[]
  unusedCount: number
}

export async function periodSummary(periodStart: string): Promise<PeriodSummary> {
  const [tracks, invoices] = await Promise.all([
    tracksOf(periodStart),
    db
      .select({
        quoteId: quotes.id,
        quoteNo: quotes.quoteNo,
        invoiceNo: quotes.invoiceNo,
        invoicedOn: quotes.invoicedOn,
        clientName: clients.name,
      })
      .from(quotes)
      .innerJoin(clients, eq(quotes.clientId, clients.id))
      .where(
        and(
          isNotNull(quotes.invoiceNo),
          gte(quotes.invoicedOn, periodStart),
          lt(quotes.invoicedOn, periodEndExclusive(periodStart)),
        ),
      )
      .orderBy(asc(quotes.invoiceNo)),
  ])
  const used = invoices.map((i) => i.invoiceNo!)
  const withUsage = tracks.map((t) => {
    const unused = unusedRanges(t, used)
    const total = t.endNo - t.startNo + 1
    const unusedTotal = unused.reduce((n, r) => n + r.to - r.from + 1, 0)
    return { ...t, total, used: total - unusedTotal, unused }
  })
  return {
    periodStart,
    tracks: withUsage,
    invoices: invoices.map((i) => ({ ...i, invoiceNo: i.invoiceNo!, invoicedOn: i.invoicedOn! })),
    unusedCount: withUsage.reduce((n, t) => n + t.total - t.used, 0),
  }
}

/** 有登記字軌的期別（新到舊） */
export async function listTrackPeriods(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ periodStart: invoiceTracks.periodStart })
    .from(invoiceTracks)
    .orderBy(desc(invoiceTracks.periodStart))
  return rows.map((r) => r.periodStart)
}

/* ------------------------------------------------------------------ */
/* 空白發票上傳提醒                                                       */
/* ------------------------------------------------------------------ */

export function blankReminderLines(summary: PeriodSummary): string[] {
  if (summary.tracks.length === 0) {
    return ['這一期沒有登記字軌，無法算出空白號碼。請到後台「發票」頁補登記後查看。']
  }
  if (summary.unusedCount === 0) return ['這一期的號碼都用完了，沒有空白號碼。']
  return summary.tracks.flatMap((t) => t.unused.map(describeRange))
}

/**
 * 每週一 09:00 執行；只有「單月的第一個週一」才真的提醒上傳上一期的空白號碼。
 * 同一天重跑不重複推送。
 */
export async function runInvoiceBlankReminder(dryRun: boolean, on: string = today()) {
  if (!isFirstMondayOfOddMonth(on)) return { skipped: '今天不是單月的第一個週一' }

  const period = previousPeriodStart(on)
  const summary = await periodSummary(period)
  const lines = blankReminderLines(summary)
  const title = `${describePeriod(period)}空白未使用發票號碼`
  const body = [
    `[發票] 請上傳${title}`,
    '',
    ...lines.map((l) => `· ${l}`),
    '',
    `${env.APP_URL}/invoices`,
  ].join('\n')

  const [already] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.kind, 'invoice_blank'), eq(notifications.sentOn, on)))
    .limit(1)
  if (already) return { skipped: '今天已提醒過', lines }
  if (dryRun) return { dryRun: true, body }

  let channel: 'line' | 'email' = 'line'
  let ok = false
  let error: string | undefined
  if (features.lineApproval && (await linePushAllowed())) {
    const result = await pushToOwner([text(body)])
    ok = result.ok
    if (result.ok) await countLinePush(1)
    else error = 'error' in result ? result.error : result.reason
  }
  if (!ok) {
    channel = 'email'
    const mail = await notifyOwner({
      subject: `[網站續約] 請上傳${title}`,
      html: emailLayout(
        `請上傳${title}`,
        `<ul style="padding-left:20px;">${lines
          .map((l) => `<li>${escapeHtml(l)}</li>`)
          .join('')}</ul><p><a href="${env.APP_URL}/invoices">開啟發票頁</a></p>`,
      ),
      text: body,
    })
    ok = mail.ok
    if (!mail.ok) error = 'error' in mail ? mail.error : mail.reason
  }

  await db
    .insert(notifications)
    .values({ kind: 'invoice_blank', channel, sentOn: on, ok, error: ok ? null : (error ?? null) })
    .onConflictDoNothing()

  return { channel, ok, period, lines, ...(error ? { error } : {}) }
}
