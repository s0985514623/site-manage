'use client'

import { useActionState, useState, useTransition } from 'react'
import { useFormStatus } from 'react-dom'

import { Button, FormError } from './ui'
import { formatTw } from '@/lib/dates'
import { SERVICE_TYPE_LABEL } from '@/lib/labels'
import { formatMoney } from '@/lib/money'
import { emptyState } from '@/server/actions/helpers'
import { createRenewalQuoteAction, loadRenewalCandidates } from '@/server/actions/quotes'
import type { RenewalCandidate } from '@/server/quotes/renewal'

const MAX_PERIODS = 10

type Row = {
  candidate: RenewalCandidate
  checked: boolean
  periods: string
  unitPrice: string
}

function Submit() {
  const { pending } = useFormStatus()
  return (
    <Button type="submit" disabled={pending} className="whitespace-nowrap">
      {pending ? '開立中…' : '開立報價單'}
    </Button>
  )
}

/** 期數 × 單價，輸入不合法時回傳 null */
function lineCents(row: Row): number | null {
  const periods = Number(row.periods)
  const price = Number(row.unitPrice)
  if (!Number.isInteger(periods) || periods < 1 || periods > MAX_PERIODS) return null
  if (row.unitPrice.trim() === '' || !Number.isFinite(price) || price < 0) return null
  return Math.round(price * 100) * periods
}

