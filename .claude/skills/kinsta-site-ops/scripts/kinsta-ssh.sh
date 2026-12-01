#!/usr/bin/env bash
# 在 Kinsta 網站上執行一個指令。金鑰與帳密登入的網站都適用，所以臨時指令一律用這支，不要直接打 ssh。
#   kinsta-ssh.sh <SSH 別名> '<遠端指令>'
#   例：kinsta-ssh.sh kinsta-shishibeauty 'wp --path=$HOME/public plugin list'
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/kinsta-lib.sh"

HOST="${1:?用法：kinsta-ssh.sh <SSH 別名> '<遠端指令>'}"
shift
[[ $# -ge 1 ]] || { echo "少了遠端指令（這支腳本不開互動式 shell）" >&2; exit 2; }
kssh "$HOST" "$@"
