import { z } from 'zod'

import { ToolError } from '../result'

/**
 * 讀取工具共用：分頁參數、id 檢查、關鍵字比對。
 */

export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100

/** list_* 工具共用的分頁參數 */
export const pageShape = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .optional()
    .describe(`每頁筆數，預設 ${DEFAULT_LIMIT}、上限 ${MAX_LIMIT}`),
  offset: z.number().int().min(0).optional().describe('略過前幾筆，預設 0；用上一頁回傳的 nextOffset'),
}

export type Page<T> = { items: T[]; total: number; nextOffset: number | null }

export function pageParams(args: { limit?: number; offset?: number }) {
  return { limit: args.limit ?? DEFAULT_LIMIT, offset: args.offset ?? 0 }
}

export function toPage<T>(items: T[], total: number, args: { limit?: number; offset?: number }): Page<T> {
  const { offset } = pageParams(args)
  const end = offset + items.length
  return { items, total, nextOffset: end < total ? end : null }
}

/** 已經全部讀進記憶體的列表（資料量小、篩選要在程式裡算）直接切頁 */
export function paginate<T>(all: T[], args: { limit?: number; offset?: number }): Page<T> {
  const { limit, offset } = pageParams(args)
  return toPage(all.slice(offset, offset + limit), all.length, args)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const idShape = (what: string) => z.string().describe(`${what}的 id（UUID）`)

/** 不是 UUID 的 id 一律視為找不到（不讓資料庫丟型別錯誤變成「系統錯誤」） */
export function isUuid(id: string | undefined | null): id is string {
  return typeof id === 'string' && UUID.test(id)
}

export function notFound(what: string): never {
  throw new ToolError(`找不到這個${what}`, 'NOT_FOUND')
}

export function requireId(id: string, what: string): string {
  if (!isUuid(id)) notFound(what)
  return id
}

/** ILIKE 用的 pattern：跳脫 % _ \，前後加 % */
export function likePattern(query: string): string {
  return `%${query.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}

export const DATE_SHAPE = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式為 YYYY-MM-DD')