/** 續約後新到期日（與伺服器 advanceByCycle 相同：到期日 + 期數 × 週期月數） */
const CYCLE_MONTHS: Record<RenewalCandidate['billingCycle'], number> = {
  monthly: 1,
  quarterly: 3,
  yearly: 12,
  biennial: 24,
  triennial: 36,
}
function newExpiry(c: RenewalCandidate, periods: number): string {
  const [y, m, d] = c.expiresAt.split('-').map(Number)
  const months = m - 1 + CYCLE_MONTHS[c.billingCycle] * periods
  const year = y + Math.floor(months / 12)
  const month = months % 12
  // 月底對齊：1/31 + 1 個月 → 2/28（與 date-fns addMonths 相同）
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const day = Math.min(d, lastDay)
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * 「開立續約報價單」按鈕。按下後打開表單：勾選要續約的項目，
 * 每項預設續一期（年繳就是一年），期數與單價都可以改。
 * 成功時 server action 會直接跳到報價單頁；失敗才留在表單顯示原因。
 */
export function RenewalQuoteButton({
  siteId,
  label = '開立續約報價單',
  variant = 'primary',
}: {
  siteId: string
  label?: string
  variant?: 'primary' | 'secondary'
}) {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, startLoading] = useTransition()
  const [state, formAction] = useActionState(createRenewalQuoteAction, emptyState)

  function openDialog() {
    setOpen(true)
    setLoadError(null)
    startLoading(async () => {
      const list = await loadRenewalCandidates(siteId)
      if (!list) {
        setLoadError('找不到這個網站')
        return
      }
      setRows(
        list.map((c) => ({
          candidate: c,
          checked: c.preselected,
          periods: '1',
          unitPrice: c.priceAmount ? String(Number(c.priceAmount)) : '',
        })),
      )
    })
  }

  function update(id: string, patch: Partial<Row>) {
    setRows((prev) =>
      prev?.map((r) => (r.candidate.id === id ? { ...r, ...patch } : r)) ?? prev,
    )
  }

  const picked = rows?.filter((r) => r.checked) ?? []
  const currencies = new Set(picked.map((r) => r.candidate.currency))
  const invalid = picked.some((r) => lineCents(r) === null)
  const totalCents = picked.reduce((sum, r) => sum + (lineCents(r) ?? 0), 0)
  const currency = picked[0]?.candidate.currency ?? 'TWD'

  return (
    <>
      <Button
        type="button"
        variant={variant}
        onClick={openDialog}
        className="whitespace-nowrap"
      >
        {label}
      </Button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 text-left sm:p-8"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false)
          }}
        >
          <form
            action={formAction}
            className="w-full max-w-3xl space-y-4 rounded-xl border border-border bg-surface p-5 shadow-xl"
          >
            <input type="hidden" name="siteId" value={siteId} />
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold">開立續約報價單</h2>
                <p className="mt-1 text-sm text-muted">
                  勾選要續約的項目。每項預設續一期（年繳就是一年），可以改成多年，單價也能調整；只影響這張報價單，不會改服務項目的售價。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-sm text-muted hover:text-foreground"
                aria-label="關閉"
              >
                ✕
              </button>
            </div>

            {loading || !rows ? (
              loadError ? (
                <FormError message={loadError} />
              ) : (
                <p className="text-sm text-muted">載入中…</p>
              )
            ) : rows.length === 0 ? (
              <p className="text-sm text-muted">
                沒有可續約的項目（項目都已在其他報價單中，或不是我方代管）。
              </p>
            ) : (
              <div className="space-y-2">
                {rows.map((row) => {
                  const c = row.candidate
                  const cents = lineCents(row)
                  const periods = Number(row.periods)
                  return (
                    <div
                      key={c.id}
                      className={`rounded-lg border p-3 ${row.checked ? 'border-accent/50' : 'border-border opacity-70'}`}
                    >
                      <label className="flex cursor-pointer items-start gap-2.5">
                        <input
                          type="checkbox"
                          name="serviceId"
                          value={c.id}
                          checked={row.checked}
                          onChange={(e) => update(c.id, { checked: e.target.checked })}
                          className="mt-0.5 size-4 shrink-0 accent-accent"
                        />
                        <span className="min-w-0 text-sm">
                          <span className="font-medium">{c.identifier}</span>
                          <span className="ml-2 text-muted">
                            {SERVICE_TYPE_LABEL[c.type]}・{formatTw(c.expiresAt)} 到期
                          </span>
                        </span>
                      </label>
                      {row.checked && (
                        <div className="mt-3 flex flex-wrap items-end gap-3 pl-6.5 text-sm">
                          <label className="block">
                            <span className="mb-1 block text-xs text-muted">續約期數</span>
                            <span className="flex items-center gap-1.5">
                              <input
                                type="number"
                                name={`periods:${c.id}`}
                                min={1}
                                max={MAX_PERIODS}
                                step={1}
                                required
                                value={row.periods}
                                onChange={(e) => update(c.id, { periods: e.target.value })}
                                className="w-20 rounded-lg border border-border bg-background px-2 py-1.5 tabular outline-none focus:border-accent"
                              />
                              <span className="text-muted">× {c.unit}</span>
                            </span>
                          </label>
                          <label className="block">
                            <span className="mb-1 block text-xs text-muted">
                              單價（每{c.unit}，{c.currency}）
                            </span>
                            <input
                              type="number"
                              name={`unitPrice:${c.id}`}
                              min={0}
                              step="any"
                              required
                              placeholder="未設售價，請填"
                              value={row.unitPrice}
                              onChange={(e) => update(c.id, { unitPrice: e.target.value })}
                              className="w-36 rounded-lg border border-border bg-background px-2 py-1.5 tabular outline-none focus:border-accent"
                            />
                          </label>
                          <div className="ml-auto text-right">
                            <div className="text-xs text-muted">
                              {Number.isInteger(periods) && periods >= 1 && periods <= MAX_PERIODS
                                ? `續約後到期 ${formatTw(newExpiry(c, periods))}`
                                : `期數 1～${MAX_PERIODS}`}
                            </div>
                            <div className="font-medium tabular">
                              {cents === null ? '—' : formatMoney(cents / 100, c.currency)}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {currencies.size > 1 && (
              <FormError message="勾選的項目幣別不一致，請分開開立" />
            )}
            <FormError message={state.error} />

            <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
              <div className="text-sm">
                <span className="text-muted">小計</span>
                <span className="ml-2 font-semibold tabular">
                  {formatMoney(totalCents / 100, currency)}
                </span>
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                  取消
                </Button>
                {rows && rows.length > 0 && (
                  <SubmitGuard
                    disabled={picked.length === 0 || invalid || currencies.size > 1 || totalCents === 0}
                  />
                )}
              </div>
            </div>
          </form>
        </div>
      )}
    </>
  )
}

function SubmitGuard({ disabled }: { disabled: boolean }) {
  if (disabled) {
    return (
      <Button type="submit" disabled className="whitespace-nowrap">
        開立報價單
      </Button>
    )
  }
  return <Submit />
}
