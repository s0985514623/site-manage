/**
 * 統一發票的純邏輯：號碼格式、期別、空白未使用號碼區間。
 *
 * 不 import db：報價單頁、發票頁、排程都會用到。
 *
 * - 號碼 = 字軌 2 碼大寫英文 + 8 位數字，統一存成「AB12345678」（不含減號）。
 * - 一期 = 兩個月（1–2、3–4 … 11–12 月），期別以該期第一天（單月 1 日）表示。
 */

export type DateStr = string

export type ParsedInvoiceNo = { prefix: string; number: number }

/** 接受「AB12345678」「ab-12345678」「AB 12345678」，回傳 null 表示格式不對 */
export function parseInvoiceNo(raw: string): ParsedInvoiceNo | null {
  const match = /^([A-Za-z]{2})[\s-]?(\d{8})$/.exec(raw.trim())
  if (!match) return null
  return { prefix: match[1].toUpperCase(), number: Number(match[2]) }
}

export function formatInvoiceNo(prefix: string, number: number): string {
  return `${prefix}${String(number).padStart(8, '0')}`
}

/** 顯示用：AB-12345678 */
export function displayInvoiceNo(invoiceNo: string): string {
  const parsed = parseInvoiceNo(invoiceNo)
  return parsed ? `${parsed.prefix}-${String(parsed.number).padStart(8, '0')}` : invoiceNo
}

/** 日期所在的期別第一天：2026-12-05 → 2026-11-01 */
export function periodStartOf(date: DateStr): DateStr {
  const [y, m] = date.split('-').map(Number)
  const startMonth = m % 2 === 1 ? m : m - 1
  return `${y}-${String(startMonth).padStart(2, '0')}-01`
}

/** 上一期的第一天：2027-01-xx → 2026-11-01 */
export function previousPeriodStart(date: DateStr): DateStr {
  const [y, m] = periodStartOf(date).split('-').map(Number)
  return m === 1 ? `${y - 1}-11-01` : `${y}-${String(m - 2).padStart(2, '0')}-01`
}

/** 顯示用：2026-11-01 → 115 年 11–12 月（民國年，與發票上的期別寫法一致） */
export function describePeriod(periodStart: DateStr): string {
  const [y, m] = periodStart.split('-').map(Number)
  return `${y - 1911} 年 ${m}–${m + 1} 月`
}

/** 單月的第一個週一（1–7 日之間的週一） */
export function isFirstMondayOfOddMonth(date: DateStr): boolean {
  const d = new Date(`${date}T00:00:00Z`)
  return d.getUTCDay() === 1 && (d.getUTCMonth() + 1) % 2 === 1 && d.getUTCDate() <= 7
}

export type Track = { prefix: string; startNo: number; endNo: number }
export type NumberRange = { prefix: string; from: number; to: number }

/**
 * 字軌範圍扣掉已用掉的號碼，回傳連續的空白區間。
 * used 只看同字軌、落在範圍內的號碼；其他的忽略。
 */
export function unusedRanges(track: Track, used: Iterable<string>): NumberRange[] {
  const taken = new Set<number>()
  for (const no of used) {
    const parsed = parseInvoiceNo(no)
    if (parsed && parsed.prefix === track.prefix && parsed.number >= track.startNo && parsed.number <= track.endNo) {
      taken.add(parsed.number)
    }
  }
  const ranges: NumberRange[] = []
  let from: number | null = null
  for (let n = track.startNo; n <= track.endNo; n++) {
    if (taken.has(n)) {
      if (from !== null) ranges.push({ prefix: track.prefix, from, to: n - 1 })
      from = null
    } else if (from === null) {
      from = n
    }
  }
  if (from !== null) ranges.push({ prefix: track.prefix, from, to: track.endNo })
  return ranges
}

/** 顯示用：AB-12345600 ～ AB-12345649（50 張） */
export function describeRange(r: NumberRange): string {
  const count = r.to - r.from + 1
  const a = displayInvoiceNo(formatInvoiceNo(r.prefix, r.from))
  if (count === 1) return `${a}（1 張）`
  return `${a} ～ ${displayInvoiceNo(formatInvoiceNo(r.prefix, r.to))}（${count} 張）`
}

/** 字軌內下一個沒用過的號碼（由小到大），全部用完回傳 null */
export function nextUnused(tracks: Track[], used: Iterable<string>): string | null {
  const usedList = [...used]
  for (const track of tracks) {
    const [first] = unusedRanges(track, usedList)
    if (first) return formatInvoiceNo(first.prefix, first.from)
  }
  return null
}

/** 號碼是否落在其中一段字軌內 */
export function inAnyTrack(tracks: Track[], invoiceNo: string): boolean {
  const parsed = parseInvoiceNo(invoiceNo)
  if (!parsed) return false
  return tracks.some(
    (t) => t.prefix === parsed.prefix && parsed.number >= t.startNo && parsed.number <= t.endNo,
  )
}

/** 下一期的第一天：2026-11-01 → 2027-01-01 */
export function nextPeriodStart(periodStart: DateStr): DateStr {
  const [y, m] = periodStartOf(periodStart).split('-').map(Number)
  return m === 11 ? `${y + 1}-01-01` : `${y}-${String(m + 2).padStart(2, '0')}-01`
}

/**
 * 作廢期限：次期第一個月 15 日（營業稅申報期限）。超過只能改開折讓。
 * 2026-11-01 → 2027-01-15
 */
export function voidDeadline(periodStart: DateStr): DateStr {
  return `${nextPeriodStart(periodStart).slice(0, 7)}-15`
}
