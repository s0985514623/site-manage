#!/usr/bin/env bash
# 由 sftp 透過 SSH_ASKPASS 呼叫（見 sftp-run.sh），把密碼印到 stdout。不要手動執行。
#
# 只回答密碼提示；變數名由 SFTP_ASKPASS_KEY 指定（SFTP_PASSWORD_<網域>，或主機商共用的 *_SFTP_PASSWORD）。
# 查不到就什麼都不印，登入會直接失敗而不是卡住等輸入。
prompt="${1:-}"
case "$prompt" in *[Pp]assword*) ;; *) exit 1 ;; esac

key="${SFTP_ASKPASS_KEY:-}"
[[ "$key" =~ ^(SFTP_PASSWORD_[A-Z0-9_]+|[A-Z0-9_]+_SFTP_PASSWORD)$ ]] || exit 1

if [[ -n "${!key:-}" ]]; then printf '%s\n' "${!key}"; exit 0; fi

while IFS= read -r f; do
  [[ -f "$f" ]] || continue
  v="$(grep -E "^${key}=" "$f" | head -1 | cut -d= -f2- | tr -d '\r')"
  v="${v#\'}"; v="${v%\'}"; v="${v#\"}"; v="${v%\"}"
  if [[ -n "$v" ]]; then printf '%s\n' "$v"; exit 0; fi
done <<< "${SFTP_ENV_FILES:-}"
exit 1
