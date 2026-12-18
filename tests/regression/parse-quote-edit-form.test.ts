import { describe, expect, it } from 'vitest'

import { parseManualQuoteForm, parseQuoteEditForm } from '@/server/quotes/manual-form'

/**
 * 編輯表單用 getAll 依位置對齊每一列的 itemId／description／specNote／quantity／unit／unitPrice／planId。
 * 只要有一欄少送一格，itemId 就會配到別列的內容（Code Review S3）。
 */

type Row = { itemId: string; description: string; specNote: string; quantity: string; unit: string; unitPrice: string; planId: string }

function form(rows: Row[], header: Record<string, string> = {}): FormData {
  const f = new FormData()
  for (const [k, v] of Object.entries(header)) f.set(k, v)
  for (const r of rows) {
    f.append('itemId', r.itemId)
    f.append('description', r.description)
    f.append('specNote', r.specNote)
    f.append('quantity', r.quantity)
    f.append('unit', r.unit)
    f.append('unitPrice', r.unitPrice)
    f.append('planId', r.planId)
  }
  return f
}

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'

describe('parseQuoteEditForm', () => {
  it('混合既有列、新列、空白列時每一列的欄位對齊', () => {
    const input = parseQuoteEditForm(
      form([
        { itemId: B, description: '主機續約', specNote: '空間 10GB', quantity: '2', unit: '年', unitPrice: '6000', planId: '' },
        { itemId: '', description: '', specNote: '', quantity: '1', unit: '式', unitPrice: '', planId: '' }, // 空白列
        { itemId: '', description: '網站健檢', specNote: '', quantity: '1', unit: '次', unitPrice: '2000', planId: '' },
        { itemId: A, description: '顧問諮詢', specNote: '', quantity: '3', unit: '小時', unitPrice: '3000', planId: '' },
      ]),
    )
    expect(input.items).toEqual([
      { itemId: B, description: '主機續約', specNote: '空間 10GB', quantity: '2', unit: '年', unitPrice: '6000', planId: undefined },
      { itemId: undefined, description: '網站健檢', specNote: '', quantity: '1', unit: '次', unitPrice: '2000', planId: undefined },
      { itemId: A, description: '顧問諮詢', specNote: '', quantity: '3', unit: '小時', unitPrice: '3000', planId: undefined },
    ])
  })

  it('既有列就算全部清空也保留（交給服務層驗證說明必填），新列只選方案範本也保留', () => {
    const input = parseQuoteEditForm(
      form([
        { itemId: A, description: '', specNote: '', quantity: '', unit: '', unitPrice: '', planId: '' },
        { itemId: '', description: '', specNote: '', quantity: '1', unit: '式', unitPrice: '', planId: 'plan-1' },
      ]),
    )
    expect(input.items?.map((i) => [i.itemId, i.planId])).toEqual([
      [A, undefined],
      [undefined, 'plan-1'],
    ])
  })

  it('表單沒送出的表頭欄位為 undefined（維持原值），送出空字串為清空', () => {
    const input = parseQuoteEditForm(form([], { title: '年度顧問', note: '', expectedUpdatedAt: '2026-12-18T00:00:00.000Z' }))
    expect(input).toMatchObject({ title: '年度顧問', note: '', expectedUpdatedAt: '2026-12-18T00:00:00.000Z' })
    expect(input.clientId).toBeUndefined()
    expect(input.currency).toBeUndefined()
    expect(input.terms).toBeUndefined()
    expect(input.items).toEqual([])
  })

  it('瀏覽器送出的 CRLF 換行統一成 LF', () => {
    const input = parseQuoteEditForm(
      form([{ itemId: A, description: '顧問', specNote: '第一行\r\n第二行', quantity: '1', unit: '式', unitPrice: '1', planId: '' }], {
        terms: '條款一\r\n條款二',
      }),
    )
    expect(input.items?.[0].specNote).toBe('第一行\n第二行')
    expect(input.terms).toBe('條款一\n條款二')

    const created = parseManualQuoteForm(
      form([{ itemId: '', description: '顧問', specNote: 'a\r\nb', quantity: '1', unit: '式', unitPrice: '1', planId: '' }], {
        note: 'x\r\ny',
      }),
    )
    expect(created.items[0].specNote).toBe('a\nb')
    expect(created.note).toBe('x\ny')
  })
})
