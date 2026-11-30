import { runCronJob } from '@/lib/cron'
import { runInvoiceBlankReminder } from '@/server/invoices'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * 空白發票上傳提醒（每週一 09:00）。只有單月的第一個週一會真的推送，
 * 列出上一期字軌中沒用掉的號碼區間。
 *
 *   curl -H "Authorization: Bearer $CRON_SECRET" "$APP_URL/api/cron/invoice-blank?dryRun=1"
 */
export async function GET(request: Request) {
  return runCronJob('invoice-blank', request, async ({ dryRun }) => {
    const result = await runInvoiceBlankReminder(dryRun)
    return Response.json({ ok: true, dryRun, ...result })
  })
}
