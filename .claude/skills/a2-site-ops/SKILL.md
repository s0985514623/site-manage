---
name: a2-site-ops
description: 檢查、除錯、備份、更新放在 A2 共享主機上的客戶 WordPress 網站（SSH + WP-CLI）。當使用者提到某個客戶網站要「檢查、看看有什麼問題、掛了、變慢、白畫面、修正、更新外掛／核心／佈景、備份、還原」，或直接點名 A2 上的網站（珍世茶、羽棧、九如基金會、Sonax…）時使用。也用於「列出 A2 上有哪些網站」「哪些網站 WordPress 版本落後」。
---

# A2 網站維運

A2 共享主機上有十幾個客戶的 WordPress 網站，全部在同一個 cPanel 帳號底下，
用 `ssh a2` 連線、WP-CLI 操作。這些是**正式站，而且沒有測試站**，所以流程的重點是：
先弄清楚是哪個網站 → 唯讀檢查 → 要改動之前先備份並取得使用者同意。

腳本在這個 skill 的 `scripts/` 底下，用 Git Bash 執行（Bash 工具）。

## 1. 先找出網站的路徑

不要猜路徑。網站名稱（中文）對應到主機上的資料夾要查：

```bash
bash .claude/skills/a2-site-ops/scripts/a2-sites.sh          # 全部
bash .claude/skills/a2-site-ops/scripts/a2-sites.sh 珍世茶   # 篩選（名稱、網域、路徑皆可）
```

輸出每列：`網站名稱 | 客戶 | 狀態 | 網域 | 路徑 | WP 版本`。
它把 site-manager 的網站清單（`/api/agent/sites`，權杖讀自專案根目錄的
`.env.local`）和主機上實際的 WordPress 安裝用網域對起來。

- `路徑` 是 `-` ：site-manager 記在 A2，但主機上找不到。停下來問使用者。
- 網站名稱是 `(未登記)`：主機上有、site-manager 沒有。可以操作，但提醒使用者補登記。
- 同一個網域對到多個安裝（例如根目錄和子資料夾）時會全部列出。**先跟使用者確認是哪一個再動手。**
- 狀態是 `paused` / `closed` 的網站，除非使用者明講，不要去更新或修。

之後的指令都帶 `--path=<路徑>`：

```bash
ssh a2 'wp --path=$HOME/jschatw <指令>'
```

## 2. 檢查（唯讀，不需要先問）

```bash
bash .claude/skills/a2-site-ops/scripts/a2-check.sh <路徑>     # 例：jschatw 或 public_html/ky/sonax
```

一次跑完：對外 HTTP 狀態、核心版本與檔案完整性、可更新的核心／外掛／佈景、
資料庫大小、磁碟用量、PHP 版本、最近的錯誤日誌。

判讀時注意：

- `verify-checksums` 失敗不一定是被入侵，也可能是語系檔或主機商改過的檔案；
  列出是哪些檔案，再判斷。出現不認得的 `.php` 檔在 `wp-includes`、`wp-admin` 才是警訊。
- 錯誤日誌要看時間。幾個月前的 Fatal 和剛剛發生的是兩回事。
- 網站打不開時，先分辨是 DNS／主機／PHP Fatal／資料庫連不上，再談修法。
  腳本裡帶 `--skip-plugins --skip-themes` 的指令還能跑、但網站白畫面，通常是外掛或佈景造成的。

回報時先講結論（正常／有什麼問題），再列證據。

## 3. 備份（會在主機上寫入檔案，但不動網站本身）

```bash
bash .claude/skills/a2-site-ops/scripts/a2-backup.sh <路徑>            # 資料庫 + wp-content（不含快取與其他備份）
bash .claude/skills/a2-site-ops/scripts/a2-backup.sh <路徑> --db-only  # 只備份資料庫，幾秒鐘
```

備份放在主機的 `~/backups/<站名>/<時間>/`，在 `public_html` 之外，外部抓不到。
腳本結束會印出檔案路徑與大小，把這個路徑回報給使用者——之後還原要用。

