import { formatAmount, fromCents, toCents } from './money'

/**
 * 報價單付款方式（quotes.payment_schedule）。
 * 規格：specs/features/quote/報價單付款方式.feature
 *
 * - null = 一次付清（既有單據、預設值），PDF 印「一次付清　<總額>」。
 * - 陣列 = 分期：每期一個名稱與百分比（正整數），2～MAX_INSTALLMENTS 期、合計 100。
 *   PDF 每期一列「<名稱> <百分比>%　<金額>」。
 *
 * 只是印在報價單上的條款：不做分期收款追蹤。登記收款仍是整張一次（paid_on／paid_amount），
 * 登記第一期收款即視為整張已收，未收款提醒就停了（owner 2026-12-18 決定，見 docs/DECISIONS.md）。
 *
 * 這個檔案前後端共用（表單即時試算、PDF、服務層），不能 import server-only 的東西。
 */

export type PaymentInstallment = { label: string; percent: number }

/** null = 一次付清 */
export type PaymentSchedule = PaymentInstallment[] | null

export const MIN_INSTALLMENTS = 2
export const MAX_INSTALLMENTS = 6
export const INSTALLMENT_LABEL_MAX = 20

/** 表單選「分期」時預填的期別（owner Q3：不做設定頁範本，預填頭款 50／尾款 50） */
export const DEFAULT_INSTALLMENTS: readonly PaymentInstallment[] = [
  { label: '頭款', percent: 50 },
  { label: '尾款', percent: 50 },
]

/**
 * 各期金額（字串，兩位小數）。每期 = 總額 × 百分比，四捨五入到整數元；
 * 最後一期 = 總額減前面各期（吃尾差），所以加總一定等於總額。
 */
export function installmentAmounts(total: string, schedule: readonly PaymentInstallment[]): string[] {
  const totalCents = toCents(total)
  let used = 0
  return schedule.map((inst, index) => {
    if (index === schedule.length - 1) return fromCents(totalCents - used)
    const cents = Math.round((totalCents * inst.percent) / 100 / 100) * 100
    used += cents
    return fromCents(cents)
  })
}

/**
 * PDF「付款方式」欄「付款」那幾列的值。
 * 標籤欄只有 58pt 寬，期別名稱放在值裡（值欄會自動換行），標籤一律印「付款」。
 *
 * - 一次付清：['一次付清　5,000']
 * - 分期：['頭款 50%　2,500', '尾款 50%　2,500']
 */
export function paymentLines(total: string, schedule: PaymentSchedule, currency = 'TWD'): string[] {
  if (!schedule || schedule.length === 0) return [`一次付清　${formatAmount(total, currency)}`]
  const amounts = installmentAmounts(total, schedule)
  return schedule.map((inst, i) => `${inst.label} ${inst.percent}%　${formatAmount(amounts[i], currency)}`)
}
