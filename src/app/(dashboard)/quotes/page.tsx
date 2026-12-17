import Link from 'next/link'

import {
  Badge,
  Card,
  EmptyState,
  LinkButton,
  PageHeader,
  Table,
  Td,
  Th,
} from '@/components/ui'
import { formatTw } from '@/lib/dates'
import { formatMoney } from '@/lib/money'
import {
  displayQuoteStatus,
  isQuoteSettled,
  QUOTE_DISPLAY_LABEL,
  QUOTE_DISPLAY_TONE,
  type QuoteDisplayStatus,
} from '@/lib/quote-display'
import { getSettings } from '@/lib/settings'
import { listQuotes } from '@/server/queries'

export const metadata = { title: '報價單' }
export const dynamic = 'force-dynamic'

/** 篩選列的順序：流程中的狀態在前，已結束的在後 */
const STATUS_ORDER: QuoteDisplayStatus[] = [
  'draft',
  'pending_approval',
  'sent',
  'accepted',
  'completed',
  'rejected',
  'cancelled',
  'expired',
]

/**
 * 篩選：
 * - open（預設）：未完成 = 不是已完成、也不是已結束（拒絕、取消、逾期）
 * - 單一顯示狀態（含推導出來的 completed）
 * - uninvoiced：已收款未開發票；unpaid_invoiced：已開發票未收款
 * - all：全部
 */
type Filter = 'open' | 'all' | QuoteDisplayStatus | 'uninvoiced' | 'unpaid_invoiced'

const FILTER_HREF: Partial<Record<Filter, string>> = {
  open: '/quotes',
  all: '/quotes?view=all',
  uninvoiced: '/quotes?invoice=pending',
  unpaid_invoiced: '/quotes?invoice=unpaid',
}

function hrefOf(filter: Filter): string {
  return FILTER_HREF[filter] ?? `/quotes?status=${filter}`
}

function isDisplayStatus(v: unknown): v is QuoteDisplayStatus {
  return typeof v === 'string' && (STATUS_ORDER as string[]).includes(v)
}

function FilterLink({
  label,
  filter,
  current,
  count,
}: {
  label: string
  filter: Filter
  current: Filter
  count: number
}) {
  const active = filter === current
  return (
    <Link
      href={hrefOf(filter)}
      className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm ${
        active ? 'bg-accent text-white' : 'text-muted hover:bg-surface-muted hover:text-foreground'
      }`}
    >
      {label}
      <span className={`ml-1 tabular ${active ? 'text-white/80' : 'text-muted'}`}>{count}</span>
    </Link>
  )
}

export default async function QuotesPage({ searchParams }: PageProps<'/quotes'>) {
  const sp = await searchParams
  const current: Filter =
    sp.view === 'all'
      ? 'all'
      : sp.invoice === 'pending'
        ? 'uninvoiced'
        : sp.invoice === 'unpaid'
          ? 'unpaid_invoiced'
          : isDisplayStatus(sp.status)
            ? sp.status
            : 'open'

  const [quoteRows, config] = await Promise.all([listQuotes(), getSettings()])
  const allRows = quoteRows.map((r) => ({ ...r, display: displayQuoteStatus(r) }))
  type Row = (typeof allRows)[number]

  const isUninvoiced = (r: Row) => Boolean(r.paidOn) && !r.invoicedOn
  // 先開發票再請款：發票已開、還沒收款（已取消等關閉狀態不算）
  const isUnpaidInvoiced = (r: Row) =>
    Boolean(r.invoicedOn) && !r.paidOn && (r.status === 'sent' || r.status === 'accepted')

  const match: Record<Filter, (r: Row) => boolean> = {
    open: (r) => !isQuoteSettled(r.display),
    all: () => true,
    uninvoiced: isUninvoiced,
    unpaid_invoiced: isUnpaidInvoiced,
    ...(Object.fromEntries(
      STATUS_ORDER.map((s) => [s, (r: Row) => r.display === s]),
    ) as Record<QuoteDisplayStatus, (r: Row) => boolean>),
  }
  const count = (f: Filter) => allRows.filter(match[f]).length
  const rows = allRows.filter(match[current])

  const filterLabel: Record<Filter, string> = {
    open: '未完成',
    all: '全部',
    uninvoiced: '已收款未開發票',
    unpaid_invoiced: '已開發票未收款',
    ...QUOTE_DISPLAY_LABEL,
  }

  return (
    <div>
      <PageHeader
        title="報價單"
        description="預設只顯示未完成的單。已同意＋已收款＋已開發票會自動歸到「已完成」"
        action={<LinkButton href="/quotes/new">新增報價單</LinkButton>}
      />

      <Card>
        {allRows.length > 0 && (
          <div className="flex flex-wrap gap-1 border-b border-border px-4 py-3">
            <FilterLink label="未完成" filter="open" current={current} count={count('open')} />
            {STATUS_ORDER.map((value) => (
              <FilterLink
                key={value}
                label={QUOTE_DISPLAY_LABEL[value]}
                filter={value}
                current={current}
                count={count(value)}
              />
            ))}
            <span className="mx-2 border-l border-border" />
            <FilterLink
              label="已收款未開發票"
              filter="uninvoiced"
              current={current}
              count={count('uninvoiced')}
            />
            <FilterLink
              label="已開發票未收款"
              filter="unpaid_invoiced"
              current={current}
              count={count('unpaid_invoiced')}
            />
            <span className="mx-2 border-l border-border" />
            <FilterLink label="全部" filter="all" current={current} count={allRows.length} />
          </div>
        )}

        {allRows.length > 0 && rows.length === 0 ? (
          <EmptyState title={`沒有「${filterLabel[current]}」的報價單`} />
        ) : rows.length === 0 ? (
          <EmptyState
            title="還沒有報價單"
            description={`當某個網站最早到期的項目剩下 ${config.quoteTriggerDays} 天時，系統會自動把該網站在那之後 ${config.quoteWindowDays} 天內到期的項目合併成一張報價單草稿。`}
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>編號</Th>
                <Th>客戶 / 網站</Th>
                <Th>開立日</Th>
                <Th>有效至</Th>
                <Th align="right">合計</Th>
                <Th>狀態</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="hover:bg-surface-muted">
                  <Td className="tabular font-medium">{row.quoteNo}</Td>
                  <Td>
                    {row.clientName}
                    <div className="mt-0.5 text-xs text-muted">
                      {row.siteName ?? (row.projectName ? `專案：${row.projectName}` : row.title)}
                    </div>
                  </Td>
                  <Td className="tabular text-muted">
                    {formatTw(row.issueDate)}
                  </Td>
                  <Td className="tabular text-muted">
                    {formatTw(row.validUntil)}
                  </Td>
                  <Td align="right" className="tabular font-medium">
                    {formatMoney(row.total, row.currency)}
                  </Td>
                  <Td>
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={QUOTE_DISPLAY_TONE[row.display]}>
                        {QUOTE_DISPLAY_LABEL[row.display]}
                      </Badge>
                      {row.display === 'accepted' && !row.paidOn && !row.invoicedOn && (
                        <Badge tone="warning">未收款</Badge>
                      )}
                      {isUninvoiced(row) && <Badge tone="warning">未開發票</Badge>}
                      {isUnpaidInvoiced(row) && <Badge tone="accent">已開發票未收款</Badge>}
                    </span>
                  </Td>
                  <Td align="right">
                    <Link
                      href={`/quotes/${row.id}`}
                      className="text-sm text-accent hover:underline"
                    >
                      查看
                    </Link>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  )
}
