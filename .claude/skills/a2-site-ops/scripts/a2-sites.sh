#!/usr/bin/env bash
# 列出 A2 上的 WordPress 網站：site-manager 的清單 × 主機上實際的安裝，以網域對照。
#   a2-sites.sh [篩選字串]
# 輸出：網站名稱 | 客戶 | 狀態 | 網域 | 路徑（相對於主機家目錄） | WP 版本
set -euo pipefail

FILTER="${1:-}"
API="${SITE_MANAGER_URL:-https://site-manager.ren-codes.com}/api/agent/sites"

# 專案根目錄 = 這支腳本往上四層（.claude/skills/a2-site-ops/scripts）
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
TOKEN="${SITE_MANAGER_AGENT_TOKEN:-}"
if [[ -z "$TOKEN" && -f "$ROOT/.env.local" ]]; then
  TOKEN="$(grep -E '^SITE_MANAGER_AGENT_TOKEN=' "$ROOT/.env.local" | head -1 | cut -d= -f2- | tr -d '"'"'"'\r ')"
fi
# 在 git worktree 裡執行時（Orca 每個工作區是一個 worktree），.env.local 不會跟過來，
# 改讀主要工作目錄的那一份
if [[ -z "$TOKEN" ]]; then
  COMMON="$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  MAIN="${COMMON%/.git}"
  if [[ -n "$COMMON" && -f "$MAIN/.env.local" ]]; then
    TOKEN="$(grep -E '^SITE_MANAGER_AGENT_TOKEN=' "$MAIN/.env.local" | head -1 | cut -d= -f2- | tr -d '"'"'"'\r ')"
  fi
fi
[[ -n "$TOKEN" ]] || { echo "找不到 SITE_MANAGER_AGENT_TOKEN（環境變數或 $ROOT/.env.local）" >&2; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

code="$(curl -sS --max-time 30 -o "$TMP/sites.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$API")"
[[ "$code" == "200" ]] || { echo "site-manager API 回應 HTTP $code（401 = 權杖失效，到設定頁重新產生）" >&2; exit 1; }

# 主機上所有 WordPress：路徑 | siteurl | 版本
ssh -o BatchMode=yes -o ConnectTimeout=20 a2 '
  for c in $(find ~ -maxdepth 4 -name wp-config.php -not -path "*/backups/*" 2>/dev/null | sort); do
    d=$(dirname "$c")
    u=$(wp --path="$d" --skip-plugins --skip-themes option get siteurl 2>/dev/null | tail -1)
    v=$(wp --path="$d" --skip-plugins --skip-themes core version 2>/dev/null | tail -1)
    echo "${d#$HOME/}|${u:-ERR}|${v:-?}"
  done' > "$TMP/installs.txt"

PY="$(command -v python3 || command -v python)"
PYTHONIOENCODING=utf-8 "$PY" - "$TMP/sites.json" "$TMP/installs.txt" "$FILTER" <<'EOF'
import json, re, sys
from urllib.parse import urlparse

sites = json.load(open(sys.argv[1], encoding='utf-8'))['sites']
flt = sys.argv[3].lower()

def split(u):
    """網址 → (網域, 路徑)。同一個網域底下可能有多個安裝（根目錄與子資料夾）"""
    if not u: return ('', '')
    p = urlparse(u if '//' in u else '//' + u)
    return (re.sub(r'^www\.', '', p.netloc.lower()), p.path.strip('/').lower())

def host(u):
    return split(u)[0]

installs = {}  # 網域 → [(路徑, 版本, 網址中的子路徑)]
for line in open(sys.argv[2], encoding='utf-8'):
    p = line.rstrip('\n').split('|')
    if len(p) == 3 and p[1].startswith('http'):
        h, sub = split(p[1])
        installs.setdefault(h, []).append((p[0], p[2], sub))

rows, matched = [], set()
for s in sites:
    h = host(s['url'])
    on_a2 = any((x['provider'] or '').upper() == 'A2' for x in s['hosting'])
    if h in installs:
        # 子路徑也相同的才算同一個網站；都不相同時全部列出，由人判斷
        want = split(s['url'])[1]
        exact = [i for i in installs[h] if i[2] == want]
        for i in exact or installs[h]:
            matched.add((h, i[0]))
            rows.append((s['name'], s['client'], s['status'], h + ('/' + i[2] if i[2] else ''), i[0], i[1]))
    elif on_a2:
        rows.append((s['name'], s['client'], s['status'], h, '-', '-'))
for h, items in installs.items():
    for path, ver, sub in items:
        if (h, path) not in matched:
            rows.append(('(未登記)', '-', '-', h + ('/' + sub if sub else ''), path, ver))

for r in sorted(rows, key=lambda r: (r[0] == '(未登記)', r[4])):
    line = ' | '.join(r)
    if not flt or flt in line.lower():
        print(line)
EOF
