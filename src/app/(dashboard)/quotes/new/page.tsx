import { ManualQuoteForm } from '@/components/manual-quote-form'
import { Card, PageHeader } from '@/components/ui'
import { today } from '@/lib/dates'
import { getSettings } from '@/lib/settings'

import { loadQuoteFormOptions } from '../_form-options'

export const metadata = { title: '新增報價單' }
export const dynamic = 'force-dynamic'

/**
 * 手動建立報價單。可只掛客戶，也可以掛網站或專案；
 * 從網站頁／專案頁／客戶頁進來時帶 ?siteId= / ?projectId= / ?clientId= 預選。
 */
export default async function NewQuotePage({ searchParams }: PageProps<'/quotes/new'>) {
  const sp = await searchParams
  const pick = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '')

  const [{ clientRows, siteRows, projectRows, planRows }, config] = await Promise.all([
    loadQuoteFormOptions(),
    getSettings(),
  ])

  // 預選：專案 > 網站 > 客戶，客戶跟著專案或網站走
  const project = projectRows.find((p) => p.id === pick(sp.projectId))
  const site = siteRows.find((s) => s.id === (project?.siteId ?? pick(sp.siteId)))
  const clientId =
    project?.clientId ?? site?.clientId ?? clientRows.find((c) => c.id === pick(sp.clientId))?.id ?? ''

  const issueDate = today()

  return (
    <div>
      <PageHeader
        title="新增報價單"
        back={{ href: '/quotes', label: '報價單列表' }}
        description="自行輸入明細建立報價單，建立後停在草稿，可在報價單頁寄出。要續約代管項目請到網站頁按「開立續約報價單」"
      />
      <Card>
        <div className="p-5">
          <ManualQuoteForm
            clients={clientRows.filter((c) => c.status === 'active' || c.id === clientId)}
            sites={siteRows}
            projects={projectRows}
            plans={planRows}
            defaults={{
              clientId,
              siteId: site?.id ?? '',
              projectId: project?.id ?? '',
              issueDate,
              validDays: config.quoteValidDays,
              taxMode: config.defaultTaxMode,
              taxRate: config.defaultTaxRate,
              terms: config.quoteTerms ?? '',
            }}
          />
        </div>
      </Card>
    </div>
  )
}
