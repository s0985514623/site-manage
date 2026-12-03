import { asc } from 'drizzle-orm'

import type { ProviderOption } from '@/components/provider-select'
import { db } from '@/db'
import { providers } from '@/db/schema'

/** 供應商下拉選單的選項（依排序），給服務項目表單與轉維運表單用 */
export async function listProviderOptions(): Promise<ProviderOption[]> {
  const rows = await db.query.providers.findMany({
    orderBy: [asc(providers.sortOrder), asc(providers.name)],
  })
  return rows.map((p) => ({ name: p.name, serviceTypes: p.serviceTypes }))
}
