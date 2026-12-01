#!/usr/bin/env bash
# 列出 Kinsta 上的 WordPress 網站：site-manager 的清單 × ~/.ssh/config 裡的 kinsta-* 連線。
#   kinsta-sites.sh [篩選字串]
# 輸出：網站名稱 | 客戶 | 狀態 | 環境 | 網域 | SSH 別名 | WP 版本
#
# Kinsta 每個網站、每個環境（正式站／測試站）各有一組 SSH 連線，沒有 API key 時無法自動探索，
# 所以「能連的網站」就是 ~/.ssh/config 裡 Host kinsta-* 的那些。
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/kinsta-lib.sh"

FILTER="${1:-}"
API="${SITE_MANAGER_URL:-https://site-manager.ren-codes.com}/api/agent/sites"
SSH_CONFIG="${KINSTA_SSH_CONFIG:-$HOME/.ssh/config}"

TOKEN="$(kinsta_env_get SITE_MANAGER_AGENT_TOKEN || true)"
[[ -n "$TOKEN" ]] || { echo "找不到 SITE_MANAGER_AGENT_TOKEN（環境變數或專案的 .env.local）" >&2; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

code="$(curl -sS --max-time 30 -o "$TMP/sites.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$API")"
[[ "$code" == "200" ]] || { echo "site-manager API 回應 HTTP $code（401 = 權杖失效，到設定頁重新產生）" >&2; exit 1; }

# ~/.ssh/config 裡所有 kinsta-* 別名
ALIASES=()
if [[ -f "$SSH_CONFIG" ]]; then
  while read -r a; do ALIASES+=("$a"); done < <(
    awk 'tolower($1)=="host" { for (i=2; i<=NF; i++) if ($i ~ /^kinsta-[A-Za-z0-9-]+$/) print $i }' "$SSH_CONFIG" | tr -d '\r' | sort -u
  )
fi

# 每個連線：別名 | siteurl | 版本 | 主機名稱（含 live 的是正式站）
# 只有 SFTP 帳密的連線跑不了指令，查不到網址，記成 SFTP
: > "$TMP/installs.txt"
for a in "${ALIASES[@]}"; do
  out="$(kssh "$a" '
    S="wp --path=$HOME/public --skip-plugins --skip-themes"
    u=$($S option get siteurl 2>/dev/null | tail -1)
    v=$($S core version 2>/dev/null | tail -1)
    echo "${u:-ERR}|${v:-?}|$(hostname)"' </dev/null 2>"$TMP/err.txt" | tail -1 || true)"
  if [[ -z "$out" ]]; then
    # 登入成功但主機不給跑指令 = 只開放 SFTP 的帳號
    if grep -q 'exec request failed' "$TMP/err.txt"; then out="SFTP|-|-"; else out="FAIL|-|-"; fi
  fi
  echo "$a|$out" >> "$TMP/installs.txt"
done

PY="$(command -v python3 || command -v python)"
PYTHONIOENCODING=utf-8 "$PY" - "$TMP/sites.json" "$TMP/installs.txt" "$FILTER" <<'EOF'
import json, re, sys
from urllib.parse import urlparse

sites = json.load(open(sys.argv[1], encoding='utf-8'))['sites']
flt = sys.argv[3].lower()

def host(u):
    if not u: return ''
    p = urlparse(u if '//' in u else '//' + u)
    return re.sub(r'^www\.', '', p.netloc.lower())

conns = []  # (別名, 網域, 版本, 環境)
for line in open(sys.argv[2], encoding='utf-8'):
    p = line.rstrip('\n').split('|')
    if len(p) != 4: continue
    alias, url, ver, hostname = p
    if not url.startswith('http'):
        label = {'SFTP': '(只有 SFTP，不能跑指令)', 'FAIL': '(連線失敗)'}.get(url, '(讀不到網址)')
        conns.append((alias, label, ver, '?'))
        continue
    env = '正式站' if '-live-' in hostname or hostname.endswith('-live') else '測試站'
    conns.append((alias, host(url), ver, env))

rows, matched = [], set()
for s in sites:
    on_kinsta = any((x['provider'] or '').lower() == 'kinsta' for x in s['hosting'])
    domains = {host(s['url']), host(s.get('stagingUrl'))} - {''}
    mine = [c for c in conns if c[1] in domains]
    for alias, dom, ver, env in mine:
        matched.add(alias)
        rows.append((s['name'], s['client'], s['status'], env, dom, alias, ver))
    if on_kinsta and not any(c[3] == '正式站' for c in mine):
        rows.append((s['name'], s['client'], s['status'], '正式站', host(s['url']), '-', '-'))
for alias, dom, ver, env in conns:
    if alias not in matched:
        rows.append(('(未登記)' if env != '?' else '(未對應)', '-', '-', env, dom, alias, ver))

for r in sorted(rows, key=lambda r: (r[0].startswith('(未'), r[5] == '-', r[0], r[3])):
    line = ' | '.join(r)
    if not flt or flt in line.lower():
        print(line)
EOF
