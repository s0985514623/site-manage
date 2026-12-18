import type { AnyToolDef } from '../registry'

/**
 * 線 W1：客戶、聯絡人、網站寫入工具（create_client、update_client、save_contact、create_site、update_site）。
 *
 * 約定：
 *  - access: 'write'；一律呼叫服務層 @/server/clients、@/server/sites，actor 傳 ctx.actor。
 *  - 服務層結果用 ensureOk() 轉成錯誤；成功只回 id（不依賴 dto.ts）。
 *  - patch 語意：省略 = 不變；MCP 的 null（清空）轉成服務層的空字串。
 *  - 不提供刪除。
 */
export const writeClientSiteTools: AnyToolDef[] = []
