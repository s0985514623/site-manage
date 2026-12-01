'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { Button, FormError } from './ui'
import {
  generateAgentTokenAction,
  type AgentTokenState,
} from '@/server/actions/agent'

/**
 * 產生 AI 助理 API 權杖。
 *
 * 資料庫只存雜湊，所以明文只有產生當下這一次看得到；
 * 離開頁面後就只能重新產生（舊的同時失效）。
 */

function GenerateButton({ hasToken }: { hasToken: boolean }) {
  const { pending } = useFormStatus()
  return (
    <Button type="submit" variant={hasToken ? 'secondary' : 'primary'} disabled={pending}>
      {pending ? '產生中…' : hasToken ? '重新產生（舊的立即失效）' : '產生權杖'}
    </Button>
  )
}

export function AgentTokenGenerator({ hasToken }: { hasToken: boolean }) {
  const [state, formAction] = useActionState<AgentTokenState, FormData>(
    generateAgentTokenAction,
    {},
  )
  const [copied, setCopied] = useState(false)

  return (
    <div className="space-y-3">
      {state.token && (
        <div className="space-y-2">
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
      <form action={formAction}>
        <GenerateButton hasToken={hasToken || Boolean(state.token)} />
      </form>
      <FormError message={state.error} />
    </div>
  )
}
