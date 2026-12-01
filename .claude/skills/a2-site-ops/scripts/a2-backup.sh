#!/usr/bin/env bash
# 備份一個 A2 上的 WordPress 網站到主機的 ~/backups/<站名>/<時間>/（public_html 之外）。
#   a2-backup.sh <路徑> [--db-only]
# 預設：資料庫 + wp-content（不含快取與外掛自己產生的備份）。
set -euo pipefail

REL="${1:?用法：a2-backup.sh <路徑> [--db-only]}"
MODE="${2:-full}"
[[ "$REL" =~ ^[A-Za-z0-9._/-]+$ && "$REL" != *..* ]] || { echo "路徑格式不正確：$REL" >&2; exit 2; }
[[ "$MODE" == "full" || "$MODE" == "--db-only" ]] || { echo "未知參數：$MODE" >&2; exit 2; }

ssh -o BatchMode=yes -o ConnectTimeout=20 a2 "REL='$REL' MODE='$MODE' bash -s" <<'REMOTE'
set -euo pipefail
D="$HOME/$REL"
[ -f "$D/wp-config.php" ] || { echo "找不到 $D/wp-config.php"; exit 1; }

NAME="$(basename "$REL")"
[ "$NAME" = "public_html" ] && NAME="public_html-root"
DEST="$HOME/backups/$NAME/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$DEST"
chmod 700 "$HOME/backups" "$DEST"

S="wp --path=$D --skip-plugins --skip-themes"
echo "網站：$($S option get siteurl 2>/dev/null | tail -1)（WordPress $($S core version 2>/dev/null | tail -1)）"

echo "匯出資料庫…"
$S db export - --single-transaction --quick 2>"$DEST/db.err" | gzip > "$DEST/db.sql.gz"
# 匯出失敗時 gzip 仍會產生一個很小的空檔，所以要檢查內容。
# 讀完整個檔案再數（不用 head / grep -q：提早關閉管線會讓 pipefail 誤判成失敗）
TABLES=$(zcat "$DEST/db.sql.gz" | grep -c 'CREATE TABLE' || true)
if [ "${TABLES:-0}" -lt 1 ]; then
  echo "資料庫匯出失敗："; cat "$DEST/db.err"; rm -rf "$DEST"; exit 1
fi
rm -f "$DEST/db.err"
echo "資料庫：$TABLES 個資料表"

if [ "$MODE" != "--db-only" ]; then
  echo "打包 wp-content（$(du -sh "$D/wp-content" | cut -f1)，排除快取與其他備份）…"
  tar -czf "$DEST/wp-content.tar.gz" -C "$D" \
    --exclude='wp-content/cache' \
    --exclude='wp-content/uploads/cache' \
    --exclude='wp-content/updraft' \
    --exclude='wp-content/ai1wm-backups' \
    --exclude='wp-content/backups*' \
    --exclude='wp-content/wflogs' \
    --exclude='wp-content/upgrade' \
    wp-content
  tar -tzf "$DEST/wp-content.tar.gz" >/dev/null   # 確認壓縮檔讀得回來
  cp -p "$D/wp-config.php" "$DEST/wp-config.php"
  chmod 600 "$DEST/wp-config.php"
fi

echo
echo "備份完成：~/${DEST#$HOME/}"
ls -lh "$DEST" | tail -n +2 | awk '{print "  " $5 "\t" $9}'
echo "帳號剩餘空間參考：$(du -sh "$HOME/backups" | cut -f1) 用於備份"
REMOTE
