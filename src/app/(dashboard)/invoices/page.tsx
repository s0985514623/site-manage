import Link from 'next/link'

import { ActionForm, ConfirmForm, Disclosure } from '@/components/action-form'
import {
  Badge,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Table,
  Td,
  Th,
} from '@/components/ui'
import { formatTw, today } from '@/lib/dates'
import {
  describePeriod,
  describeRange,
  displayInvoiceNo,
  formatInvoiceNo,
  periodStartOf,
  previousPeriodStart,
} from '@/lib/invoice'
import { addInvoiceTrackAction, deleteInvoiceTrackAction } from '@/server/actions/invoices'
import { listTrackPeriods, periodSummary } from '@/server/invoices'

export const metadata = { title: '發票' }
export const dynamic = 'force-dynamic'

/** 下一期的第一天 */
function nextPeriodStart(periodStart: string): string {
  const [y, m] = periodStart.split('-').map(Number)
  return m === 11 ? `${y + 1}-01-01` : `${y}-${String(m + 2).padStart(2, '0')}-01`
}

export default async function InvoicesPage({ searchParams }: PageProps<'/invoices'>) {
  const sp = await searchParams
  const current = periodStartOf(today())

  // 期別選單：下一期、本期、往前 5 期，再加上有登記字軌的期別
  const choices = new Set<string>([nextPeriodStart(current), current])
  let p = current
  for (let i = 0; i < 5; i++) {
    p = previousPeriodStart(p)
    choices.add(p)
  }
  for (const period of await listTrackPeriods()) choices.add(period)
  const periods = [...choices].sort().reverse()

  const requested = typeof sp.period === 'string' ? sp.period : ''
  const period = periods.includes(requested) ? requested : current
  const summary = await periodSummary(period)

  return (
    <div className="space-y-6">
      <PageHeader
        title="發票"
        description="登記每期的字軌號碼。系統會用報價單上登記的發票號碼算出空白未使用的號碼，並在單月的第一個週一提醒你上傳上一期的空白號碼"
      />

      <div className="flex flex-wrap gap-1">
        {periods.map((value) => (
          <Link
            key={value}
            href={`/invoices?period=${value}`}
            className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm ${
              value === period
                ? 'bg-accent text-white'
                : 'text-muted hover:bg-surface-muted hover:text-foreground'
            }`}
          >
            {describePeriod(value)}
            {value === current && '（本期）'}
          </Link>
        ))}
      </div>

      <Card
        title={`${describePeriod(period)}字軌`}
        description={
          summary.tracks.length
            ? `共 ${summary.tracks.reduce((n, t) => n + t.total, 0)} 張，已用 ${summary.tracks.reduce((n, t) => n + t.used, 0)} 張，空白 ${summary.unusedCount} 張`
            : '這一期還沒有登記字軌'
        }
      >
        {summary.tracks.length > 0 && (
          <Table>
            <thead>
              <tr>
                <Th>字軌號碼</Th>
                <Th align="right">已用 / 總數</Th>
                <Th>空白未使用</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {summary.tracks.map((t) => (
                <tr key={t.id}>
                  <Td className="tabular font-medium">
                    {displayInvoiceNo(formatInvoiceNo(t.prefix, t.startNo))} ～{' '}
                    {String(t.endNo).padStart(8, '0')}
                    {t.note && <div className="mt-0.5 text-xs text-muted">{t.note}</div>}
                  </Td>
                  <Td align="right" className="tabular">
                    {t.used} / {t.total}
                  </Td>
                  <Td className="tabular text-sm">
                    {t.unused.length === 0 ? (
                      <Badge tone="safe">已用完</Badge>
                    ) : (
                      <ul className="space-y-0.5">
                        {t.unused.map((r) => (
                          <li key={r.from}>{describeRange(r)}</li>
                        ))}
                      </ul>
                    )}
                  </Td>
                  <Td align="right">
                    <ConfirmForm
                      action={deleteInvoiceTrackAction}
                      label="刪除"
                      confirmLabel="確定刪除"
                      message="只刪除這段字軌的登記，報價單上的發票號碼不受影響。"
                    >
                      <input type="hidden" name="id" value={t.id} />
                    </ConfirmForm>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}

        <div className="border-t border-border p-5">
          <Disclosure label="登記字軌">
            <ActionForm action={addInvoiceTrackAction} submitLabel="登記" resetOnSuccess>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="期別" required>
                  <Select name="periodStart" defaultValue={period}>
                    {periods.map((value) => (
                      <option key={value} value={value}>
                        {describePeriod(value)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="字軌" required hint="2 碼英文，例如 AB">
                  <Input name="prefix" required maxLength={2} placeholder="AB" />
                </Field>
                <Field label="起號" required hint="8 位數字">
                  <Input name="startNo" required inputMode="numeric" maxLength={8} placeholder="12345600" />
                </Field>
                <Field label="迄號" required hint="8 位數字，含這一號">
                  <Input name="endNo" required inputMode="numeric" maxLength={8} placeholder="12345649" />
                </Field>
                <Field label="備註" className="sm:col-span-2">
                  <Input name="note" />
                </Field>
              </div>
            </ActionForm>
          </Disclosure>
        </div>
      </Card>

      <Card title={`${describePeriod(period)}已開發票`}>
        {summary.invoices.length === 0 ? (
          <EmptyState title="這一期還沒有登記發票" />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>發票號碼</Th>
                <Th>開立日</Th>
                <Th>客戶</Th>
                <Th>報價單</Th>
              </tr>
            </thead>
            <tbody>
              {summary.invoices.map((i) => (
                <tr key={i.quoteId}>
                  <Td className="tabular font-medium">{displayInvoiceNo(i.invoiceNo)}</Td>
                  <Td className="tabular text-muted">{formatTw(i.invoicedOn)}</Td>
                  <Td>{i.clientName}</Td>
                  <Td>
                    <Link href={`/quotes/${i.quoteId}`} className="text-sm text-accent hover:underline">
                      {i.quoteNo}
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
