'use client'

import { useState } from 'react'

import { ActionForm } from './action-form'
import { Button, Field, Input, Select, Textarea } from './ui'
import { computeTotals, formatMoney, lineAmountCents, TAX_MODE_LABEL, type TaxMode } from '@/lib/money'
import { createManualQuoteAction } from '@/server/actions/manual-quote'

type Option = { id: string; name: string }
type SiteOption = Option & { clientId: string }
type ProjectOption = Option & { clientId: string; siteId: string | null }
type PlanOption = Option & { specNote: string | null; priceAmount: string | null }

type Row = {
  key: number
  description: string
  specNote: string
  quantity: string
  unit: string
  unitPrice: string
  planId: string
}

let nextKey = 1
const blankRow = (): Row => ({
  key: nextKey++,
  description: '',
  specNote: '',
  quantity: '1',
  unit: '式',
  unitPrice: '',
  planId: '',
})

/**
 * 手動建立報價單的表單。
 *
 * - 網站、專案選單只列出所選客戶的；選了專案時網站跟著專案（專案沒綁網站才可另選）。
 * - 明細可增減列；選方案範本時，說明／單價／規格說明空白的欄位帶入範本內容。
 * - 即時試算合計；合計 0 元時提醒（允許建立，例如贈送項目）。
 */
export function ManualQuoteForm({
  clients,
  sites,
  projects,
  plans,
  defaults,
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
}) {
  const [clientId, setClientId] = useState(defaults.clientId)
  const [projectId, setProjectId] = useState(defaults.projectId)
  const [siteId, setSiteId] = useState(defaults.siteId)
  const [taxMode, setTaxMode] = useState<TaxMode>(defaults.taxMode)
  const [rows, setRows] = useState<Row[]>(() => [blankRow()])

  const clientSites = sites.filter((s) => s.clientId === clientId)
  const clientProjects = projects.filter((p) => p.clientId === clientId)
  const project = clientProjects.find((p) => p.id === projectId)
  const siteLocked = Boolean(project?.siteId)
  const effectiveSiteId = project?.siteId ?? siteId

  function changeClient(id: string) {
    setClientId(id)
    setProjectId('')
    setSiteId('')
  }

  function update(key: number, patch: Partial<Row>) {
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)))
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

  const filledRows = rows.filter((r) => r.description.trim() || r.unitPrice.trim() || r.planId)
  const totals = computeTotals(
    filledRows.map((r) => lineAmountCents(r.unitPrice || '0', r.quantity)),
    taxMode,
    defaults.taxRate,
  )
  const zeroTotal = filledRows.length > 0 && Number(totals.total) === 0

  return (
    <ActionForm action={createManualQuoteAction} submitLabel="建立報價單草稿">
      <div className="space-y-6">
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
            <Select name="projectId" value={projectId} onChange={(e) => setProjectId(e.target.value)} disabled={!clientId}>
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
            {/* disabled 的欄位不會送出；跟著專案的網站由後端帶入，這裡不必再送 */}
          </Field>
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          <Field
            label="報價單標題"
            required={!projectId && !effectiveSiteId}
            hint="只掛客戶時必填；留空 = 專案名稱／網站名稱"
            className="sm:col-span-2"
          >
            <Input name="title" placeholder="例如：網站健檢與顧問諮詢" />
          </Field>
          <Field label="交付方式" hint="選填，例如「線上交付」">
            <Input name="deliveryMethod" />
          </Field>
          <Field label="單號" hint="留空 = 依開立日自動編號（YYMMDD）">
            <Input name="quoteNo" placeholder="自動" />
          </Field>
          <Field label="開立日期" required>
            <Input name="issueDate" type="date" required defaultValue={defaults.issueDate} />
          </Field>
          <Field label="有效期限" hint={`留空 = 開立日後 ${defaults.validDays} 天`}>
            <Input name="validUntil" type="date" />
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
          <Field label="幣別" hint="留空 = 專案幣別，沒有專案則 TWD">
            <Input name="currency" placeholder="TWD" maxLength={3} />
          </Field>
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-medium">報價項目</h3>
          {rows.map((row, index) => (
            <div key={row.key} className="space-y-2 rounded-lg border border-border p-3">
              <div className="grid gap-2 sm:grid-cols-[1fr_5rem_4rem_8rem_10rem_auto]">
                <Input
                  name="description"
                  aria-label="說明"
                  placeholder={index === 0 ? '說明，例如：網站健檢' : '說明'}
                  value={row.description}
                  onChange={(e) => update(row.key, { description: e.target.value })}
                />
                <Input
                  name="quantity"
                  aria-label="數量"
                  inputMode="decimal"
                  value={row.quantity}
                  onChange={(e) => update(row.key, { quantity: e.target.value })}
                />
                <Input
                  name="unit"
                  aria-label="單位"
                  value={row.unit}
                  onChange={(e) => update(row.key, { unit: e.target.value })}
                />
                <Input
                  name="unitPrice"
                  aria-label="單價"
                  inputMode="decimal"
                  placeholder="單價"
                  value={row.unitPrice}
                  onChange={(e) => update(row.key, { unitPrice: e.target.value })}
                />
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
                <Button
                  type="button"
                  variant="secondary"
                  disabled={rows.length === 1}
                  onClick={() => setRows((all) => all.filter((r) => r.key !== row.key))}
                >
                  移除
                </Button>
              </div>
              <Textarea
                name="specNote"
                aria-label="規格說明"
                rows={2}
                placeholder="規格說明（選填，會印在報價單上）"
                value={row.specNote}
                onChange={(e) => update(row.key, { specNote: e.target.value })}
              />
            </div>
          ))}
          <Button type="button" variant="secondary" onClick={() => setRows((all) => [...all, blankRow()])}>
            ＋ 新增一列
          </Button>

          <div className="space-y-1 text-right text-sm tabular">
            <div className="text-muted">小計 {formatMoney(totals.subtotal)}　稅額 {formatMoney(totals.taxAmount)}</div>
            <div className="text-base font-semibold">合計 {formatMoney(totals.total)}</div>
          </div>
          {zeroTotal && (
            <p className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-sm text-warning">
              合計 0 元。贈送項目可以照常建立；如果是漏填單價，請先補上。
            </p>
          )}
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <Field label="備註" hint="選填，印在報價單上">
            <Textarea name="note" />
          </Field>
          <Field label="條款" hint="預設為設定頁的報價條款；清空 = 不印條款">
            <Textarea name="terms" defaultValue={defaults.terms} />
          </Field>
        </section>
      </div>
    </ActionForm>
  )
}
