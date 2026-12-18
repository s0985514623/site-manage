import { today } from '@/lib/dates'
import { SCOPE_LABEL } from '@/server/api-tokens'
import { defineTool } from '../registry'

/** 連線檢查：回傳目前權杖的名稱與權限、今天日期（台北） */
export const systemTools = [
  defineTool({
    name: 'whoami',
    access: 'read',
    description:
      '連線檢查：回傳目前使用的權杖名稱、權限（read = 唯讀、read_write = 讀寫）與今天日期（Asia/Taipei）。',
    inputSchema: {},
    handler: async (_args, ctx) => ({
      tokenName: ctx.tokenName,
      scope: ctx.scope,
      scopeLabel: SCOPE_LABEL[ctx.scope],
      today: today(),
    }),
  }),
]
