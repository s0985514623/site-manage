import Link from 'next/link'
import { notFound } from 'next/navigation'
import { and, asc, desc, eq, isNull, ne, or } from 'drizzle-orm'

import { ActionForm, ConfirmForm, Disclosure } from '@/components/action-form'
import {
  Badge,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Input,
  LinkButton,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
  Th,
} from '@/components/ui'
import { db } from '@/db'
import { activityLogs, quoteAttachments, quoteItems, quotes, services } from '@/db/schema'
import { advanceByCycle, formatPeriod, formatTw, today, type BillingCycle } from '@/lib/dates'
import { features } from '@/lib/env'
import { SERVICE_TYPE_LABEL } from '@/lib/labels'
import { formatMoney } from '@/lib/money'
import {
  cancelQuoteAction,
  deleteQuoteAction,
  markAccepted,
  registerPaymentAction,
  markQuoteRenewed,
  markUploadedQuoteRenewed,
  markRejected,
  sendQuote,
} from '@/server/actions/quotes'
import {
  deleteAttachment,
  uploadAttachment,
} from '@/server/actions/attachments'
import { clearInvoiceAction, recordInvoiceAction, voidInvoiceAction } from '@/server/actions/invoices'
import { listQuoteVoids, suggestInvoiceNo } from '@/server/invoices'
import { isQuoteDeletable } from '@/server/quotes/delete'
import { isQuoteEditable } from '@/server/quotes/edit'
import { quoteRecipients } from '@/server/queries'
import { displayInvoiceNo, periodStartOf, voidDeadline } from '@/lib/invoice'
import { displayQuoteStatus, QUOTE_DISPLAY_LABEL, QUOTE_DISPLAY_TONE } from '@/lib/quote-display'

export const dynamic = 'force-dynamic'

async function getQuote(id: string) {
  return db.query.quotes.findFirst({
    where: eq(quotes.id, id),
    with: {
      client: true,
      site: true,
      project: true,
      items: { orderBy: [asc(quoteItems.sortOrder)] },
      file: { columns: { filename: true, sizeBytes: true, uploadedBy: true, createdAt: true } },
      attachments: {
        // 刻意不取 data：那是檔案本體，開個頁面不該把幾 MB 讀進記憶體
        columns: {
          id: true,
          kind: true,
          filename: true,
          contentType: true,
          sizeBytes: true,
          signedOn: true,
          note: true,
          uploadedBy: true,
          createdAt: true,
        },
        orderBy: [desc(quoteAttachments.createdAt)],
      },
    },
  })
}

export async function generateMetadata({ params }: PageProps<'/quotes/[id]'>) {
  const { id } = await params
  const quote = await db.query.quotes.findFirst({ where: eq(quotes.id, id) })
  return { title: quote?.quoteNo ?? '報價單' }
}


const ATTACHMENT_KIND_LABEL = {
  signed_quote: '回簽報價單',
  payment_proof: '匯款證明',
  other: '其他',
} as const

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function Meta({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className="tabular mt-0.5 text-sm font-medium">{value}</div>
    </div>
  )
}

