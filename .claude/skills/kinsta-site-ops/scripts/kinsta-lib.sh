#!/usr/bin/env bash
# 共用函式，給同目錄的腳本 source。不要直接執行。
#
# kssh <別名> [ssh 參數／遠端指令…]
#   連到 ~/.ssh/config 裡的 kinsta-* 別名。多數網站用金鑰；少數只有帳號密碼的網站，
#   密碼放在 .env.local 的 KINSTA_SSH_PASSWORD_<站名>，由 kinsta-askpass.sh 交給 ssh。
#   不會跳出互動式提示：金鑰與密碼都不通就直接失敗。

_KINSTA_SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 專案根目錄 = scripts 往上四層（.claude/skills/kinsta-site-ops/scripts）
_KINSTA_ROOT="$(cd "$_KINSTA_SCRIPTS/../../../.." && pwd)"

# .env.local 的候選位置：專案根目錄；在 git worktree 裡執行時 .env.local 不會跟過來，
# 再看主要工作目錄的那一份
kinsta_env_files() {
  echo "$_KINSTA_ROOT/.env.local"
  local common
  common="$(git -C "$_KINSTA_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  [[ -n "$common" ]] && echo "${common%/.git}/.env.local"
}

# kinsta_env_get <變數名>：環境變數優先，其次 .env.local。值兩側的一層引號會去掉
kinsta_env_get() {
  local key="$1" f v
  if [[ -n "${!key:-}" ]]; then printf '%s' "${!key}"; return 0; fi
  while IFS= read -r f; do
    [[ -f "$f" ]] || continue
    v="$(grep -E "^${key}=" "$f" | head -1 | cut -d= -f2- | tr -d '\r')"
    v="${v#\'}"; v="${v%\'}"; v="${v#\"}"; v="${v%\"}"
    if [[ -n "$v" ]]; then printf '%s' "$v"; return 0; fi
  done < <(kinsta_env_files)
  return 1
}

kssh() {
  local host="$1"; shift
  [[ "$host" =~ ^kinsta-[A-Za-z0-9-]+$ ]] || { echo "別名格式不正確（要是 kinsta-xxx）：$host" >&2; return 2; }
  KINSTA_ASKPASS_ALIAS="$host" \
  KINSTA_ENV_FILES="$(kinsta_env_files)" \
  SSH_ASKPASS="$_KINSTA_SCRIPTS/kinsta-askpass.sh" \
  SSH_ASKPASS_REQUIRE=force \
  DISPLAY="${DISPLAY:-:0}" \
    ssh -o ConnectTimeout=20 -o NumberOfPasswordPrompts=1 -o StrictHostKeyChecking=accept-new "$host" "$@"
}
