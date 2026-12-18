import type { AnyToolDef } from '../registry'
import { readClientTools } from './read-clients'
import { readMiscTools } from './read-misc'
import { readProjectTools } from './read-projects'
import { readQuoteTools } from './read-quotes'
import { readSiteTools } from './read-sites'

/**
 * 線 R：讀取工具（search、list_* / get_*、list_activity…）。
 *
 * 約定：
 *  - access: 'read'；回傳一律經過 ../dto.ts 的 allowlist 映射，不直接回傳 queries.ts 的結果
 *    （getSiteDetail 會帶出帳密密文與 EPP Code）。
 *  - 列表回傳 { items, total, nextOffset }，稽核筆數自動取 items.length。
 *  - 依領域拆在 read-*.ts，在這裡 spread 進來，tools/index.ts 不用改。
 */
export const readTools: AnyToolDef[] = [
  ...readMiscTools,
  ...readClientTools,
  ...readSiteTools,
  ...readProjectTools,
  ...readQuoteTools,
]
