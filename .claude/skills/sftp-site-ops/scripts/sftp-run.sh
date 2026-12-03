#!/usr/bin/env bash
# 對一個只能用 SFTP 維護的網站執行一批 SFTP 指令。
#   sftp-run.sh <網域> '<sftp 指令，以換行或分號分隔>'
#   例：sftp-run.sh example.com.tw 'ls -la'
#       sftp-run.sh example.com.tw 'get public_html/wp-config.php /tmp/wp-config.php'
# 網域要和 sftp-sites.sh 列出的一模一樣。連線資訊取自 site-manager，密碼取自 .env.local。
# 任何一行失敗就中止（sftp 批次模式的預設行為）。
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/sftp-lib.sh"

DOMAIN="${1:?用法：sftp-run.sh <網域> '<sftp 指令>'（先用 sftp-sites.sh 查）}"
CMDS="${2:?少了 sftp 指令}"
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "網域格式不正確：$DOMAIN" >&2; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
sftp_fetch_sites "$TMP/sites.json"

# 網域 → host|port|user|主機商共用密碼的變數名|網站名稱（網域必須剛好對到一個網站）
CONN="$(PYTHONIOENCODING=utf-8 "$(sftp_python)" - "$TMP/sites.json" "$DOMAIN" <<'EOF'
import json, os, re, sys
from urllib.parse import urlparse

shared = dict(x.split('=', 1) for x in os.environ.get('SFTP_SHARED_KEYS', '').split(',') if '=' in x)

def host(u):
    if not u: return ''
    p = urlparse(u if '//' in u else '//' + u)
    return re.sub(r'^www\.', '', p.netloc.lower())

want = re.sub(r'^www\.', '', sys.argv[2].lower())
hits = [s for s in json.load(open(sys.argv[1], encoding='utf-8'))['sites'] if host(s['url']) == want]
if not hits:
    sys.exit(f'site-manager 裡沒有網域是 {want} 的網站')
if len(hits) > 1:
    sys.exit(f'{want} 對到 {len(hits)} 個網站，無法判斷是哪一個：' + '、'.join(s['name'] for s in hits))
s = hits[0]
c = s.get('sftp')
if not c:
    sys.exit(f"「{s['name']}」沒有填主機 IP（SFTP）。到 site-manager 的網站資料補上")
if not c.get('username'):
    sys.exit(f"「{s['name']}」沒有填 SFTP 帳號。到 site-manager 的網站資料補上")
for v in (c['host'], c['username']):
    if not re.fullmatch(r'[A-Za-z0-9._:@-]+', v):
        sys.exit(f'連線資訊含有不允許的字元：{v}')
common = ','.join(shared[h['provider']] for h in s['hosting'] if h.get('provider') in shared)
print(f"{c['host']}|{c.get('port') or 22}|{c['username']}|{common}|{s['name']}")
EOF
)"
IFS='|' read -r HOST PORT USER_NAME SHARED SITE_NAME <<< "$CONN"

# 先找這個網站專用的密碼，沒有再用主機商共用的
SITE_KEY="$(sftp_password_key "${DOMAIN#www.}")"
KEY=""
for k in "$SITE_KEY" ${SHARED//,/ }; do
  [[ "$k" =~ ^[A-Z0-9_]+$ ]] || continue
  if sftp_env_get "$k" >/dev/null; then KEY="$k"; break; fi
done
[[ -n "$KEY" ]] || {
  echo "找不到「$SITE_NAME」的 SFTP 密碼。請在專案的 .env.local 加一行：$SITE_KEY='密碼'${SHARED:+（或主機商共用的 $SHARED）}" >&2
  exit 1
}

echo "→ $SITE_NAME（$USER_NAME@$HOST:$PORT）" >&2
# -b 會自動開 BatchMode（停用密碼登入），所以先明確關掉；密碼由 sftp-askpass.sh 提供，不會卡住等輸入
printf '%s\n' "$CMDS" | tr ';' '\n' |
  SFTP_ASKPASS_KEY="$KEY" \
  SFTP_ENV_FILES="$(sftp_env_files)" \
  SSH_ASKPASS="$_SFTP_SCRIPTS/sftp-askpass.sh" \
  SSH_ASKPASS_REQUIRE=force \
  DISPLAY="${DISPLAY:-:0}" \
    sftp -o BatchMode=no -o PubkeyAuthentication=no \
      -o PreferredAuthentications=password,keyboard-interactive \
      -o NumberOfPasswordPrompts=1 -o ConnectTimeout=20 -o StrictHostKeyChecking=accept-new \
      -P "$PORT" -b - "$USER_NAME@$HOST"
