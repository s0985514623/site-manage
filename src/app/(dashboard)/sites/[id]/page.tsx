import Link from 'next/link'
import { notFound } from 'next/navigation'
import { eq } from 'drizzle-orm'

import { ActionForm, ConfirmForm, Disclosure } from '@/components/action-form'
import {
  Badge,
  Card,
  Checkbox,
  DaysBadge,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
  Th,
} from '@/components/ui'
import { UpdateThread } from '@/components/update-thread'
import { UploadQuoteForm } from '@/components/upload-quote-form'
import { db } from '@/db'
import { plans, providers, quotes, services, sites, type Plan } from '@/db/schema'
import { CYCLE_LABEL, advanceByCycle, daysUntil, formatTw, type BillingCycle } from '@/lib/dates'
import {
  RENEWAL_STATE_LABEL,
  SERVICE_TYPE_ICON,
  SERVICE_TYPE_LABEL,
  SITE_STATUS_LABEL,
} from '@/lib/labels'
import { formatMoney } from '@/lib/money'
import {
  acceptDetectedDate,
  deleteService,
  markRenewed,
  saveService,
} from '@/server/actions/services'
import { deleteSite, updateSite } from '@/server/actions/sites'
import {
  deleteCredential,
  saveCredential,
} from '@/server/actions/credentials'
import { CredentialReveal } from '@/components/credential-reveal'
import { MailCheckCard } from '@/components/mail-check-card'
import { RenewalQuoteButton } from '@/components/renewal-quote-button'
import { getSiteDetail } from '@/server/queries'
import { displayQuoteStatus, QUOTE_DISPLAY_LABEL } from '@/lib/quote-display'
import { asc, desc } from 'drizzle-orm'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: PageProps<'/sites/[id]'>) {
  const { id } = await params
  const site = await db.query.sites.findFirst({ where: eq(sites.id, id) })
  return { title: site?.name ?? '網站' }
}

