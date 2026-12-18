import type { AnyToolDef } from '../registry'
import { readTools } from './read'
import { systemTools } from './system'
import { writeClientSiteTools } from './write-clients-sites'
import { writeProjectTools } from './write-projects'

/**
 * 所有 MCP 工具。各條線只改自己的檔案，這裡不用動：
 *   read.ts                 線 R（讀取）
 *   write-clients-sites.ts  線 W1（客戶／聯絡人／網站）
 *   write-projects.ts       線 W2（專案／里程碑／近況／報價）
 */
export const ALL_TOOLS: readonly AnyToolDef[] = [
  ...systemTools,
  ...readTools,
  ...writeClientSiteTools,
  ...writeProjectTools,
]
