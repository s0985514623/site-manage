'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { Button, Field, FormError, Input, Select } from './ui'
import { createApiTokenAction, type ApiTokenState } from '@/server/actions/api-tokens'

/**
 * 產生 MCP／API 權杖。資料庫只存雜湊，明文只有產生當下看得到。
 * 跟 AI 助理權杖不同：可以有很多支，產生新的不會讓舊的失效（要撤銷請按該列的「撤銷」）。
 */

function GenerateButton() {
  const { pending } = useFormStatus()
  return (
    <Button type="submit" disabled={pending}>
      {pending ? '產生中…' : '產生權杖'}
    </Button>
  )
}

export function ApiTokenGenerator() {
  const [state, formAction] = useActionState<ApiTokenState, FormData>(createApiTokenAction, {})
  const [copied, setCopied] = useState(false)

  return (
    <div className="space-y-3">
      {state.token && (
        <div className="space-y-2">
          <p className="text-sm">
            「{state.name}」的權杖：
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 break-all rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 font-mono text-sm text-foreground">
              {state.token}
            </code>
            <Button
              type="button"
              variant="secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(state.token!)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 2000)
                } catch {
                  // 沒有剪貼簿權限時就讓使用者自行選取複製
                }
              }}
            >
              {copied ? '已複製' : '複製'}
            </Button>
          </div>
          <p className="text-xs text-warning">
            只會顯示這一次，請現在複製並存好。離開這個頁面後就看不到了。
          </p>
        </div>
      )}
      <form action={formAction} className="flex flex-wrap items-end gap-3">
        <Field label="名稱" className="min-w-48 flex-1">
          <Input name="name" placeholder="例：Orca 讀寫" maxLength={50} required />
        </Field>
        <Field label="權限">
          <Select name="scope" defaultValue="read">
            <option value="read">唯讀（只能查詢）</option>
            <option value="read_write">讀寫（可新增、修改，不能刪除）</option>
          </Select>
        </Field>
        <GenerateButton />
      </form>
      <FormError message={state.error} />
    </div>
  )
}
