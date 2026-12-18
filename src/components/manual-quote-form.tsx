'use client'

import { useState } from 'react'

import { ActionForm } from './action-form'
import { Button, Field, Input, Select, Textarea } from './ui'
import { advanceByCycle, formatPeriod, renewalPeriodStart, type BillingCycle, type DateStr } from '@/lib/dates'
import { computeTotals, formatMoney, lineAmountCents, TAX_MODE_LABEL, type TaxMode } from '@/lib/money'
import {
  DEFAULT_INSTALLMENTS,
  INSTALLMENT_LABEL_MAX,
  MAX_INSTALLMENTS,
  MIN_INSTALLMENTS,
  installmentAmounts,
  type PaymentInstallment,
} from '@/lib/payment-schedule'
import { createManualQuoteAction } from '@/server/actions/manual-quote'
import { updateQuoteAction } from '@/server/actions/quote-edit'

type Option = { id: string; name: string }
type SiteOption = Option & { clientId: string }
type ProjectOption = Option & { clientId: string; siteId: string | null }
type PlanOption = Option & { specNote: string | null; priceAmount: string | null }

/** 續約明細對應的服務（有這個 = 鎖定列：數量是期數、單位不可改） */
type RowService = { label: string; expiresAt: DateStr; billingCycle: BillingCycle }

type Row = {
  key: number
  /** 既有明細的 id；新列為空 */
  itemId: string
  description: string
  specNote: string
  quantity: string
  unit: string
  unitPrice: string
  planId: string
  service: RowService | null
}

/** 續約明細的期數上限（與 src/server/quotes/renewal.ts 的 MAX_RENEWAL_PERIODS 相同） */
const MAX_RENEWAL_PERIODS = 10

let nextKey = 1

/** 分期的一列（百分比以字串保存，方便輸入中途的空白） */
type InstallmentRow = { key: number; label: string; percent: string }
const toInstallmentRows = (list: readonly PaymentInstallment[]): InstallmentRow[] =>
  list.map((i) => ({ key: nextKey++, label: i.label, percent: String(i.percent) }))
const blankRow = (): Row => ({
  key: nextKey++,
  itemId: '',
  description: '',
  specNote: '',
  quantity: '1',
  unit: '式',
  unitPrice: '',
  planId: '',
  service: null,
})

/** 編輯模式的初始值（/quotes/[id]/edit） */
export type QuoteFormEdit = {
  quoteId: string
  /** 樂觀鎖：開啟編輯時的 quoteVersion() */
  expectedUpdatedAt: string
  mode: 'general' | 'renewal'
  pendingApproval: boolean
  /** 續約單鎖定欄位的唯讀顯示 */
  lockedLabels: { client: string; site: string | null; project: string | null; currency: string }
  values: {
    title: string
    quoteNo: string
    issueDate: string
    validUntil: string
    currency: string
    deliveryMethod: string
    paymentNote: string
    /** null = 一次付清 */
    paymentSchedule: PaymentInstallment[] | null
    note: string
  }
  items: {
    itemId: string
    description: string
    specNote: string
    quantity: string
    unit: string
    unitPrice: string
    service: RowService | null
  }[]
}

/** '1.00' → '1'、'1200.50' → '1200.5'：表單上顯示比較乾淨 */
function trimNumber(v: string): string {
  const n = Number(v)
  return Number.isFinite(n) ? String(n) : v
}

/**
 * 報價單表單：手動建立（/quotes/new）與編輯草稿（/quotes/[id]/edit）共用。
 *
 * - 網站、專案選單只列出所選客戶的；選了專案時網站跟著專案（專案沒綁網站才可另選）。
 * - 明細可增減列、上移下移；選方案範本時，說明／單價／規格說明空白的欄位帶入範本內容。
 * - 即時試算合計；合計 0 元時提醒（允許建立，例如贈送項目）。
 *
 * 編輯模式（傳 edit）：
 * - 每列帶 hidden itemId，表單另帶 hidden id、expectedUpdatedAt；明細一律整份送出。
 * - 續約單：客戶／網站／專案／幣別只顯示、不送出（服務層視為維持原值）；
 *   續約列的數量是期數（1～10）、單位唯讀；移除續約列時提示會放回待處理；至少留一列續約列。
 * - 一般單換客戶時提示收件人會跟著變。
 * - 等你確認的單提示存檔後退回草稿、LINE 確認按鈕失效。
 */
