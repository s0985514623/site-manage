#!/usr/bin/env bash
# 唯讀健檢一個 A2 上的 WordPress 網站。不會改動任何東西。
#   a2-check.sh <路徑>     路徑相對於主機家目錄，例：jschatw、public_html/ky/sonax
set -euo pipefail

REL="${1:?用法：a2-check.sh <路徑>（先用 a2-sites.sh 查）}"
[[ "$REL" =~ ^[A-Za-z0-9._/-]+$ && "$REL" != *..* ]] || { echo "路徑格式不正確：$REL" >&2; exit 2; }

ssh -o BatchMode=yes -o ConnectTimeout=20 a2 "REL='$REL' bash -s" <<'REMOTE'
set -u
D="$HOME/$REL"
[ -f "$D/wp-config.php" ] || { echo "找不到 $D/wp-config.php"; exit 1; }
W="wp --path=$D"
S="$W --skip-plugins --skip-themes"

sec() { echo; echo "== $1 =="; }

sec "網站"
URL=$($S option get siteurl 2>/dev/null | tail -1)
echo "路徑：~/$REL"
echo "網址：$URL"
echo "首頁 HTTP：$(curl -s -o /dev/null -L --max-time 20 -w '%{http_code}（%{time_total}s，最終網址 %{url_effective}）' "$URL" 2>/dev/null || echo 連線失敗)"

sec "版本"
echo "WordPress：$($S core version 2>/dev/null | tail -1)"
echo "PHP（CLI）：$(php -r 'echo PHP_VERSION;' 2>/dev/null)"
$S core check-update --format=table 2>/dev/null | tail -n +1 | head -5

sec "核心檔案完整性"
$S core verify-checksums 2>&1 | tail -15

sec "外掛（可更新 / 停用中）"
$S plugin list --fields=name,status,version,update_version --format=table 2>/dev/null | awk 'NR<=3 || /available|inactive|must-use/ || $0 ~ /^\+/' | head -60
echo "外掛總數：$($S plugin list --format=count 2>/dev/null)，可更新：$($S plugin list --update=available --format=count 2>/dev/null)"

sec "佈景"
$S theme list --fields=name,status,version,update_version --format=table 2>/dev/null | head -15

sec "載入外掛後 WP-CLI 是否正常"
if $W eval 'echo "ok";' >/dev/null 2>/tmp/a2check.$$; then echo "正常"; else echo "失敗："; tail -5 /tmp/a2check.$$; fi
rm -f /tmp/a2check.$$

sec "資料庫"
$S db size --human-readable 2>&1 | tail -2
$S db check 2>&1 | grep -v -E 'OK$' | tail -8

sec "磁碟"
du -sh "$D" 2>/dev/null
du -sh "$D/wp-content/uploads" "$D/wp-content/plugins" "$D/wp-content/themes" 2>/dev/null

sec "錯誤日誌（最近 5000 行裡的 Fatal / Warning / Error，注意時間）"
found=0
for f in "$D/error_log" "$D/wp-content/debug.log" "$D/wp-admin/error_log"; do
  if [ -s "$f" ]; then
    found=1
    echo "--- ${f#$HOME/}（$(du -h "$f" | cut -f1)，最後修改 $(date -r "$f" '+%Y-%m-%d %H:%M')）"
    # Deprecated 與 Notice 通常是雜訊，會把真正的錯誤洗掉，所以先濾掉再看
    recent=$(tail -n 5000 "$f")
    echo "    最近 5000 行：Fatal $(echo "$recent" | grep -c -i 'fatal error')、Warning $(echo "$recent" | grep -c 'PHP Warning')、Deprecated/Notice $(echo "$recent" | grep -c -E 'PHP (Deprecated|Notice)')"
    echo "$recent" | grep -v -E 'PHP (Deprecated|Notice)' | grep -v -E '^[[:space:]]*$' | tail -12 | cut -c1-400
    # 正式站的 debug.log 放在 wp-content 底下，預設外部抓得到，而且會無限長大
    case "$f" in */wp-content/debug.log) echo "    ※ WP_DEBUG_LOG 在正式站開著：檔案會一直長大，且可能被外部讀取" ;; esac
  fi
done
[ "$found" = 1 ] || echo "沒有錯誤日誌"
REMOTE