function ServiceForm({
  siteId,
  service,
  planOptions,
  providerNames,
}: {
  siteId: string
  service?: typeof services.$inferSelect
  planOptions: Plan[]
  providerNames: string[]
}) {
  // 舊資料的供應商不在清單裡時（例如 Gandi），照樣列出來，存檔才不會被清掉
  const currentProvider = service?.provider ?? ''
  const legacyProvider =
    currentProvider && !providerNames.includes(currentProvider) ? currentProvider : null

  return (
    <ActionForm
      action={saveService}
      submitLabel={service ? '儲存' : '新增服務項目'}
      resetOnSuccess={!service}
    >
      <input type="hidden" name="siteId" value={siteId} />
      {service && <input type="hidden" name="id" value={service.id} />}

      {/*
        存檔後以新的 updatedAt 重新掛載欄位。React 19 在 form action 完成後
        會自動 reset 表單，而 <select> 的 defaultValue 只在掛載時套用，
        不重掛就會跳回最初的選項（例如「不使用範本」）。
        key 只放在欄位區塊，不放在 ActionForm 上 —— 否則連 useActionState
        一起重建，「已儲存」提示會消失。
      */}
      <div
        key={service?.updatedAt.toISOString()}
        className="grid gap-4 sm:grid-cols-2"
      >
        <Field label="類型" required>
          <Select name="type" defaultValue={service?.type ?? 'domain'}>
            {Object.entries(SERVICE_TYPE_LABEL).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="項目名稱" required hint="網域名稱 / 主機方案 / 外掛名">
          <Input
            name="identifier"
            required
            defaultValue={service?.identifier}
            placeholder="example.com"
          />
        </Field>

        <Field label="供應商" hint="選單在「設定 → 供應商」新增">
          <Select name="provider" defaultValue={currentProvider}>
            <option value="">未指定</option>
            {providerNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
            {legacyProvider && (
              <option value={legacyProvider}>{legacyProvider}（不在清單）</option>
            )}
          </Select>
        </Field>
        <Field label="註冊商帳號" hint="這個項目掛在誰的帳號下">
          <Input
            name="providerAccount"
            defaultValue={service?.providerAccount ?? ''}
          />
        </Field>

        <Field label="開始日">
          <Input
            name="startedAt"
            type="date"
            defaultValue={service?.startedAt ?? ''}
          />
        </Field>
        <Field label="到期日" required>
          <Input
            name="expiresAt"
            type="date"
            required
            defaultValue={service?.expiresAt}
          />
        </Field>

        <Field label="計費週期" required>
          <Select
            name="billingCycle"
            defaultValue={service?.billingCycle ?? 'yearly'}
          >
            {Object.entries(CYCLE_LABEL).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="幣別">
          <Select name="currency" defaultValue={service?.currency ?? 'TWD'}>
            <option value="TWD">TWD 新台幣</option>
            <option value="USD">USD 美金</option>
            <option value="EUR">EUR 歐元</option>
          </Select>
        </Field>

        {(!service || service.type === 'domain' || service.type === 'ssl' || service.type === 'email') && (
          <Field
            label="偵測目標"
            className="sm:col-span-2"
            hint={
              service?.type === 'email'
                ? '要檢查信箱設定的網域。留空時用「項目名稱」（若是網域），再不行就用網站網址'
                : '要查 WHOIS／SSL（企業信箱則是信箱網域）的網域或網址。留空時，若上面的「項目名稱」本身就是網域就直接用它'
            }
          >
            <Input
              name="detectHost"
              defaultValue={service?.detectHost ?? ''}
              placeholder="example.com.tw"
            />
          </Field>
        )}

        {(!service || service.type === 'email') && (
          <>
            <Field label="檢查信箱" hint="只有企業信箱使用。留空 = service@網域">
              <Input
                name="mailbox"
                type="email"
                defaultValue={service?.mailbox ?? ''}
                placeholder="service@example.com.tw"
              />
            </Field>
            <Field label="DKIM selector" hint="只有企業信箱使用。留空時試常見的（google、selector1…）">
              <Input
                name="dkimSelector"
                defaultValue={service?.dkimSelector ?? ''}
                placeholder="google"
              />
            </Field>
          </>
        )}

        <Field
          label="方案範本"
          className="sm:col-span-2"
          hint="選了之後，報價單的「概要／功能說明」會自動帶入該方案的規格"
        >
          <Select name="planId" defaultValue={service?.planId ?? ''}>
            <option value="">不使用範本</option>
            {planOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.priceAmount ? `（${formatMoney(p.priceAmount)}）` : ''}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          label="自訂規格說明"
          className="sm:col-span-2"
          hint="填了會蓋過方案範本的內容。留空則使用方案範本，兩者皆無則只印服務期間"
        >
          <Textarea name="specNote" rows={5} defaultValue={service?.specNote ?? ''} />
        </Field>

        <Field label="成本價" hint="你付給供應商的金額">
          <Input
            name="costAmount"
            type="number"
            min="0"
            step="0.01"
            defaultValue={service?.costAmount ?? ''}
          />
        </Field>
        <Field
          label="售價"
          hint="跟客戶收的金額，會直接帶入報價單。留空且有選方案範本時，自動帶入方案的售價"
        >
          <Input
            name="priceAmount"
            type="number"
            min="0"
            step="0.01"
            defaultValue={service?.priceAmount ?? ''}
          />
        </Field>

        {service?.type === 'domain' || !service ? (
          <Field
            label="EPP / Auth Code"
            className="sm:col-span-2"
            hint={
              service?.authCodeEncrypted
                ? '已儲存（加密）。留空表示不變更，填入新值則覆蓋'
                : '網域轉移必備。會加密後儲存'
            }
          >
            <Input
              name="authCode"
              type="password"
              autoComplete="off"
              placeholder={service?.authCodeEncrypted ? '••••••••' : ''}
            />
          </Field>
        ) : null}

        <div className="space-y-3 sm:col-span-2">
          <Checkbox
            name="isOurs"
            label="由我方代管代購"
            defaultChecked={service ? service.isOurs : true}
            hint="取消勾選代表客戶自己購買。系統一樣會提醒到期，但絕不會開進報價單，避免重複收費"
          />
          <Checkbox
            name="autoRenew"
            label="供應商已設定自動續約"
            defaultChecked={service?.autoRenew}
            hint="僅作為備註。自動續約也可能因信用卡過期而失敗，所以到期提醒照常發送"
          />
        </div>

        <Field label="備註" className="sm:col-span-2">
          <Textarea name="note" defaultValue={service?.note ?? ''} />
        </Field>
      </div>
    </ActionForm>
  )
}


function CredentialForm({
  serviceId,
  siteId,
  credential,
}: {
  serviceId: string
  siteId: string
  credential?: {
    id: string
    label: string
    url: string | null
    username: string | null
    note: string | null
  }
}) {
  return (
    <ActionForm
      action={saveCredential}
      submitLabel={credential ? '儲存' : '新增憑證'}
      resetOnSuccess={!credential}
    >
      <input type="hidden" name="serviceId" value={serviceId} />
      <input type="hidden" name="siteId" value={siteId} />
      {credential && <input type="hidden" name="id" value={credential.id} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="用途" required hint="例：WP 後台、FTP、cPanel">
          <Input name="label" required defaultValue={credential?.label} />
        </Field>
        <Field label="登入網址">
          <Input
            name="url"
            type="url"
            defaultValue={credential?.url ?? ''}
            placeholder="https://example.com/wp-admin"
          />
        </Field>
        <Field label="帳號">
          <Input
            name="username"
            autoComplete="off"
            defaultValue={credential?.username ?? ''}
          />
        </Field>
        <Field
          label="密碼"
          required={!credential}
          hint={credential ? '留空表示不變更' : '會加密後儲存'}
        >
          <Input
            name="secret"
            type="password"
            autoComplete="new-password"
            required={!credential}
            placeholder={credential ? '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022' : ''}
          />
        </Field>
        <Field label="備註" className="sm:col-span-2">
          <Textarea name="note" rows={2} defaultValue={credential?.note ?? ''} />
        </Field>
      </div>
    </ActionForm>
  )
}

export default async function SiteDetailPage({
  params,
}: PageProps<'/sites/[id]'>) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const [site, planOptions, siteQuotes, providerRows] = await Promise.all([
    getSiteDetail(id),
    db.query.plans.findMany({
      where: eq(plans.active, true),
      orderBy: [asc(plans.sortOrder), asc(plans.name)],
    }),
    db.query.quotes.findMany({
      where: eq(quotes.siteId, id),
      orderBy: [desc(quotes.issueDate), desc(quotes.createdAt)],
      limit: 20,
    }),
    db.query.providers.findMany({
      orderBy: [asc(providers.sortOrder), asc(providers.name)],
    }),
  ])
  if (!site) notFound()
  const providerNames = providerRows.map((p) => p.name)

  const billable = site.services.filter(
    (s) => s.isOurs && s.status === 'active',
  )
  const missingPrice = billable.filter((s) => !s.priceAmount)
  // 還沒被任何報價單涵蓋、可以開進續約報價的項目（依到期日排序，第一筆為錨點）
  const quotable = billable
    .filter((s) => s.renewalState === 'upcoming' && !s.currentQuoteId)
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
  const renewalAnchor = quotable[0]

  return (
    <div className="space-y-6">
      <PageHeader
        title={site.name}
        back={{ href: `/clients/${site.clientId}`, label: site.client.name }}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={site.status === 'live' ? 'safe' : 'neutral'}>
              {SITE_STATUS_LABEL[site.status]}
            </Badge>
            {site.primaryUrl && (
              <a
                href={site.primaryUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-accent hover:underline"
              >
                {site.primaryUrl}
              </a>
            )}
            {site.stagingUrl && (
              <a
                href={site.stagingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-accent hover:underline"
              >
                測試站
              </a>
            )}
            {site.cmsType && <span>{site.cmsType}</span>}
            {site.sftpHost && (
              <span className="font-mono text-xs">
                SFTP {site.sftpUser ? `${site.sftpUser}@` : ''}
                {site.sftpHost}
                {site.sftpPort ? `:${site.sftpPort}` : ''}
              </span>
            )}
          </span>
        }
      />

      {missingPrice.length > 0 && (
        <div className="rounded-xl border border-warning/30 bg-warning-bg px-5 py-4 text-sm text-warning">
          有 {missingPrice.length} 個代管項目沒有填售價
          （{missingPrice.map((s) => s.identifier).join('、')}）。
          未填售價的項目會被排除在自動報價單之外，避免寄出金額為零的報價。
        </div>
      )}

      <Card
        title="服務項目"
        description={
          renewalAnchor
            ? `最早可續約：${renewalAnchor.identifier}（${formatTw(renewalAnchor.expiresAt)} 到期）。開立時可勾選項目、調整年數與價格`
            : '每一個會到期的東西都是獨立一筆：網域、主機、SSL、維護合約各自有到期日與價格'
        }
        action={renewalAnchor ? <RenewalQuoteButton siteId={site.id} /> : undefined}
      >
        {site.services.length === 0 ? (
          <EmptyState
            title="還沒有服務項目"
            description="把這個網站的網域、主機、維護合約分別登記進來，系統才能追蹤到期日並產生合併報價單。"
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>項目</Th>
                <Th>供應商</Th>
                <Th>到期日</Th>
                <Th>倒數</Th>
                <Th align="right">售價</Th>
                <Th>續約狀態</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {site.services.map((service) => {
                const days = daysUntil(service.expiresAt)
                const conflict =
                  service.detectedExpiresAt &&
                  service.detectedExpiresAt !== service.expiresAt
                return (
                  <tr key={service.id} className="align-top hover:bg-surface-muted">
                    <Td>
                      <span className="font-medium">
                        <span aria-hidden className="mr-1.5">
                          {SERVICE_TYPE_ICON[service.type]}
                        </span>
                        {service.identifier}
                      </span>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        <Badge>{SERVICE_TYPE_LABEL[service.type]}</Badge>
                        {!service.isOurs && <Badge tone="warning">客戶自管</Badge>}
                        {service.autoRenew && <Badge>自動續約</Badge>}
                      </div>
                    </Td>
                    <Td className="text-muted">{service.provider ?? '—'}</Td>
                    <Td className="tabular">
                      {formatTw(service.expiresAt)}
                      <div className="mt-0.5 text-xs text-muted">
                        {CYCLE_LABEL[service.billingCycle as BillingCycle]}
                      </div>
                      {conflict && (
                        <div className="mt-1.5">
                          <Badge tone="warning">
                            偵測到 {formatTw(service.detectedExpiresAt!)}
                          </Badge>
                        </div>
                      )}
                    </Td>
                    <Td>
                      <DaysBadge days={days} />
                    </Td>
                    <Td align="right" className="tabular">
                      {service.isOurs
                        ? service.priceAmount
                          ? formatMoney(service.priceAmount, service.currency)
                          : '未設定'
                        : '—'}
                    </Td>
                    <Td>
                      <Badge
                        tone={
                          service.renewalState === 'pending_approval'
                            ? 'warning'
                            : service.renewalState === 'renewed'
                              ? 'safe'
                              : 'neutral'
                        }
                      >
                        {RENEWAL_STATE_LABEL[service.renewalState]}
                      </Badge>
                    </Td>
                    <Td align="right">
                      <details>
                        <summary className="cursor-pointer list-none text-sm text-accent hover:underline">
                          編輯
                        </summary>
                        <div className="mt-4 w-[32rem] max-w-full rounded-lg border border-border bg-surface-muted p-4 text-left">
                          <ServiceForm
                            siteId={site.id}
                            service={service}
                            planOptions={planOptions}
                            providerNames={providerNames}
                          />

                          <div className="mt-5 space-y-4 border-t border-border pt-5">
                            {conflict && (
                              <ActionForm
                                action={acceptDetectedDate}
                                submitLabel={`採用偵測到的 ${formatTw(service.detectedExpiresAt!)}`}
                                submitVariant="secondary"
                              >
                                <input type="hidden" name="id" value={service.id} />
                                <input type="hidden" name="siteId" value={site.id} />
                                <p className="text-sm text-muted">
                                  {service.detectSource === 'whois'
                                    ? 'WHOIS'
                                    : 'SSL 憑證'}
                                  查到的到期日與目前登記的不一致。確認無誤後再套用。
                                </p>
                              </ActionForm>
                            )}

                            <ActionForm
                              action={markRenewed}
                              submitLabel="標記為已續約"
                              submitVariant="secondary"
                            >
                              <input type="hidden" name="id" value={service.id} />
                              <input type="hidden" name="siteId" value={site.id} />
                              <p className="text-sm text-muted">
                                到期日會依計費週期推進到{' '}
                                <span className="tabular font-medium text-foreground">
                                  {formatTw(
                                    advanceByCycle(
                                      service.expiresAt,
                                      service.billingCycle as BillingCycle,
                                    ),
                                  )}
                                </span>
                                ，續約狀態重置。
                              </p>
                            </ActionForm>

                            <div className="space-y-4 border-t border-border pt-5">
                              <div>
                                <h4 className="text-sm font-bold">登入憑證</h4>
                                <p className="mt-0.5 text-xs text-muted">
                                  密碼以 AES-256-GCM 加密儲存，明文不進資料庫。
                                  每次顯示都會寫入稽核紀錄
                                </p>
                              </div>

                              {service.credentials.length > 0 && (
                                <ul className="space-y-3">
                                  {service.credentials.map((cred) => (
                                    <li
                                      key={cred.id}
                                      className="rounded-lg border border-border bg-surface p-3"
                                    >
                                      <div className="flex flex-wrap items-baseline gap-2">
                                        <span className="text-sm font-medium">
                                          {cred.label}
                                        </span>
                                        {cred.username && (
                                          <span className="text-xs text-muted">
                                            {cred.username}
                                          </span>
                                        )}
                                      </div>
                                      {cred.url && (
                                        <a
                                          href={cred.url}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="mt-0.5 block truncate text-xs text-accent hover:underline"
                                        >
                                          {cred.url}
                                        </a>
                                      )}
                                      <div className="mt-2">
                                        <CredentialReveal id={cred.id} />
                                      </div>
                                      {cred.note && (
                                        <p className="mt-2 text-xs text-muted">
                                          {cred.note}
                                        </p>
                                      )}
                                      <div className="mt-3 border-t border-border pt-3">
                                        <details>
                                          <summary className="cursor-pointer list-none text-xs text-accent hover:underline">
                                            編輯 / 刪除
                                          </summary>
                                          <div className="mt-3 space-y-4">
                                            <CredentialForm
                                              serviceId={service.id}
                                              siteId={site.id}
                                              credential={cred}
                                            />
                                            <ConfirmForm
                                              action={deleteCredential}
                                              label="刪除這筆憑證"
                                              confirmLabel="確定刪除"
                                              message="刪除後無法復原。"
                                            >
                                              <input
                                                type="hidden"
                                                name="id"
                                                value={cred.id}
                                              />
                                              <input
                                                type="hidden"
                                                name="siteId"
                                                value={site.id}
                                              />
                                            </ConfirmForm>
                                          </div>
                                        </details>
                                      </div>
                                    </li>
                                  ))}
                                </ul>
                              )}

                              <Disclosure label="新增憑證">
                                <CredentialForm
                                  serviceId={service.id}
                                  siteId={site.id}
                                />
                              </Disclosure>
                            </div>

                            <ConfirmForm
                              action={deleteService}
                              label="刪除這個項目"
                              confirmLabel="確定刪除"
                              message="刪除後無法復原，包含底下的登入憑證。"
                            >
                              <input type="hidden" name="id" value={service.id} />
                              <input type="hidden" name="siteId" value={site.id} />
                            </ConfirmForm>
                          </div>
                        </div>
                      </details>
                    </Td>
                  </tr>
                )
              })}
            </tbody>
          </Table>
        )}

        <div className="border-t border-border p-5">
          <Disclosure label="新增服務項目">
            <ServiceForm
              siteId={site.id}
              planOptions={planOptions}
              providerNames={providerNames}
            />
          </Disclosure>
        </div>
      </Card>

      <MailCheckCard siteId={site.id} primaryUrl={site.primaryUrl} services={site.services} />

      <UpdateThread
        target={{ siteId: site.id }}
        description="記錄維運狀況、客戶來信、修改內容與截圖，依時間往下加"
      />

      <Card
        title="報價單"
        description="這個網站的續約與專案報價單（最近 20 張）。也可以上傳自己做好的報價單 PDF"
      >
        {siteQuotes.length > 0 && (
          <Table>
            <thead>
              <tr>
                <Th>單號</Th>
                <Th>標題</Th>
                <Th>開立</Th>
                <Th align="right">合計</Th>
                <Th>狀態</Th>
              </tr>
            </thead>
            <tbody>
              {siteQuotes.map((q) => (
                <tr key={q.id} className="hover:bg-surface-muted">
                  <Td>
                    <Link href={`/quotes/${q.id}`} className="tabular font-medium hover:text-accent hover:underline">
                      {q.quoteNo}
                    </Link>
                  </Td>
                  <Td className="text-muted">
                    {q.projectName ?? '—'}
                    {q.source === 'uploaded' && <span className="ml-2 text-xs">（上傳）</span>}
                  </Td>
                  <Td className="tabular text-muted">{formatTw(q.issueDate)}</Td>
                  <Td align="right" className="tabular">
                    {formatMoney(q.total, q.currency)}
                  </Td>
                  <Td>
                    <Badge>{QUOTE_DISPLAY_LABEL[displayQuoteStatus(q)]}</Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <div className={`p-5 ${siteQuotes.length > 0 ? 'border-t border-border' : ''}`}>
          <UploadQuoteForm target={{ siteId: site.id }} defaultTitle={site.name} />
        </div>
      </Card>

      {site.dnsNote && (
        <Card title="DNS 筆記">
          <pre className="whitespace-pre-wrap px-5 py-4 text-sm text-muted">
            {site.dnsNote}
          </pre>
        </Card>
      )}

      <Card title="網站資料">
        <div className="p-5">
          <ActionForm action={updateSite} submitLabel="儲存">
            <input type="hidden" name="id" value={site.id} />
            <input type="hidden" name="clientId" value={site.clientId} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="網站名稱" required>
                <Input name="name" required defaultValue={site.name} />
              </Field>
              <Field label="網址">
                <Input
                  name="primaryUrl"
                  type="url"
                  defaultValue={site.primaryUrl ?? ''}
                />
              </Field>
              <Field label="測試站網址" hint="沒有測試站就留空">
                <Input
                  name="stagingUrl"
                  type="url"
                  defaultValue={site.stagingUrl ?? ''}
                />
              </Field>
              <Field
                label="主機 IP（SFTP）"
                hint="只能用 SFTP 維護的主機（例如路可）才需要填"
              >
                <Input
                  name="sftpHost"
                  placeholder="203.0.113.10"
                  defaultValue={site.sftpHost ?? ''}
                />
              </Field>
              <Field label="SFTP 埠號" hint="選填，留空就用預設的 22">
                <Input
                  name="sftpPort"
                  inputMode="numeric"
                  placeholder="22"
                  defaultValue={site.sftpPort?.toString() ?? ''}
                />
              </Field>
              <Field label="SFTP 帳號" hint="密碼不存這裡">
                <Input
                  name="sftpUser"
                  autoComplete="off"
                  defaultValue={site.sftpUser ?? ''}
                />
              </Field>
              <Field label="CMS / 平台">
                <Input name="cmsType" defaultValue={site.cmsType ?? ''} />
              </Field>
              <Field label="狀態">
                <Select name="status" defaultValue={site.status}>
                  {Object.entries(SITE_STATUS_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="DNS 筆記" className="sm:col-span-2">
                <Textarea name="dnsNote" defaultValue={site.dnsNote ?? ''} />
              </Field>
              <Field label="備註" className="sm:col-span-2">
                <Textarea name="note" defaultValue={site.note ?? ''} />
              </Field>
              <div className="sm:col-span-2">
                <Checkbox
                  name="monitorEnabled"
                  label="啟用存活監控"
                  defaultChecked={site.monitorEnabled}
                  hint="每小時檢查一次，連續兩次失敗才告警，避免瞬斷誤報"
                />
              </div>
            </div>
          </ActionForm>

          <div className="mt-6 border-t border-border pt-6">
            <ConfirmForm
              action={deleteSite}
              label="刪除這個網站"
              confirmLabel="確定刪除"
              message="會一併刪除底下所有服務項目與登入憑證，無法復原。"
            >
              <input type="hidden" name="id" value={site.id} />
              <input type="hidden" name="clientId" value={site.clientId} />
            </ConfirmForm>
          </div>
        </div>
      </Card>

      <p className="text-center text-xs text-muted">
        <Link href="/services" className="hover:text-foreground hover:underline">
          查看所有網站的到期總表 →
        </Link>
      </p>
    </div>
  )
}
