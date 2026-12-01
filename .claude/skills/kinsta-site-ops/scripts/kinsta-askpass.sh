#!/usr/bin/env bash
# 由 ssh 透過 SSH_ASKPASS 呼叫（見 kinsta-lib.sh 的 kssh），把密碼印到 stdout。不要手動執行。
#
# 只回答密碼提示；別名 kinsta-<站名> 對應 .env.local 的 KINSTA_SSH_PASSWORD_<站名大寫，- 換成 _>。
# 查不到就什麼都不印，ssh 會直接登入失敗而不是卡住等輸入。
prompt="${1:-}"
case "$prompt" in *[Pp]assword*) ;; *) exit 1 ;; esac

alias_name="${KINSTA_ASKPASS_ALIAS:-}"
[[ "$alias_name" =~ ^kinsta-[A-Za-z0-9-]+$ ]] || exit 1
key="KINSTA_SSH_PASSWORD_$(printf '%s' "${alias_name#kinsta-}" | tr 'a-z-' 'A-Z_')"

while IFS= read -r f; do
  [[ -f "$f" ]] || continue
  v="$(grep -E "^${key}=" "$f" | head -1 | cut -d= -f2- | tr -d '\r')"
  v="${v#\'}"; v="${v%\'}"; v="${v#\"}"; v="${v%\"}"
  if [[ -n "$v" ]]; then printf '%s\n' "$v"; exit 0; fi
done <<< "${KINSTA_ENV_FILES:-}"
exit 1