export function ManualQuoteForm({
  clients,
  sites,
  projects,
  plans,
  defaults,
  edit,
}: {
  clients: Option[]
  sites: SiteOption[]
  projects: ProjectOption[]
  plans: PlanOption[]
  defaults: {
    clientId: string
    siteId: string
    projectId: string
    issueDate: string
    validDays: number
    taxMode: TaxMode
    taxRate: string
    terms: string
  }
  edit?: QuoteFormEdit
}) {
  const [clientId, setClientId] = useState(defaults.clientId)
  const [projectId, setProjectId] = useState(defaults.projectId)
  const [siteId, setSiteId] = useState(defaults.siteId)
  const [taxMode, setTaxMode] = useState<TaxMode>(defaults.taxMode)
  const [rows, setRows] = useState<Row[]>(() =>
    edit && edit.items.length > 0
      ? edit.items.map((item) => ({
          key: nextKey++,
          itemId: item.itemId,
          description: item.description,
          specNote: item.specNote,
          quantity: trimNumber(item.quantity),
          unit: item.unit,
          unitPrice: trimNumber(item.unitPrice),
          planId: '',
          service: item.service,
        }))
      : [blankRow()],
  )

  const initialSchedule = edit?.values.paymentSchedule ?? null
  const [installmentMode, setInstallmentMode] = useState(Boolean(initialSchedule))
  const [installments, setInstallments] = useState<InstallmentRow[]>(() =>
    toInstallmentRows(initialSchedule ?? DEFAULT_INSTALLMENTS),
  )

  const renewal = edit?.mode === 'renewal'
  const clientSites = sites.filter((s) => s.clientId === clientId)
  const clientProjects = projects.filter((p) => p.clientId === clientId)
  const project = clientProjects.find((p) => p.id === projectId)
  const siteLocked = Boolean(project?.siteId)
  const effectiveSiteId = project?.siteId ?? siteId
  const clientChanged = Boolean(edit) && !renewal && clientId !== defaults.clientId

  const serviceRowCount = rows.filter((r) => r.service).length
  const removedServices = (edit?.items ?? []).filter(
    (item) => item.service && !rows.some((r) => r.itemId === item.itemId),
  )

  function changeClient(id: string) {
    setClientId(id)
    setProjectId('')
    setSiteId('')
  }

  function update(key: number, patch: Partial<Row>) {
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  }

  function move(index: number, delta: -1 | 1) {
    setRows((all) => {
      const target = index + delta
      if (target < 0 || target >= all.length) return all
      const next = [...all]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  function changePlan(row: Row, planId: string) {
    const plan = plans.find((p) => p.id === planId)
    update(row.key, {
      planId,
      // 只補空白欄位，已經填的以填的為準
      ...(plan && !row.description.trim() ? { description: plan.name } : {}),
      ...(plan && !row.unitPrice.trim() && plan.priceAmount ? { unitPrice: String(Number(plan.priceAmount)) } : {}),
      ...(plan && !row.specNote.trim() && plan.specNote ? { specNote: plan.specNote } : {}),
    })
  }

  const filledRows = rows.filter((r) => r.itemId || r.description.trim() || r.unitPrice.trim() || r.planId)
  const totals = computeTotals(
    filledRows.map((r) => lineAmountCents(r.unitPrice || '0', r.quantity)),
    taxMode,
    defaults.taxRate,
  )
  const zeroTotal = filledRows.length > 0 && Number(totals.total) === 0

  const percentSum = installments.reduce((sum, r) => sum + (Number(r.percent) || 0), 0)
  const percentsValid = installments.every((r) => /^\d+$/.test(r.percent.trim()) && Number(r.percent) >= 1)
  const installmentPreview =
    percentsValid && percentSum === 100
      ? installmentAmounts(
          totals.total,
          installments.map((r) => ({ label: r.label, percent: Number(r.percent) })),
        )
      : null

  function updateInstallment(key: number, patch: Partial<InstallmentRow>) {
    setInstallments((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  }

  return (
    <ActionForm
      action={edit ? updateQuoteAction : createManualQuoteAction}
      submitLabel={edit ? '儲存修改' : '建立報價單草稿'}
    >
      {edit && (
        <>
          <input type="hidden" name="id" value={edit.quoteId} />
          <input type="hidden" name="expectedUpdatedAt" value={edit.expectedUpdatedAt} />
        </>
      )}
      <div className="space-y-6">
        {edit?.pendingApproval && (
          <p className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-sm text-warning">
            這張報價單已推播到 LINE 等你確認。存檔後會退回草稿，LINE 上的確認按鈕會失效；改完請在報價單頁按「寄給客戶」。
          </p>
        )}

        {renewal && edit ? (
          <section className="grid gap-4 sm:grid-cols-4">
            <ReadOnly label="客戶" value={edit.lockedLabels.client} />
            <ReadOnly label="網站" value={edit.lockedLabels.site ?? '—'} />
            <ReadOnly label="專案" value={edit.lockedLabels.project ?? '—'} />
            <ReadOnly label="幣別" value={edit.lockedLabels.currency} />
            <p className="text-xs text-muted sm:col-span-4">
              續約報價單的客戶、網站、專案與幣別跟著續約項目，不能修改；要換請刪除後重新開立。
            </p>
          </section>
        ) : (
          <section className="grid gap-4 sm:grid-cols-3">
            <Field label="客戶" required>
              <Select name="clientId" required value={clientId} onChange={(e) => changeClient(e.target.value)}>
                <option value="">請選擇</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="專案" hint="選填。選了專案時網站跟著專案">
              <Select
                name="projectId"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                disabled={!clientId}
              >
                <option value="">—</option>
                {clientProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="網站" hint={siteLocked ? '已跟著專案綁定的網站' : '選填。不選 = 只掛客戶'}>
              <Select
                name="siteId"
                value={effectiveSiteId}
                onChange={(e) => setSiteId(e.target.value)}
                disabled={!clientId || siteLocked}
              >
                <option value="">—</option>
                {clientSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
              {/* disabled 的欄位不會送出。建立時由後端帶入專案的網站；編輯時「沒送出」= 維持原值，所以明確送出 */}
              {edit && siteLocked && <input type="hidden" name="siteId" value={effectiveSiteId} />}
            </Field>
            {clientChanged && (
              <p className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-sm text-warning sm:col-span-3">
                換了客戶：寄出時收件人會改成新客戶的報價單收件人（客戶頁勾選「接收報價單」的聯絡人）。網站、專案也要改選新客戶的。
              </p>
            )}
          </section>
        )}

        <section className="grid gap-4 sm:grid-cols-3">
          <Field
            label="報價單標題"
            required={!renewal && !projectId && !effectiveSiteId}
            hint="只掛客戶時必填；留空 = 專案名稱／網站名稱"
            className="sm:col-span-2"
          >
            <Input name="title" placeholder="例如：網站健檢與顧問諮詢" defaultValue={edit?.values.title} />
          </Field>
          <Field label="交付方式" hint="選填，例如「線上交付」">
            <Input name="deliveryMethod" defaultValue={edit?.values.deliveryMethod} />
          </Field>
          <Field label="單號" hint={edit ? '改開立日不會自動重編單號' : '留空 = 依開立日自動編號（YYMMDD）'}>
            <Input name="quoteNo" placeholder="自動" defaultValue={edit?.values.quoteNo} required={Boolean(edit)} />
          </Field>
          <Field label="開立日期" required>
            <Input name="issueDate" type="date" required defaultValue={edit?.values.issueDate ?? defaults.issueDate} />
          </Field>
          <Field label="有效期限" hint={edit ? '不可早於開立日' : `留空 = 開立日後 ${defaults.validDays} 天`}>
            <Input name="validUntil" type="date" defaultValue={edit?.values.validUntil} required={Boolean(edit)} />
          </Field>
          <Field label="稅別">
            <Select name="taxMode" value={taxMode} onChange={(e) => setTaxMode(e.target.value as TaxMode)}>
              {(Object.keys(TAX_MODE_LABEL) as TaxMode[]).map((m) => (
                <option key={m} value={m}>
                  {TAX_MODE_LABEL[m]}
                </option>
              ))}
            </Select>
          </Field>
          {!renewal && (
            <Field label="幣別" hint={edit ? '三碼，例如 TWD' : '留空 = 專案幣別，沒有專案則 TWD'}>
              <Input name="currency" placeholder="TWD" maxLength={3} defaultValue={edit?.values.currency} />
            </Field>
          )}
          <Field label="匯款期限" hint="選填，印在報價單的交付方式欄" className="sm:col-span-3">
            <Input name="paymentNote" defaultValue={edit?.values.paymentNote} />
          </Field>
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-medium">付款方式</h3>
          <div className="flex gap-4 text-sm">
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="paymentMode"
                value="single"
                checked={!installmentMode}
                onChange={() => setInstallmentMode(false)}
              />
              一次付清
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="paymentMode"
                value="installments"
                checked={installmentMode}
                onChange={() => setInstallmentMode(true)}
              />
              分期
            </label>
          </div>
          {installmentMode && (
            <div className="space-y-2">
              {installments.map((row, index) => (
                <div key={row.key} className="grid gap-2 sm:grid-cols-[12rem_6rem_1fr_auto] sm:items-center">
                  <Input
                    name="installmentLabel"
                    aria-label={`第 ${index + 1} 期名稱`}
                    placeholder="名稱，例如：頭款"
                    maxLength={INSTALLMENT_LABEL_MAX}
                    value={row.label}
                    onChange={(e) => updateInstallment(row.key, { label: e.target.value })}
                  />
                  <div className="flex items-center gap-1">
                    <Input
                      name="installmentPercent"
                      aria-label={`第 ${index + 1} 期百分比`}
                      inputMode="numeric"
                      value={row.percent}
                      onChange={(e) => updateInstallment(row.key, { percent: e.target.value })}
                    />
                    <span className="text-sm text-muted">%</span>
                  </div>
                  <span className="text-sm text-muted tabular">
                    {installmentPreview ? formatMoney(installmentPreview[index]) : '—'}
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={installments.length <= MIN_INSTALLMENTS}
                    onClick={() => setInstallments((all) => all.filter((r) => r.key !== row.key))}
                  >
                    移除
                  </Button>
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={installments.length >= MAX_INSTALLMENTS}
                  onClick={() =>
                    setInstallments((all) => [...all, { key: nextKey++, label: '', percent: '' }])
                  }
                >
                  ＋ 新增一期
                </Button>
                <span className={`text-sm tabular ${percentSum === 100 ? 'text-muted' : 'text-warning'}`}>
                  合計 {percentSum}%{percentSum === 100 ? '' : '（必須是 100%）'}
                </span>
              </div>
              <p className="text-xs text-muted">
                每期金額 = 總額 × 百分比取整數元，尾差依最大餘數法分配，加總等於總額。只印在報價單上；登記收款仍是整張一次。
              </p>
            </div>
          )}
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-medium">報價項目</h3>
          {rows.map((row, index) => {
            const periods = Number(row.quantity)
            const periodPreview =
              row.service && Number.isInteger(periods) && periods >= 1
                ? formatPeriod(
                    renewalPeriodStart(row.service.expiresAt),
                    advanceByCycle(row.service.expiresAt, row.service.billingCycle, periods),
                  )
                : null
            const removeDisabled = rows.length === 1 || (Boolean(row.service) && serviceRowCount === 1)
            return (
              <div key={row.key} className="space-y-2 rounded-lg border border-border p-3">
                {edit && <input type="hidden" name="itemId" value={row.itemId} />}
                {row.service && (
                  <div className="flex flex-wrap gap-x-3 text-xs text-muted">
                    <span className="font-medium text-foreground">續約項目：{row.service.label}</span>
                    {periodPreview && <span className="tabular">服務期間 {periodPreview}</span>}
                  </div>
                )}
                <div className="grid gap-2 sm:grid-cols-[1fr_5rem_4rem_8rem_10rem_auto]">
                  <Input
                    name="description"
                    aria-label="說明"
                    placeholder={index === 0 ? '說明，例如：網站健檢' : '說明'}
                    value={row.description}
                    onChange={(e) => update(row.key, { description: e.target.value })}
                  />
                  {row.service ? (
                    <Select
                      name="quantity"
                      aria-label="續約期數"
                      value={row.quantity}
                      onChange={(e) => update(row.key, { quantity: e.target.value })}
                    >
                      {/* 舊資料的期數不在 1～10 時仍顯示原值，存檔時由服務層擋 */}
                      {!Array.from({ length: MAX_RENEWAL_PERIODS }, (_, i) => String(i + 1)).includes(row.quantity) && (
                        <option value={row.quantity}>{row.quantity}</option>
                      )}
                      {Array.from({ length: MAX_RENEWAL_PERIODS }, (_, i) => (
                        <option key={i + 1} value={String(i + 1)}>
                          {i + 1}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Input
                      name="quantity"
                      aria-label="數量"
                      inputMode="decimal"
                      value={row.quantity}
                      onChange={(e) => update(row.key, { quantity: e.target.value })}
                    />
                  )}
                  {row.service ? (
                    <>
                      <input type="hidden" name="unit" value={row.unit} />
                      <span className="flex items-center text-sm text-muted" title="續約項目的單位跟著計費週期">
                        {row.unit}
                      </span>
                    </>
                  ) : (
                    <Input
                      name="unit"
                      aria-label="單位"
                      value={row.unit}
                      onChange={(e) => update(row.key, { unit: e.target.value })}
                    />
                  )}
                  <Input
                    name="unitPrice"
                    aria-label="單價"
                    inputMode="decimal"
                    placeholder="單價"
                    value={row.unitPrice}
                    onChange={(e) => update(row.key, { unitPrice: e.target.value })}
                  />
                  {row.itemId ? (
                    // 方案範本只對新列有意義；既有列送空值讓各欄位依序對齊
                    <input type="hidden" name="planId" value="" />
                  ) : (
                    <Select
                      name="planId"
                      aria-label="方案範本"
                      value={row.planId}
                      onChange={(e) => changePlan(row, e.target.value)}
                    >
                      <option value="">方案範本（選填）</option>
                      {plans.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  )}
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      variant="secondary"
                      aria-label="上移"
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      ↑
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      aria-label="下移"
                      disabled={index === rows.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      ↓
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={removeDisabled}
                      title={
                        row.service && serviceRowCount === 1
                          ? '續約報價單至少要保留一個續約項目，不要的話請刪除報價單'
                          : undefined
                      }
                      onClick={() => setRows((all) => all.filter((r) => r.key !== row.key))}
                    >
                      移除
                    </Button>
                  </div>
                </div>
                <Textarea
                  name="specNote"
                  aria-label="規格說明"
                  rows={2}
                  placeholder="規格說明（選填，會印在報價單上）"
                  value={row.specNote}
                  onChange={(e) => update(row.key, { specNote: e.target.value })}
                />
                {row.service && (
                  <p className="text-xs text-muted">「使用期間為 …」那一行存檔時會依期數自動改寫。</p>
                )}
              </div>
            )
          })}
          <Button type="button" variant="secondary" onClick={() => setRows((all) => [...all, blankRow()])}>
            ＋ 新增一列
          </Button>

          {removedServices.length > 0 && (
            <p className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-sm text-warning">
              已移除續約項目：{removedServices.map((i) => i.service!.label).join('、')}。
              存檔後這些項目會放回待處理，排程之後可能會再為它開草稿；客戶不續這項請到服務項目停用。
            </p>
          )}

          <div className="space-y-1 text-right text-sm tabular">
            <div className="text-muted">小計 {formatMoney(totals.subtotal)}　稅額 {formatMoney(totals.taxAmount)}</div>
            <div className="text-base font-semibold">合計 {formatMoney(totals.total)}</div>
          </div>
          {zeroTotal && (
            <p className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-sm text-warning">
              合計 0 元。贈送項目可以照常{edit ? '儲存' : '建立'}；如果是漏填單價，請先補上。
            </p>
          )}
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <Field label="內部備註" hint="選填，只在後台看得到，不印在報價單上">
            <Textarea name="note" defaultValue={edit?.values.note} />
          </Field>
          <Field
            label="條款"
            hint={edit ? '留空 = 印設定頁的報價條款' : '預設為設定頁的報價條款；清空也會印設定頁的條款'}
          >
            <Textarea name="terms" defaultValue={defaults.terms} />
          </Field>
        </section>
      </div>
    </ActionForm>
  )
}

function ReadOnly({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-sm font-medium">{value}</div>
    </div>
  )
}
