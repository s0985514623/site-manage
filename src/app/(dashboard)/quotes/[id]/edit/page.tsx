import { notFound, redirect } from 'next/navigation'
import { asc, eq } from 'drizzle-orm'

import { ManualQuoteForm, type QuoteFormEdit } from '@/components/manual-quote-form'
import { Card, PageHeader } from '@/components/ui'
import { db } from '@/db'
import { quoteItems, quotes } from '@/db/schema'
import { plusDays, type BillingCycle } from '@/lib/dates'
import { SERVICE_TYPE_LABEL } from '@/lib/labels'
import type { TaxMode } from '@/lib/money'
import { getSettings } from '@/lib/settings'
import { isQuoteEditable, quoteEditMode, quoteVersion } from '@/server/quotes/edit'

import { loadQuoteFormOptions } from '../../_form-options'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: PageProps<'/quotes/[id]/edit'>) {
  const { id } = await params
  const quote = await db.query.quotes.findFirst({ where: eq(quotes.id, id), columns: { quoteNo: true } })
  return { title: quote ? `編輯 ${quote.quoteNo}` : '編輯報價單' }
}

/**
 * 編輯還沒寄出的報價單（草稿、等你確認）。上傳的 PDF 報價單與其他狀態不能編輯，直接打網址會被導回報價單頁。
 * 規則在 src/server/quotes/edit.ts；表單與建立共用 ManualQuoteForm。
 */
export default async function EditQuotePage({ params }: PageProps<'/quotes/[id]/edit'>) {
  const { id } = await params
  const quote = await db.query.quotes.findFirst({
    where: eq(quotes.id, id),
    with: {
      client: { columns: { name: true } },
      site: { columns: { name: true } },
      project: { columns: { name: true } },
      items: {
        orderBy: [asc(quoteItems.sortOrder), asc(quoteItems.id)],
        with: {
          service: { columns: { identifier: true, type: true, expiresAt: true, billingCycle: true } },
        },
      },
    },
  })
  if (!quote) notFound()

  const mode = quoteEditMode({
    source: quote.source,
    hasServiceItems: quote.items.some((i) => i.serviceId !== null),
  })
  if (!mode || !isQuoteEditable(quote)) redirect(`/quotes/${quote.id}`)

  const [{ clientRows, siteRows, projectRows, planRows }, config] = await Promise.all([
    loadQuoteFormOptions(),
    getSettings(),
  ])

  const edit: QuoteFormEdit = {
    quoteId: quote.id,
    expectedUpdatedAt: quoteVersion(quote.updatedAt),
    mode,
    pendingApproval: quote.status === 'pending_approval',
    lockedLabels: {
      client: quote.client.name,
      site: quote.site?.name ?? null,
      project: quote.project?.name ?? null,
      currency: quote.currency,
    },
    values: {
      title: quote.projectName ?? '',
      quoteNo: quote.quoteNo,
      issueDate: quote.issueDate,
      validUntil: quote.validUntil,
      currency: quote.currency,
      deliveryMethod: quote.deliveryMethod ?? '',
      paymentNote: quote.paymentNote ?? '',
      paymentSchedule: quote.paymentSchedule ?? null,
      note: quote.note ?? '',
    },
    items: quote.items.map((item) => ({
      itemId: item.id,
      description: item.description,
      specNote: item.specNote ?? '',
      quantity: item.quantity,
      unit: item.unit,
      unitPrice: item.unitPrice,
      // 服務被刪掉時 service_id 會被 set null，那一列就當自由明細
      service:
        item.serviceId && item.service
          ? {
              label: `${item.service.identifier}（${SERVICE_TYPE_LABEL[item.service.type]}）`,
              // 期間以這張單開立時的起日為準（服務頁之後改過到期日也不受影響），與服務層一致
              expiresAt: item.periodStart ? plusDays(item.periodStart, -1) : item.service.expiresAt,
              billingCycle: item.service.billingCycle as BillingCycle,
            }
          : null,
    })),
  }

  return (
    <div>
      <PageHeader
        title={`編輯報價單 ${quote.quoteNo}`}
        back={{ href: `/quotes/${quote.id}`, label: '回報價單' }}
        description={
          mode === 'renewal'
            ? '續約報價單：可改標題、日期、稅別、單價、續約期數與明細；客戶、網站、幣別不能改。存檔後仍是草稿，不會寄出'
            : '存檔後仍是草稿，不會寄出；確認內容後再到報價單頁寄給客戶'
        }
      />
      <Card>
        <div className="p-5">
          <ManualQuoteForm
            clients={clientRows.filter((c) => c.status === 'active' || c.id === quote.clientId)}
            sites={siteRows}
            projects={projectRows}
            plans={planRows}
            defaults={{
              clientId: quote.clientId,
              siteId: quote.siteId ?? '',
              projectId: quote.projectId ?? '',
              issueDate: quote.issueDate,
              validDays: config.quoteValidDays,
              taxMode: quote.taxMode as TaxMode,
              // 金額用這張單自己的稅率試算（服務層也用這個）
              taxRate: quote.taxRate,
              // 沒存條款（null）時 PDF 印設定頁的條款，表單照實際印出的內容帶入
              // 沒存條款（null）的單 PDF 印設定頁條款；表單留空就維持原狀，不把設定頁條款快照進來
              terms: quote.terms ?? '',
            }}
            edit={edit}
          />
        </div>
      </Card>
    </div>
  )
}