- 使用者說「備份 X」→ 做完整備份。
- 自己要改動網站之前 → 至少 `--db-only`；會動到檔案（更新外掛、核心、佈景）就做完整備份。
- 主機磁碟是共用的。完整備份前看一下 `wp-content` 多大，超過 2GB 先跟使用者說。
- 舊備份不要自己刪。要清理時列出來讓使用者決定。

還原（**一定要先問**）：

```bash
ssh a2 'wp --path=$HOME/<路徑> db import ~/backups/<站名>/<時間>/db.sql.gz'   # 先 gunzip 或用 zcat | wp db import -
ssh a2 'tar -xzf ~/backups/<站名>/<時間>/wp-content.tar.gz -C $HOME/<路徑>'
```

## 4. 更新與修正（會改動正式站：先備份、先問）

沒有測試站，所以每一次改動都照這個順序：

1. 跟使用者說清楚要改什麼（哪個網站、哪些外掛從幾版到幾版），**等他同意**。
   「更新九如基金會的外掛」這種明確指令本身就是同意，不用再問一次；
   但檢查時發現「順便可以更新」的東西不算，要另外問。
2. 備份（上一節）。
3. 記下改動前的狀態：`curl` 首頁的 HTTP 狀態碼。
4. 一次改一件事。外掛一個一個更新，不要 `--all` 一次全上——出事時才知道是誰。
5. 每改一件就驗證：首頁狀態碼、`wp plugin list` 沒有錯誤、錯誤日誌沒有新的 Fatal。
6. 壞了就立刻退回（外掛：`wp plugin update <slug> --version=<舊版>` 或從備份還原），再回報。

常用指令：

```bash
wp --path=… plugin update <slug>
wp --path=… theme update <slug>
wp --path=… core update --minor          # 小版本
wp --path=… core update && wp --path=… core update-db   # 大版本：風險較高，先看外掛相容性
wp --path=… plugin deactivate <slug>     # 懷疑某外掛造成問題時
wp --path=… cache flush
wp --path=… rewrite flush
```

核心大版本升級（例如 6.1 → 7.x）不要順手做。落後很多版的網站，外掛和 PHP 相容性
要一起評估，提出計畫讓使用者決定。

## 不要做的事

- 不要 `wp db reset`、`wp db drop`、`wp search-replace`（未先 `--dry-run` 並取得同意）、`rm -rf`。
- 不要改 `wp-config.php` 裡的資料庫設定或金鑰。
- 不要把資料庫匯出檔、`wp-config.php` 的內容、使用者資料表貼進對話。
- 不要碰別的網站的資料夾。一個任務只動使用者點名的那個網站。
- 這把 SSH 金鑰（`~/.ssh/a2_hosting`）只用在 A2，不要複製到任何地方。

## 專案設定的硬性限制

`.claude/settings.json` 與 `.claude/hooks/a2-guard.mjs` 會由程式強制執行以下規則，與上面的文字規則無關：

- `a2-sites.sh`、`a2-check.sh` 自動放行。
- 任何連到 A2 的 `ssh` / `scp` / `sftp` / `rsync`，以及 `a2-backup.sh`，每次都要使用者確認。
- 連到 A2 的指令含 `rm -r`、`wp db reset|drop|clean`、沒有 `--dry-run` 的 `search-replace`、SQL `DROP` / `TRUNCATE`、`find -delete`、覆寫 `wp-config.php` 時直接被拒絕。

被拒絕時不要換個寫法再試（包進腳本、改用別名、拆成多個指令都算繞過）。
向使用者說明想做什麼與原因，由使用者決定是否自己到主機上執行。

## 範圍

只涵蓋 A2。Kinsta 的網站用 `kinsta-site-ops`；路可等只能用 SFTP 的網站用 `sftp-site-ops`。
不要試著用 A2 的方式去連。
