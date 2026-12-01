#!/usr/bin/env bash
# 對 Kinsta 網站執行一批 SFTP 指令。給「只有 SFTP 帳密、不能跑指令」的網站傳檔用。
#   kinsta-sftp.sh <SSH 別名> '<sftp 指令，以換行或分號分隔>'
#   例：kinsta-sftp.sh kinsta-williamwong5 'ls -la public/wp-content/plugins'
#       kinsta-sftp.sh kinsta-williamwong5 'get public/wp-content/debug.log /tmp/debug.log'
# 任何一行失敗就中止（sftp 批次模式的預設行為）。
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/kinsta-lib.sh"

HOST="${1:?用法：kinsta-sftp.sh <SSH 別名> '<sftp 指令>'}"
CMDS="${2:?少了 sftp 指令}"
[[ "$HOST" =~ ^kinsta-[A-Za-z0-9-]+$ ]] || { echo "別名格式不正確（要是 kinsta-xxx）：$HOST" >&2; exit 2; }

# -b 會自動開 BatchMode（停用密碼登入），所以先明確關掉；密碼由 kinsta-askpass.sh 提供，不會卡住等輸入
printf '%s\n' "$CMDS" | tr ';' '\n' |
  KINSTA_ASKPASS_ALIAS="$HOST" \
  KINSTA_ENV_FILES="$(kinsta_env_files)" \
  SSH_ASKPASS="$_KINSTA_SCRIPTS/kinsta-askpass.sh" \
  SSH_ASKPASS_REQUIRE=force \
  DISPLAY="${DISPLAY:-:0}" \
    sftp -o BatchMode=no -o NumberOfPasswordPrompts=1 -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new -b - "$HOST"
