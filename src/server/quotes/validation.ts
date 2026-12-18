import { z } from 'zod'

import { taxModeEnum } from '@/db/schema'
import {
  INSTALLMENT_LABEL_MAX,
  MAX_INSTALLMENTS,
  MIN_INSTALLMENTS,
  type PaymentInstallment,
} from '@/lib/payment-schedule'

/**
 * 報價單建立（manual.ts）與編輯（edit.ts）共用的驗證規則。
 * 兩邊一定要用同一套，否則「建得出來卻改不回去」或反過來。
 */

export const DATE = /^\d{4}-\d{2}-\d{2}$/
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const TAX_MODES = taxModeEnum.enumValues as readonly string[]

/** 單號：英數字、底線、減號，最多 40 字 */
export const QUOTE_NO = /^[\w-]{1,40}$/
export const QUOTE_NO_MESSAGE = '單號只能用英數字、底線或減號（最多 40 字）'

/** 幣別：三碼大寫代碼（呼叫端先 toUpperCase） */
export const CURRENCY = /^[A-Z]{3}$/
export const CURRENCY_MESSAGE = '幣別請用三碼代碼（例如 TWD、USD）'

/** 格式正確且真的存在的日期（擋掉 2026-13-40、2026-02-30） */
export function isRealDate(v: string): boolean {
  if (!DATE.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

/** 一列報價明細（說明必填、數量 > 0、單價 >= 0；單位預設「式」） */
export const quoteItemSchema = z.object({
  description: z.string().trim().min(1, '請填寫項目說明'),
  specNote: z.string().trim().optional(),
  quantity: z
    .string()
    .trim()
    .refine((v) => v !== '' && Number.isFinite(Number(v)) && Number(v) > 0, '數量必須大於 0'),
  unit: z.string().trim().min(1).default('式'),
  unitPrice: z
    .string()
    .trim()
    .min(1, '請填寫單價')
    .refine((v) => Number.isFinite(Number(v)) && Number(v) >= 0, '單價不可為負數'),
  planId: z.string().trim().optional(),
})

/**
 * 付款方式的輸入：null = 一次付清；陣列 = 分期。
 * 百分比可以是數字（MCP）或字串（後台表單），驗證時一律轉成數字。
 */
export type PaymentScheduleInput = { label: string; percent: number | string }[] | null

const installmentSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, '請填寫每一期的名稱')
    .max(INSTALLMENT_LABEL_MAX, `每一期的名稱最多 ${INSTALLMENT_LABEL_MAX} 字`),
  percent: z.preprocess(
    // 字串（後台表單）只收純數字：50.0、1e1、0x32 這類 Number() 轉得過的寫法一律拒絕
    (v) => (typeof v === 'string' ? (/^\d+$/.test(v.trim()) ? Number(v.trim()) : Number.NaN) : v),
    z
      .number({ message: '每一期的百分比必須是 1～99 的整數' })
      .int('每一期的百分比必須是 1～99 的整數')
      .min(1, '每一期的百分比必須是 1～99 的整數')
      .max(99, '每一期的百分比必須是 1～99 的整數'),
  ),
})

/** 分期：2～6 期、名稱必填、百分比為 1～99 的整數、合計 100 */
export const paymentScheduleSchema = z
  .array(installmentSchema)
  .min(MIN_INSTALLMENTS, `分期至少要 ${MIN_INSTALLMENTS} 期；只有一期請選一次付清`)
  .max(MAX_INSTALLMENTS, `分期最多 ${MAX_INSTALLMENTS} 期`)
  .refine((rows) => rows.reduce((sum, r) => sum + r.percent, 0) === 100, '各期百分比合計必須是 100%')

/**
 * 驗證付款方式。null = 一次付清（回傳 null）；分期回傳整理過（名稱去空白、百分比轉數字）的陣列。
 * 失敗回傳 { error } 訊息。
 */
export function checkPaymentSchedule(
  input: PaymentScheduleInput,
): { ok: true; value: PaymentInstallment[] | null } | { ok: false; error: string } {
  if (input === null) return { ok: true, value: null }
  const parsed = paymentScheduleSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? '付款方式不正確' }
  return { ok: true, value: parsed.data.map((r) => ({ label: r.label, percent: r.percent })) }
}

/** 換行統一成 \n：瀏覽器送出 textarea 時是 \r\n，原樣存檔不應被當成有變更 */
export function normalizeNewlines(v: string): string
export function normalizeNewlines(v: string | undefined): string | undefined
export function normalizeNewlines(v: string | undefined): string | undefined {
  return v === undefined ? v : v.replace(/\r\n?/g, '\n')
}

/** Postgres 唯一索引衝突（23505），drizzle 有時包在 cause 裡 */
export function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } }
  return e?.code === '23505' || e?.cause?.code === '23505'
}
