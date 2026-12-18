import type { AnyToolDef } from '../registry'

/**
 * 線 W2：專案、里程碑、近況、報價寫入工具
 * （create_project、update_project、set_project_status、add/update/toggle_milestone、add_update、create_quote）。
 *
 * 約定：
 *  - access: 'write'；呼叫既有服務層（projects/、updates.ts、quotes/manual.ts），actor 傳 ctx.actor。
 *  - 近況只新增文字（images: []）；報價單建立後停在草稿，不寄出、不推 LINE。
 *  - 不提供刪除。
 */
export const writeProjectTools: AnyToolDef[] = []