export default async function QuoteDetailPage({
  params,
}: PageProps<'/quotes/[id]'>) {
  const { id } = await params
  const quote = await getQuote(id)
  if (!quote) notFound()

  const recipients = await quoteRecipients(quote.clientId)
  const canSend =
    quote.status === 'draft' || quote.status === 'pending_approval'
  const uploaded = quote.source === 'uploaded'
  const isClosed =
    quote.status === 'cancelled' ||
    quote.status === 'rejected' ||
    quote.status === 'expired'

  const deletable = isQuoteDeletable(quote)
  // 上傳的 PDF 報價單不能編輯（owner Q5），isQuoteEditable 已排除
  const editable = isQuoteEditable(quote)

  const suggestedInvoiceNo =
    !quote.invoicedOn && (quote.paidOn || quote.status === 'sent' || quote.status === 'accepted')
      ? await suggestInvoiceNo()
      : null
  const invoiceVoids = await listQuoteVoids(quote.id)
  /** 收款／發票只在可登記的狀態顯示；草稿、取消等狀態若曾作廢，只顯示作廢紀錄 */
  const canBill = Boolean(quote.paidOn) || quote.status === 'sent' || quote.status === 'accepted'
  const voidHistory = (
    <>
      <h5 className="mb-2 text-xs font-bold text-muted">作廢紀錄</h5>
      <ul className="space-y-1 text-sm">
        {invoiceVoids.map((v) => (
          <li key={v.id}>
            <Badge tone="neutral">已作廢</Badge>{' '}
            <span className="tabular font-medium">{displayInvoiceNo(v.invoiceNo)}</span>
            <span className="text-muted">
              {v.invoicedOn && <>（開立 <span className="tabular">{formatTw(v.invoicedOn)}</span>）</>}
              ，作廢 <span className="tabular">{formatTw(v.voidedOn)}</span>：{v.reason}
            </span>
          </li>
        ))}
      </ul>
    </>
  )

  // 上傳的報價單沒有明細：標記已續約時改由管理者勾選這個網站要推進的項目
  const canRenewUploaded =
    uploaded && quote.siteId !== null && (quote.status === 'sent' || quote.status === 'accepted')
  const uploadedRenewed = canRenewUploaded
    ? Boolean(
        await db.query.activityLogs.findFirst({
          where: and(eq(activityLogs.action, 'quote.renewed'), eq(activityLogs.entityId, quote.id)),
          columns: { id: true },
        }),
      )
    : false
  const renewCandidates =
    canRenewUploaded && !uploadedRenewed
      ? await db.query.services.findMany({
          where: and(
            eq(services.siteId, quote.siteId!),
            eq(services.isOurs, true),
            ne(services.status, 'cancelled'),
            or(isNull(services.currentQuoteId), eq(services.currentQuoteId, quote.id)),
          ),
          orderBy: [asc(services.expiresAt)],
        })
      : []

  return (
    <div className="space-y-6">
      <PageHeader
        title={quote.quoteNo}
        back={{ href: '/quotes', label: '報價單列表' }}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={QUOTE_DISPLAY_TONE[displayQuoteStatus(quote)]}>
              {QUOTE_DISPLAY_LABEL[displayQuoteStatus(quote)]}
            </Badge>
            <Link
              href={`/clients/${quote.clientId}`}
              className="hover:text-accent hover:underline"
            >
              {quote.client.name}
            </Link>
            {quote.site && (
              <>
                <span>·</span>
                <Link
                  href={`/sites/${quote.site.id}`}
                  className="hover:text-accent hover:underline"
                >
                  {quote.site.name}
                </Link>
              </>
            )}
            {quote.project && (
              <>
                <span>·</span>
                <Link
                  href={`/projects/${quote.project.id}`}
                  className="hover:text-accent hover:underline"
                >
                  專案：{quote.project.name}
                </Link>
              </>
            )}
            {!quote.site && !quote.project && quote.projectName && (
              <>
                <span>·</span>
                <span>{quote.projectName}</span>
              </>
            )}
          </span>
        }
        action={
          <div className="flex flex-wrap gap-2">
            {editable && <LinkButton href={`/quotes/${quote.id}/edit`}>編輯</LinkButton>}
            <LinkButton href={`/api/quotes/${quote.id}/pdf`} variant="secondary">
              檢視 PDF
            </LinkButton>
          </div>
        }
      />

      {quote.status === 'pending_approval' && (
        <div className="rounded-xl border border-warning/30 bg-warning-bg px-5 py-4 text-sm text-warning">
          已推播到 LINE 等你確認。你可以在 LINE 上按「確認寄出」，
          也可以在這個頁面直接處理——兩邊只會生效一次。
        </div>
      )}

      {!uploaded && !isClosed && Number(quote.total) === 0 && (
        <div className="rounded-xl border border-warning/30 bg-warning-bg px-5 py-4 text-sm text-warning">
          這張報價單合計 0 元。如果是贈送項目可以照常寄出；如果是漏填單價，{editable ? '請按「編輯」修正。' : '請刪除後重新建立。'}
        </div>
      )}

      {recipients.length === 0 && canSend && (
        <div className="rounded-xl border border-overdue/30 bg-overdue-bg px-5 py-4 text-sm text-overdue">
          這個客戶沒有設定報價單收件人，無法寄出。請先到{' '}
          <Link
            href={`/clients/${quote.clientId}`}
            className="font-medium underline"
          >
            客戶頁面
          </Link>{' '}
          替至少一位聯絡人勾選「接收報價單」並填寫 Email。
        </div>
      )}

      <Card>
        <div className="grid grid-cols-2 gap-5 p-5 sm:grid-cols-4">
          <Meta label="開立日期" value={formatTw(quote.issueDate)} />
          <Meta label="報價有效至" value={formatTw(quote.validUntil)} />
          {uploaded ? (
            <Meta label="來源" value="上傳的 PDF" />
          ) : (
            <Meta
              label="合併基準日"
              value={
                quote.anchorDate
                  ? formatTw(quote.anchorDate)
                  : quote.projectId
                    ? '—（專案報價）'
                    : '—（手動建立）'
              }
            />
          )}
          <Meta
            label="合計"
            value={formatMoney(quote.total, quote.currency)}
          />
        </div>

        {uploaded ? (
          <div className="border-t border-border px-5 py-4 text-sm">
            <p>
              這張報價單是上傳的 PDF
              {quote.file && (
                <span className="text-muted">
                  （{quote.file.filename}，{formatBytes(quote.file.sizeBytes)}）
                </span>
              )}
              ，系統只記錄合計金額。寄給客戶時附上的就是這個檔案。
            </p>
            <a
              href={`/api/quotes/${quote.id}/pdf`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-block font-medium text-accent hover:underline"
            >
              開啟 PDF →
            </a>
          </div>
        ) : (
          <>
        <Table>
          <thead>
            <tr>
              <Th>項目</Th>
              <Th>服務期間</Th>
              <Th align="right">金額</Th>
            </tr>
          </thead>
          <tbody>
            {quote.items.map((item) => {
              const [name] = item.description.split('（')
              return (
                <tr key={item.id}>
                  <Td>{name.trim()}</Td>
                  <Td className="tabular text-muted">
                    {item.periodStart && item.periodEnd
                      ? formatPeriod(item.periodStart, item.periodEnd)
                      : '—'}
                  </Td>
                  <Td align="right" className="tabular">
                    {formatMoney(item.amount, quote.currency)}
                  </Td>
                </tr>
              )
            })}
          </tbody>
        </Table>

        <div className="flex justify-end p-5">
          <dl className="w-64 space-y-1.5 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted">
                {quote.taxMode === 'inclusive' ? '未稅小計' : '小計'}
              </dt>
              <dd className="tabular">
                {formatMoney(quote.subtotal, quote.currency)}
              </dd>
            </div>
            {quote.taxMode !== 'none' && (
              <div className="flex justify-between">
                <dt className="text-muted">
                  營業稅 {Math.round(Number(quote.taxRate) * 100)}%
                </dt>
                <dd className="tabular">
                  {formatMoney(quote.taxAmount, quote.currency)}
                </dd>
              </div>
            )}
            <div className="flex justify-between border-t border-border pt-1.5 font-bold">
              <dt>合計</dt>
              <dd className="tabular text-base">
                {formatMoney(quote.total, quote.currency)}
              </dd>
            </div>
          </dl>
        </div>
          </>
        )}
      </Card>

      {quote.sentAt && (
        <Card title="寄送紀錄">
          <div className="p-5 text-sm">
            <p>
              寄出時間{' '}
              <span className="tabular">
                {quote.sentAt.toLocaleString('zh-TW', {
                  timeZone: 'Asia/Taipei',
                })}
              </span>
            </p>
            <p className="mt-2 text-muted">
              收件人：{(quote.sentTo ?? []).join('、') || '—'}
            </p>
          </div>
        </Card>
      )}

      <Card
        title="回簽與憑證"
        description="客戶簽回的報價單、匯款證明。檔案存在資料庫裡，會隨資料庫一起備份"
      >
        {quote.attachments.length === 0 ? (
          <EmptyState
            title="還沒有上傳任何檔案"
            description="客戶簽回報價單後，把掃描檔或照片上傳存檔，日後對帳與爭議時就有憑據。"
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>檔案</Th>
                <Th>類型</Th>
                <Th>回簽日</Th>
                <Th align="right">大小</Th>
                <Th>上傳時間</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {quote.attachments.map((file) => (
                <tr key={file.id} className="align-top hover:bg-surface-muted">
                  <Td>
                    <a
                      href={`/api/attachments/${file.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-accent hover:underline"
                    >
                      {file.filename}
                    </a>
                    {file.note && (
                      <div className="mt-0.5 text-xs text-muted">{file.note}</div>
                    )}
                  </Td>
                  <Td>
                    <Badge
                      tone={file.kind === 'signed_quote' ? 'safe' : 'neutral'}
                    >
                      {ATTACHMENT_KIND_LABEL[file.kind]}
                    </Badge>
                  </Td>
                  <Td className="tabular text-muted">
                    {file.signedOn ? formatTw(file.signedOn) : '—'}
                  </Td>
                  <Td align="right" className="tabular text-muted">
                    {formatBytes(file.sizeBytes)}
                  </Td>
                  <Td className="tabular text-xs text-muted">
                    {file.createdAt.toLocaleString('zh-TW', {
                      timeZone: 'Asia/Taipei',
                    })}
                  </Td>
                  <Td align="right">
                    <div className="flex items-center justify-end gap-3">
                      <a
                        href={`/api/attachments/${file.id}?download=1`}
                        className="text-sm text-accent hover:underline"
                      >
                        下載
                      </a>
                      <details>
                        <summary className="cursor-pointer list-none text-sm text-muted hover:text-foreground">
                          刪除
                        </summary>
                        <div className="mt-3 w-64 text-left">
                          <ConfirmForm
                            action={deleteAttachment}
                            label="刪除這個檔案"
                            confirmLabel="確定刪除"
                            message="刪除後無法復原。"
                          >
                            <input type="hidden" name="id" value={file.id} />
                            <input
                              type="hidden"
                              name="quoteId"
                              value={quote.id}
                            />
                          </ConfirmForm>
                        </div>
                      </details>
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}

        <div className="border-t border-border p-5">
          <Disclosure label="上傳檔案">
            <ActionForm
              action={uploadAttachment}
              submitLabel="上傳"
              resetOnSuccess
            >
              <input type="hidden" name="quoteId" value={quote.id} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label="檔案"
                  required
                  className="sm:col-span-2"
                  hint="PDF、JPG、PNG、HEIC、WebP，單檔上限 10MB"
                >
                  <Input
                    name="file"
                    type="file"
                    required
                    accept=".pdf,.jpg,.jpeg,.png,.heic,.webp,application/pdf,image/*"
                    className="file:mr-3 file:rounded-md file:border-0 file:bg-surface-muted file:px-3 file:py-1.5 file:text-sm"
                  />
                </Field>
                <Field label="類型">
                  <Select name="kind" defaultValue="signed_quote">
                    {Object.entries(ATTACHMENT_KIND_LABEL).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="回簽日" hint="客戶簽署的日期，與上傳日未必相同">
                  <Input name="signedOn" type="date" />
                </Field>
                <Field label="備註" className="sm:col-span-2">
                  <Textarea name="note" rows={2} />
                </Field>
                {quote.status !== 'accepted' && (
                  <div className="sm:col-span-2">
                    <Checkbox
                      name="markAccepted"
                      label="同時標記這張報價單為「客戶已同意」"
                      hint="收到回簽通常代表客戶同意了，但有時上傳的只是待確認的版本，所以由你決定"
                    />
                  </div>
                )}
              </div>
            </ActionForm>
          </Disclosure>
        </div>
      </Card>

      {!canBill && invoiceVoids.length > 0 && (
        <Card title="發票作廢紀錄">
          <div className="p-5">{voidHistory}</div>
        </Card>
      )}

      {canBill && (
        <Card
          title="收款與發票"
          description="登記收款等於客戶已同意。收款不會自動推進到期日，續約仍請按「標記已續約」。發票可以在收款前或收款後登記"
        >
          <div className="space-y-4 p-5">
            <div>
              <h4 className="mb-3 text-sm font-bold">收款</h4>
              {quote.paidOn ? (
                <p className="text-sm">
                  <Badge tone="safe">已收款</Badge>{' '}
                  <span className="tabular">{formatTw(quote.paidOn)}</span>，實收{' '}
                  <strong className="tabular">
                    {formatMoney(quote.paidAmount ?? '0', quote.currency)}
                  </strong>
                </p>
              ) : (
              <Disclosure label="登記收款">
                <ActionForm action={registerPaymentAction} submitLabel="登記">
                  <input type="hidden" name="id" value={quote.id} />
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="收款日期" required>
                      <Input name="paidOn" type="date" required defaultValue={today()} max={today()} />
                    </Field>
                    <Field label="實收金額" required hint="手續費被扣掉時填實際入帳金額">
                      <Input
                        name="paidAmount"
                        inputMode="decimal"
                        required
                        defaultValue={Number(quote.total).toString()}
                      />
                    </Field>
                    <Field
                      label="匯款證明"
                      hint="選填。PDF 或圖片，單檔上限 10MB"
                      className="sm:col-span-2"
                    >
                      <Input
                        name="proof"
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.heic,.webp,application/pdf,image/*"
                        className="file:mr-3 file:rounded-md file:border-0 file:bg-surface-muted file:px-3 file:py-1.5 file:text-sm"
                      />
                    </Field>
                  </div>
                </ActionForm>
              </Disclosure>
              )}
            </div>
            <div className="border-t border-border pt-4">
              <h4 className="mb-3 text-sm font-bold">發票</h4>
              {quote.invoicedOn ? (
                <div className="flex flex-wrap items-center gap-4">
                  <p className="text-sm">
                    <Badge tone="safe">已開發票</Badge>{' '}
                    <span className="tabular">{formatTw(quote.invoicedOn)}</span>
                    {quote.invoiceNo && (
                      <>
                        ，號碼{' '}
                        <strong className="tabular">{displayInvoiceNo(quote.invoiceNo)}</strong>
                      </>
                    )}
                  </p>
                  <div className="flex w-full flex-wrap items-start gap-3">
                    {quote.invoiceNo && (
                      <Disclosure label="作廢發票">
                        <ActionForm action={voidInvoiceAction} submitLabel="確定作廢" submitVariant="danger">
                          <input type="hidden" name="id" value={quote.id} />
                          <p className="mb-4 text-xs text-muted">
                            發票已經開給客戶、事後在系統外（財政部平台或開立系統）作廢了，才在這裡登記。
                            作廢後這張報價單回到「未開發票」，可以用新號碼重新登記；
                            {displayInvoiceNo(quote.invoiceNo)} 這一期不能再用，也不算空白號碼。
                            作廢日不得晚於 {voidDeadline(periodStartOf(quote.invoicedOn))}（申報期限），超過請改開折讓。
                          </p>
                          <div className="grid gap-4 sm:grid-cols-2">
                            <Field label="作廢原因" required className="sm:col-span-2">
                              <Input name="reason" required maxLength={200} placeholder="例：客戶要求更改抬頭" />
                            </Field>
                            <Field label="作廢日" required>
                              <Input
                                name="voidedOn"
                                type="date"
                                required
                                defaultValue={today()}
                                min={quote.invoicedOn}
                                max={today()}
                              />
                            </Field>
                          </div>
                        </ActionForm>
                      </Disclosure>
                    )}
                    <ConfirmForm
                      action={clearInvoiceAction}
                      label="清除發票紀錄"
                      confirmLabel="確定清除"
                      message="登記打錯（沒有真的開出這張）才用：只清除系統裡的紀錄、不留作廢紀錄，號碼回到空白。發票真的開出去又作廢了，請改用「作廢發票」。"
                    >
                      <input type="hidden" name="id" value={quote.id} />
                    </ConfirmForm>
                  </div>
                </div>
              ) : (
                <>
                  {quote.paidOn && (
                    <p className="mb-3 text-sm">
                      <Badge tone="warning">已收款未開發票</Badge>
                    </p>
                  )}
                  <Disclosure label="登記已開發票">
                    <ActionForm action={recordInvoiceAction} submitLabel="登記">
                      <input type="hidden" name="id" value={quote.id} />
                      <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="開立日" required>
                          <Input
                            name="invoicedOn"
                            type="date"
                            required
                            defaultValue={today()}
                            max={today()}
                          />
                        </Field>
                        <Field
                          label="發票號碼"
                          hint={
                            suggestedInvoiceNo
                              ? '已帶入本期字軌的下一個空白號碼，可修改'
                              : '例如 AB-12345678。到「發票」頁登記字軌後會自動帶入下一個號碼'
                          }
                        >
                          <Input
                            name="invoiceNo"
                            placeholder="AB-12345678"
                            defaultValue={suggestedInvoiceNo ? displayInvoiceNo(suggestedInvoiceNo) : ''}
                          />
                        </Field>
                      </div>
                    </ActionForm>
                  </Disclosure>
                </>
              )}
              {invoiceVoids.length > 0 && <div className="mt-4">{voidHistory}</div>}
            </div>
          </div>
        </Card>
      )}

      {!isClosed && (
        <Card title="操作">
          <div className="space-y-5 p-5">
            {canSend && recipients.length > 0 && (
              <Disclosure label="寄給客戶">
                <ActionForm
                  action={sendQuote}
                  submitLabel="確認寄出"
                  footer={
                    <span className="text-xs text-muted">
                      寄出後狀態會變成「已寄出」
                    </span>
                  }
                >
                  <input type="hidden" name="id" value={quote.id} />
                  <div className="rounded-lg border border-warning/30 bg-warning-bg p-4">
                    <p className="text-sm font-medium text-warning">
                      這封信會立即寄給：
                    </p>
                    <ul className="mt-2 space-y-1">
                      {recipients.map((email) => (
                        <li
                          key={email}
                          className="text-sm font-bold text-warning"
                        >
                          · {email}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-3 text-xs text-warning/80">
                      內容為簡短說明 + 報價單 PDF 附件，合計{' '}
                      {formatMoney(quote.total, quote.currency)}。
                      {!features.email &&
                        '（尚未設定 Resend，目前會寄送失敗）'}
                    </p>
                  </div>
                </ActionForm>
              </Disclosure>
            )}

            {quote.status === 'sent' && (
              <div className="flex flex-wrap gap-6">
                <ActionForm
                  action={markAccepted}
                  submitLabel="客戶已同意"
                  submitVariant="secondary"
                >
                  <input type="hidden" name="id" value={quote.id} />
                </ActionForm>
                <ActionForm
                  action={markRejected}
                  submitLabel="客戶不續約"
                  submitVariant="secondary"
                >
                  <input type="hidden" name="id" value={quote.id} />
                </ActionForm>
              </div>
            )}

            {!uploaded && (quote.status === 'sent' || quote.status === 'accepted') && (
              <div className="border-t border-border pt-5">
                <ActionForm action={markQuoteRenewed} submitLabel="標記已續約">
                  <input type="hidden" name="id" value={quote.id} />
                  <p className="text-sm text-muted">
                    客戶已付款後按這個。這張單涵蓋的{quote.items.length}
                    個項目會各自依自己的計費週期推進到期日，並重置續約狀態。
                  </p>
                </ActionForm>
              </div>
            )}

            {canRenewUploaded && (
              <div className="border-t border-border pt-5">
                {uploadedRenewed ? (
                  <p className="text-sm text-muted">
                    <Badge tone="safe">已標記續約</Badge>{' '}
                    項目到期日已推進。之後要調整請到網站頁逐項修改。
                  </p>
                ) : renewCandidates.length === 0 ? (
                  <p className="text-sm text-muted">
                    這個網站沒有可推進的項目（我方代管、未被其他報價單涵蓋）。
                  </p>
                ) : (
                  <Disclosure label="標記已續約">
                    <ActionForm action={markUploadedQuoteRenewed} submitLabel="標記已續約">
                      <input type="hidden" name="id" value={quote.id} />
                      <p className="text-sm text-muted">
                        上傳的報價單沒有明細，請勾選這張單涵蓋的項目。勾到的會各自依計費週期推進到期日，並重置續約狀態。只能標記一次。
                      </p>
                      <div className="mt-4 space-y-3">
                        {renewCandidates.map((s) => (
                          <Checkbox
                            key={s.id}
                            name="serviceId"
                            value={s.id}
                            label={`${s.identifier}（${SERVICE_TYPE_LABEL[s.type]}）`}
                            hint={`${formatTw(s.expiresAt)} → ${formatTw(advanceByCycle(s.expiresAt, s.billingCycle as BillingCycle))}`}
                          />
                        ))}
                      </div>
                    </ActionForm>
                  </Disclosure>
                )}
              </div>
            )}

            <div className="border-t border-border pt-5">
              <ConfirmForm
                action={cancelQuoteAction}
                label="取消這張報價單"
                confirmLabel="確定取消"
                message="項目會放回待處理，下個週期會重新擬草稿。已寄出的信不會收回。"
              >
                <input type="hidden" name="id" value={quote.id} />
              </ConfirmForm>
            </div>
          </div>
        </Card>
      )}

      {deletable && (
        <Card
          title="刪除"
          description="永久刪除這張報價單，連同明細、PDF、附件與提醒紀錄，無法復原。涵蓋的續約項目會放回待處理，排程會重新擬草稿"
        >
          <div className="p-5">
            <ConfirmForm
              action={deleteQuoteAction}
              label="刪除這張報價單"
              confirmLabel="確定永久刪除"
              message={`報價單 ${quote.quoteNo} 會被永久刪除，無法復原。`}
            >
              <input type="hidden" name="id" value={quote.id} />
            </ConfirmForm>
          </div>
        </Card>
      )}
    </div>
  )
}
