#!/usr/bin/env node
/**
 * PreToolUse hook：守住對客戶主機（A2）的遠端指令。
 *
 * - 指令會連到 A2，且含有無法挽回的破壞性操作 → 直接拒絕（deny）
 * - 指令會連到 A2（其餘情況）→ 一律要使用者確認（ask），不論權限模式
 * - 其他指令 → 不表態，照原本的權限流程
 *
 * 唯讀腳本 a2-sites.sh / a2-check.sh 的指令列本身沒有 ssh 字樣，不會被這裡攔下，
 * 由 settings.json 的 allow 規則放行。
 *
 * 這是黑名單，擋不完所有危險指令；真正的防線是「連 A2 就要確認」這一條。
 */

import { readFileSync } from 'node:fs'

let input
try {
  input = JSON.parse(readFileSync(0, 'utf8'))
} catch {
  process.exit(0) // 讀不到輸入就不表態，交給權限規則
}

const command = String(input?.tool_input?.command ?? '')
if (!command) process.exit(0)

/** 這個指令會不會連到 A2 */
const REMOTE_TOOL = /(^|[\s;&|(`$])(ssh|scp|sftp|rsync)(\.exe)?\s/i
const A2_MARKER = /(^|[\s'"@=:/\\])a2([\s:'"]|$)|a2_hosting|a2hosting|a2hosted|\b7822\b/i
const targetsA2 = REMOTE_TOOL.test(command) && A2_MARKER.test(command)
if (!targetsA2) process.exit(0)

/** 無法挽回的操作：[判斷式, 說明] */
const DESTRUCTIVE = [
  [/\brm\s+(?:-[a-z-]+\s+)*-[a-z]*r[a-z]*\b/i, 'rm -r（遞迴刪除）'],
  [/\brm\s+(?:-[a-z-]+\s+)*--recursive\b/i, 'rm --recursive'],
  [/\bfind\b[^|;&]*\s-delete\b/i, 'find … -delete'],
  [/\bfind\b[^|;&]*-exec\s+rm\b/i, 'find … -exec rm'],
  [/\bdb\s+(reset|drop|clean)\b/i, 'wp db reset / drop / clean（清空資料庫）'],
  [/\bsite\s+empty\b/i, 'wp site empty（清空網站內容）'],
  [/\b(drop\s+(database|table|schema)|truncate\s+(table\s+)?[`\w])/i, 'SQL DROP / TRUNCATE'],
  [/\bdelete\s+from\s+[`\w]+\s*(;|'|"|$)/i, '沒有 WHERE 的 DELETE FROM'],
  [/\bchmod\s+(?:-[a-z]+\s+)*-[a-z]*R[a-z]*\s+0?777\b/, 'chmod -R 777'],
  [/(^|[^<>&\d])>\s*[^\s|;&]*wp-config\.php/i, '覆寫 wp-config.php'],
  [/\bmkfs\b|\bdd\s+if=/i, '磁碟層級操作'],
]

const hits = DESTRUCTIVE.filter(([re]) => re.test(command)).map(([, label]) => label)

// search-replace 一定要先乾跑
if (/\bsearch-replace\b/i.test(command) && !/--dry-run\b/i.test(command)) {
  hits.push('wp search-replace 沒有加 --dry-run')
}

function decide(permissionDecision, permissionDecisionReason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision,
        permissionDecisionReason,
      },
    }),
  )
  process.exit(0)
}

if (hits.length > 0) {
  decide(
    'deny',
    `已擋下：這個指令會在客戶主機（A2）上執行無法挽回的操作（${hits.join('、')}）。` +
      '不要改寫指令繞過這個檢查。向使用者說明你想做什麼、為什麼需要，' +
      '由使用者決定是否自己在主機上執行。',
  )
}

decide('ask', '這個指令會連到客戶主機（A2 正式站）。確認內容與你交代的任務相符再同意。')
