import 'server-only'

import { asc, eq } from 'drizzle-orm'

import { db } from '@/db'
import { clients, plans, projects, sites } from '@/db/schema'

/**
 * 報價單表單（/quotes/new 建立、/quotes/[id]/edit 編輯）的選單資料。
 * 兩頁用同一組查詢，避免選單內容漂移。
 */
export async function loadQuoteFormOptions() {
  const [clientRows, siteRows, projectRows, planRows] = await Promise.all([
    db
      .select({ id: clients.id, name: clients.name, status: clients.status })
      .from(clients)
      .orderBy(asc(clients.name)),
    db
      .select({ id: sites.id, name: sites.name, clientId: sites.clientId })
      .from(sites)
      .orderBy(asc(sites.name)),
    db
      .select({ id: projects.id, name: projects.name, clientId: projects.clientId, siteId: projects.siteId })
      .from(projects)
      .orderBy(asc(projects.name)),
    db
      .select({ id: plans.id, name: plans.name, specNote: plans.specNote, priceAmount: plans.priceAmount })
      .from(plans)
      .where(eq(plans.active, true))
      .orderBy(asc(plans.sortOrder)),
  ])
  return { clientRows, siteRows, projectRows, planRows }
}
