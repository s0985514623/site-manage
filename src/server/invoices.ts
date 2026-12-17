import { and, asc, desc, eq, gte, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm'
import { z } from 'zod'

import { db } from '@/db'
import { clients, invoiceTracks, invoiceVoids, notifications, quotes } from '@/db/schema'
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
  voidDeadline,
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
 * 空白號碼 = 該期字軌範圍 − 該期報價單上登記的號碼 − 該期作廢的號碼。
 *
 * 作廢（voidInvoice / voidBlankNumber）與清除（clearInvoice）不同：
 * 作廢 = 發票真的開出去、事後在系統外作廢，留紀錄且號碼這一期不能再用；
 * 清除 = 登記打錯（沒有真的開出），不留紀錄、號碼回到空白。
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Executor = typeof db | Tx

/**
 * 同一期同一個號碼的「先查再寫」要序列化：recordInvoice、voidInvoice、voidBlankNumber
 * 可能同時處理同一個號碼。要寫入的列（作廢紀錄）可能還不存在，SELECT … FOR UPDATE
 * 鎖不到，所以改用 transaction 層級的 advisory lock（commit / rollback 自動釋放）。
 */
async function lockInvoiceNo(tx: Tx, periodStart: string, invoiceNo: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`invoice:${periodStart}:${invoiceNo}`}))`)
}

/** 在 transaction 裡回傳失敗：丟出後 rollback，外層轉回 ActionState */
class Rejected extends Error {
  constructor(readonly state: ActionState) {
    super(state.error)
  }
}

async function rejectToState(run: () => Promise<ActionState>): Promise<ActionState> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof Rejected) return error.state
    throw error
  }
}

/** 期別結束日的隔天（不含） */
function periodEndExclusive(periodStart: string): string {
  const [y, m] = periodStart.split('-').map(Number)
  return m === 11 ? `${y + 1}-01-01` : `${y}-${String(m + 2).padStart(2, '0')}-01`
}

async function tracksOf(periodStart: string, q: Executor = db) {
  return q
    .select()
    .from(invoiceTracks)
    .where(eq(invoiceTracks.periodStart, periodStart))
    .orderBy(asc(invoiceTracks.prefix), asc(invoiceTracks.startNo))
}

/** 該期報價單上登記的號碼（以開立日判斷期別） */
async function usedNumbersOf(periodStart: string, excludeQuoteId?: string, q: Executor = db) {
  const rows = await q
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

/** 該期作廢過的號碼 */
async function voidedNumbersOf(periodStart: string, q: Executor = db) {
  const rows = await q
    .select({ invoiceNo: invoiceVoids.invoiceNo })
    .from(invoiceVoids)
    .where(eq(invoiceVoids.periodStart, periodStart))
  return rows.map((r) => r.invoiceNo)
}

/** 報價單頁預填用：今天所在期別的下一個空白號碼（跳過作廢過的） */
export async function suggestInvoiceNo(on: string = today()): Promise<string | null> {
  const period = periodStartOf(on)
  const [tracks, used, voided] = await Promise.all([
    tracksOf(period),
    usedNumbersOf(period),
    voidedNumbersOf(period),
  ])
  return nextUnused(tracks, [...used, ...voided])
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
  }

  const quote = await db.query.quotes.findFirst({ where: eq(quotes.id, quoteId) })
  if (!quote) return fail('NOT_FOUND', '找不到這張報價單')
  // 有些客戶要先開發票才能請款，所以已寄出 / 客戶已同意就能登記，不必等收款
  if (!quote.paidOn && quote.status !== 'sent' && quote.status !== 'accepted') {
    return fail('INVALID_QUOTE_STATUS', '只有已寄出或客戶已同意的報價單可以登記發票')
  }

  const result = await rejectToState(() =>
    db.transaction(async (tx) => {
      if (invoiceNo) {
        const period = periodStartOf(invoicedOn)
        await lockInvoiceNo(tx, period, invoiceNo)
        const [tracks, used, voided] = await Promise.all([
          tracksOf(period, tx),
          usedNumbersOf(period, quoteId, tx),
          voidedNumbersOf(period, tx),
        ])
        if (voided.includes(invoiceNo)) {
          throw new Rejected(
            fail(
              'INVALID_ARGUMENT',
              `${displayInvoiceNo(invoiceNo)} 在 ${describePeriod(period)} 已作廢，不可再使用，請改用新號碼`,
            ),
          )
        }
        if (tracks.length > 0 && !inAnyTrack(tracks, invoiceNo)) {
          throw new Rejected(
            fail(
              'INVALID_ARGUMENT',
              `${displayInvoiceNo(invoiceNo)} 不在 ${describePeriod(period)} 登記的字軌內，請確認號碼或開立日`,
            ),
          )
        }
        if (used.includes(invoiceNo)) {
          throw new Rejected(
            fail('INVALID_ARGUMENT', `${displayInvoiceNo(invoiceNo)} 這一期已經登記在另一張報價單上`),
          )
        }
      }

      // 以 invoiced_on IS NULL 條件更新：連點兩次不會覆蓋第一次的紀錄
      const [row] = await tx
        .update(quotes)
        .set({ invoicedOn, invoiceNo, updatedAt: new Date() })
        .where(and(eq(quotes.id, quoteId), isNull(quotes.invoicedOn)))
        .returning({ id: quotes.id })
      if (!row) throw new Rejected(fail('INVALID_QUOTE_STATUS', '這張報價單已經登記過發票'))
      return { ok: true } as ActionState
    }),
  )
  if (!result.ok) return result

  await logActivity(actor, 'quote.invoiced', 'quote', quoteId, {
    quoteNo: quote.quoteNo,
    invoicedOn,
    invoiceNo,
  })
  return { ok: true }
}

/** 登記打錯（沒有真的開出這張）時用：清掉發票紀錄，回到「未開發票」，號碼回到空白 */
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
/* 作廢                                                                 */
/* ------------------------------------------------------------------ */

const REASON = z.string().trim().min(1, '請填寫作廢原因').max(200, '作廢原因最多 200 字')

function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } }
  return e?.code === '23505' || e?.cause?.code === '23505'
}

/** 作廢日共用檢查：格式、不可晚於今天、不可超過該期的申報期限 */
function checkVoidedOn(voidedOn: string, periodStart: string): ActionState | null {
  if (!DATE.test(voidedOn)) return fail('INVALID_ARGUMENT', '請填寫作廢日')
  if (voidedOn > today()) return fail('INVALID_ARGUMENT', '作廢日不可晚於今天')
  const deadline = voidDeadline(periodStart)
  if (voidedOn > deadline) {
    return fail(
      'VOID_PERIOD_CLOSED',
      `${describePeriod(periodStart)}的發票只能在 ${deadline} 前作廢（營業稅申報期限），已超過請改開折讓`,
    )
  }
  return null
}

class VoidConflict extends Error {}

/**
 * 報價單頁：作廢這張報價單上的發票。
 * 留下作廢紀錄、報價單回到「未開發票」（之後可用新號碼重新登記）。
 */
export async function voidInvoice(
  quoteId: string,
  input: { reason: string; voidedOn?: string },
  actor: string,
): Promise<ActionState> {
  const reason = REASON.safeParse(input.reason ?? '')
  if (!reason.success) return formError(reason.error)
  const voidedOn = (input.voidedOn ?? '').trim() || today()

  const [quote] = await db
    .select({
      id: quotes.id,
      quoteNo: quotes.quoteNo,
      invoicedOn: quotes.invoicedOn,
      invoiceNo: quotes.invoiceNo,
      total: quotes.total,
      clientName: clients.name,
    })
    .from(quotes)
    .innerJoin(clients, eq(quotes.clientId, clients.id))
    .where(eq(quotes.id, quoteId))
  if (!quote) return fail('NOT_FOUND', '找不到這張報價單')
  if (!quote.invoicedOn) return fail('INVALID_QUOTE_STATUS', '這張報價單沒有發票紀錄')
  if (!quote.invoiceNo) {
    return fail(
      'INVALID_ARGUMENT',
      '這筆發票紀錄沒有號碼，無法作廢。若是登記打錯，請用「清除發票紀錄」',
    )
  }
  const { invoicedOn, invoiceNo } = quote

  const period = periodStartOf(invoicedOn)
  const bad = checkVoidedOn(voidedOn, period)
  if (bad) return bad
  if (voidedOn < invoicedOn) return fail('INVALID_ARGUMENT', '作廢日不可早於開立日')

  try {
    await db.transaction(async (tx) => {
      await lockInvoiceNo(tx, period, invoiceNo)
      // 條件式更新：連點或兩個分頁同時送出時，第二次會更新不到而失敗
      const [row] = await tx
        .update(quotes)
        .set({ invoicedOn: null, invoiceNo: null, updatedAt: new Date() })
        .where(
          and(
            eq(quotes.id, quoteId),
            eq(quotes.invoiceNo, invoiceNo),
            eq(quotes.invoicedOn, invoicedOn),
          ),
        )
        .returning({ id: quotes.id })
      if (!row) throw new VoidConflict()
      await tx.insert(invoiceVoids).values({
        invoiceNo,
        periodStart: period,
        invoicedOn,
        voidedOn,
        reason: reason.data,
        quoteId,
        quoteNo: quote.quoteNo,
        clientName: quote.clientName,
        amount: quote.total,
        actor,
      })
    })
  } catch (error) {
    if (error instanceof VoidConflict) {
      return fail('INVOICE_ALREADY_VOIDED', '這張發票已經作廢或紀錄剛被變更，請重新整理後再試')
    }
    if (isUniqueViolation(error)) {
      return fail('INVOICE_ALREADY_VOIDED', `${displayInvoiceNo(invoiceNo)} 這一期已經作廢過`)
    }
    throw error
  }

  await logActivity(actor, 'quote.invoice_voided', 'quote', quoteId, {
    quoteNo: quote.quoteNo,
    invoicedOn,
    invoiceNo,
    voidedOn,
    reason: reason.data,
  })
  return { ok: true }
}

/**
 * 發票頁：登記沒有對應報價單的作廢號碼（印壞、開錯的空白發票），
 * 否則這些號碼會被當成空白未使用上傳。號碼必須在該期字軌內、沒登記在報價單上。
 */
export async function voidBlankNumber(
  input: { periodStart: string; invoiceNo: string; reason: string; voidedOn?: string },
  actor: string,
): Promise<ActionState> {
  const periodStart = (input.periodStart ?? '').trim()
  if (!DATE.test(periodStart) || periodStartOf(periodStart) !== periodStart) {
    return fail('INVALID_ARGUMENT', '請選擇期別')
  }
  const no = parseInvoiceNo(input.invoiceNo ?? '')
  if (!no) return fail('INVALID_ARGUMENT', '發票號碼格式為 2 碼英文 + 8 位數字，例如 AB-12345678')
  const invoiceNo = formatInvoiceNo(no.prefix, no.number)
  const reason = REASON.safeParse(input.reason ?? '')
  if (!reason.success) return formError(reason.error)
  const voidedOn = (input.voidedOn ?? '').trim() || today()

  const bad = checkVoidedOn(voidedOn, periodStart)
  if (bad) return bad
  if (voidedOn < periodStart) return fail('INVALID_ARGUMENT', '作廢日不可早於該期第一天')

  let id = ''
  const result = await rejectToState(() =>
    db.transaction(async (tx) => {
      await lockInvoiceNo(tx, periodStart, invoiceNo)
      const [tracks, used, voided] = await Promise.all([
        tracksOf(periodStart, tx),
        usedNumbersOf(periodStart, undefined, tx),
        voidedNumbersOf(periodStart, tx),
      ])
      if (!inAnyTrack(tracks, invoiceNo)) {
        throw new Rejected(
          fail('INVALID_ARGUMENT', `${displayInvoiceNo(invoiceNo)} 不在 ${describePeriod(periodStart)} 登記的字軌內`),
        )
      }
      if (used.includes(invoiceNo)) {
        throw new Rejected(
          fail(
            'INVALID_ARGUMENT',
            `${displayInvoiceNo(invoiceNo)} 已登記在報價單上，請到該報價單的「收款與發票」作廢`,
          ),
        )
      }
      if (voided.includes(invoiceNo)) {
        throw new Rejected(fail('INVOICE_ALREADY_VOIDED', `${displayInvoiceNo(invoiceNo)} 這一期已經作廢過`))
      }
      const [row] = await tx
        .insert(invoiceVoids)
        .values({ invoiceNo, periodStart, voidedOn, reason: reason.data, actor })
        .returning({ id: invoiceVoids.id })
      id = row.id
      return { ok: true } as ActionState
    }),
  ).catch((error: unknown) => {
    // 最後防線：唯一索引
    if (isUniqueViolation(error)) {
      return fail('INVOICE_ALREADY_VOIDED', `${displayInvoiceNo(invoiceNo)} 這一期已經作廢過`)
    }
    throw error
  })
  if (!result.ok) return result

  await logActivity(actor, 'invoice.voided', 'invoice_void', id, {
    periodStart,
    invoiceNo,
    voidedOn,
    reason: reason.data,
  })
  return { ok: true }
}

export type InvoiceVoid = typeof invoiceVoids.$inferSelect

/** 報價單頁：這張單的作廢歷史（新到舊） */
export async function listQuoteVoids(quoteId: string): Promise<InvoiceVoid[]> {
  return db
    .select()
    .from(invoiceVoids)
    .where(eq(invoiceVoids.quoteId, quoteId))
    .orderBy(desc(invoiceVoids.createdAt))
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
  /** 該期作廢的號碼（不算空白） */
  voids: InvoiceVoid[]
  unusedCount: number
}

export async function periodSummary(periodStart: string): Promise<PeriodSummary> {
  const [tracks, invoices, voids] = await Promise.all([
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
    db
      .select()
      .from(invoiceVoids)
      .where(eq(invoiceVoids.periodStart, periodStart))
      .orderBy(asc(invoiceVoids.invoiceNo)),
  ])
  const used = [...invoices.map((i) => i.invoiceNo!), ...voids.map((v) => v.invoiceNo)]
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
    voids,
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
  const lines =
    summary.tracks.length === 0
      ? ['這一期沒有登記字軌，無法算出空白號碼。請到後台「發票」頁補登記後查看。']
      : summary.unusedCount === 0
        ? ['這一期的號碼都用完了，沒有空白號碼。']
        : summary.tracks.flatMap((t) => t.unused.map(describeRange))
  if (summary.voids.length > 0) {
    lines.push(
      `本期作廢 ${summary.voids.length} 張（不是空白號碼，不要上傳）：${summary.voids
        .map((v) => displayInvoiceNo(v.invoiceNo))
        .join('、')}`,
    )
  }
  return lines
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
