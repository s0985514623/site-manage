#!/usr/bin/env bash
# 共用函式，給同目錄的腳本 source。不要直接執行。
#
# 連線資訊（主機 IP、埠號、帳號）來自 site-manager 的 /api/agent/sites（每個網站的 sftp 欄位）；
# 密碼不在 site-manager，放在專案 .env.local，依序找：
#   1. 該網站專用：SFTP_PASSWORD_<網域大寫，非英數換成 _>，例：example.com.tw → SFTP_PASSWORD_EXAMPLE_COM_TW
#   2. 主機商共用：同一家主機商的網站用同一組密碼時，見下面的 SFTP_SHARED_KEYS

# 主機商共用密碼的變數名。格式：主機商=變數名，多筆以逗號分隔；主機商名稱要和 site-manager 的一樣
export SFTP_SHARED_KEYS="${SFTP_SHARED_KEYS:-路可=LUKE_SERVICE_SFTP_PASSWORD}"

_SFTP_SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 專案根目錄 = scripts 往上四層（.claude/skills/sftp-site-ops/scripts）
_SFTP_ROOT="$(cd "$_SFTP_SCRIPTS/../../../.." && pwd)"

# .env.local 的候選位置：專案根目錄；在 git worktree 裡執行時 .env.local 不會跟過來，
# 再看主要工作目錄的那一份
sftp_env_files() {
  echo "$_SFTP_ROOT/.env.local"
  local common
  common="$(git -C "$_SFTP_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  [[ -n "$common" ]] && echo "${common%/.git}/.env.local"
}

# sftp_env_get <變數名>：環境變數優先，其次 .env.local。值兩側的一層引號會去掉
sftp_env_get() {
  local key="$1" f v
  if [[ -n "${!key:-}" ]]; then printf '%s' "${!key}"; return 0; fi
  while IFS= read -r f; do
    [[ -f "$f" ]] || continue
    v="$(grep -E "^${key}=" "$f" | head -1 | cut -d= -f2- | tr -d '\r')"
    v="${v#\'}"; v="${v%\'}"; v="${v#\"}"; v="${v%\"}"
    if [[ -n "$v" ]]; then printf '%s' "$v"; return 0; fi
  done < <(sftp_env_files)
  return 1
}

# 網域 → 密碼的變數名
sftp_password_key() {
  printf 'SFTP_PASSWORD_%s' "$(printf '%s' "$1" | tr 'a-z' 'A-Z' | sed 's/[^A-Z0-9]/_/g')"
}

# sftp_fetch_sites <輸出檔>：把 site-manager 的網站清單抓下來
# （SFTP_SITES_JSON 指到現成的檔案時直接用它，測試用）
sftp_fetch_sites() {
  local out="$1" api token code
  if [[ -n "${SFTP_SITES_JSON:-}" ]]; then cp "$SFTP_SITES_JSON" "$out"; return 0; fi
  api="${SITE_MANAGER_URL:-https://site-manager.ren-codes.com}/api/agent/sites"
  token="$(sftp_env_get SITE_MANAGER_AGENT_TOKEN || true)"
  [[ -n "$token" ]] || { echo "找不到 SITE_MANAGER_AGENT_TOKEN（環境變數或專案的 .env.local）" >&2; return 1; }
  code="$(curl -sS --max-time 30 -o "$out" -w '%{http_code}' -H "Authorization: Bearer $token" "$api")"
  [[ "$code" == "200" ]] || { echo "site-manager API 回應 HTTP $code（401 = 權杖失效，到設定頁重新產生）" >&2; return 1; }
}

sftp_python() { command -v python3 || command -v python; }
