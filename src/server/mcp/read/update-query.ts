import { asc, desc, type SQL } from 'drizzle-orm'

import { db } from '@/db'
import { updateImages, updates } from '@/db/schema'
import { toUpdate } from '../dto'

/** 近況由新到舊；圖片只讀檔名、類型、大小（不讀本體） */
export async function latestUpdates(where: SQL, limit: number) {
  const rows = await db.query.updates.findMany({
    where,
    orderBy: [desc(updates.createdAt), desc(updates.id)],
    limit,
    with: {
      images: {
        columns: { filename: true, contentType: true, sizeBytes: true },
        orderBy: [asc(updateImages.sortOrder)],
      },
    },
  })
  return rows.map(toUpdate)
}
