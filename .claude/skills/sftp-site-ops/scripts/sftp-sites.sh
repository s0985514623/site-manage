#!/usr/bin/env bash
# 列出 site-manager 裡有填 SFTP 連線資訊的網站（只能用 SFTP 維護的主機，例如路可）。不會連到任何網站主機。
#   sftp-sites.sh [篩選字串]
# 輸出：網站名稱 | 客戶 | 狀態 | 主機商 | 網域 | 帳號@IP:埠號 | 密碼
#   密碼欄：「已設定」「已設定（主機商共用 …）」或「未設定（要加的變數名）」。密碼本身不會印出來。
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/sftp-lib.sh"

FILTER="${1:-}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

sftp_fetch_sites "$TMP/sites.json"

# 目前有設定密碼的變數名（只取名稱，不取值）
{
  env | grep -oE '^[A-Z0-9_]*SFTP_PASSWORD[A-Z0-9_]*=.' | cut -d= -f1 || true
  while IFS= read -r f; do
    [[ -f "$f" ]] && { grep -oE '^[A-Z0-9_]*SFTP_PASSWORD[A-Z0-9_]*=.' "$f" | cut -d= -f1 || true; }
  done < <(sftp_env_files)
} | sort -u > "$TMP/keys.txt"

PYTHONIOENCODING=utf-8 "$(sftp_python)" - "$TMP/sites.json" "$TMP/keys.txt" "$FILTER" <<'EOF'
import json, os, re, sys
from urllib.parse import urlparse

sites = json.load(open(sys.argv[1], encoding='utf-8'))['sites']
keys = set(open(sys.argv[2], encoding='utf-8').read().split())
shared = dict(x.split('=', 1) for x in os.environ.get('SFTP_SHARED_KEYS', '').split(',') if '=' in x)
flt = sys.argv[3].lower()

def host(u):
    if not u: return ''
    p = urlparse(u if '//' in u else '//' + u)
    return re.sub(r'^www\.', '', p.netloc.lower())

if sites and not any('sftp' in s for s in sites):
    print('site-manager 的 API 還沒有 sftp 欄位（新版尚未部署）。部署並執行 migration 後再試。', file=sys.stderr)
    sys.exit(1)

n = 0
for s in sorted(sites, key=lambda s: s['name']):
    c = s.get('sftp')
    if not c: continue
    dom = host(s['url'])
    key = 'SFTP_PASSWORD_' + re.sub(r'[^A-Z0-9]', '_', dom.upper()) if dom else ''
    names = sorted({h['provider'] for h in s['hosting'] if h.get('provider')})
    common = next((shared[p] for p in names if shared.get(p) in keys), None)
    if key in keys: pw = '已設定'
    elif common: pw = f'已設定（主機商共用 {common}）'
    elif key: pw = f'未設定（{key}）'
    else: pw = '網站沒填網址，無法對應密碼'
    conn = f"{c.get('username') or '?'}@{c['host']}:{c.get('port') or 22}"
    providers = '、'.join(names) or '-'
    line = ' | '.join([s['name'], s['client'], s['status'], providers, dom or '-', conn, pw])
    if not flt or flt in line.lower():
        print(line); n += 1
if n == 0:
    print('沒有符合的網站。網站要先在 site-manager 的「網站資料」填主機 IP（SFTP）才會出現在這裡。', file=sys.stderr)
EOF
