---
name: kinsta-site-ops
description: 檢查、除錯、備份、更新、清快取放在 Kinsta 上的客戶 WordPress 網站（SSH + WP-CLI）。當使用者提到某個客戶網站要「檢查、看看有什麼問題、掛了、變慢、白畫面、修正、更新外掛／核心／佈景、備份、還原、清快取」，或直接點名 Kinsta 上的網站（時時醫美、晶好購、無限創意、築苗園區…）時使用。也用於「列出 Kinsta 上有哪些網站」「新增一個 Kinsta 網站的連線」。
---

# Kinsta 網站維運

Kinsta 上的客戶 WordPress 網站。和 A2 最大的不同：

- **每個網站、每個環境（正式站／測試站）各有一組 SSH 連線**（不同的使用者、IP、埠號），
  不是一個帳號管全部。連線都記在 `~/.ssh/config`，別名是 `kinsta-<站名>`，測試站加 `-stg`。
- **沒有 Kinsta API key**（使用者是被授權的網站層級帳號，建不了 key）。所以 MyKinsta 後台的
  備份／還原點、正式站 ↔ 測試站推送、自動列出網站都做不到；遇到這些需求，請使用者自己到
  MyKinsta 操作。
- WordPress 固定在 `~/public`，日誌在 `~/logs`，`~/private` 在網站根目錄之外。

流程的重點和 A2 一樣：先弄清楚是哪個網站、哪個環境 → 唯讀檢查 → 要改動之前先備份並取得使用者同意。

腳本在這個 skill 的 `scripts/` 底下，用 Git Bash 執行（Bash 工具）。

## 1. 先找出網站的 SSH 別名

```bash
bash .claude/skills/kinsta-site-ops/scripts/kinsta-sites.sh            # 全部
bash .claude/skills/kinsta-site-ops/scripts/kinsta-sites.sh 時時醫美   # 篩選（名稱、網域、別名皆可）
```

輸出每列：`網站名稱 | 客戶 | 狀態 | 環境 | 網域 | SSH 別名 | WP 版本`。
它把 site-manager 的網站清單（`/api/agent/sites`）和 `~/.ssh/config` 裡的 `kinsta-*` 連線用網域對起來。

- `SSH 別名` 是 `-`：site-manager 記在 Kinsta，但還沒設定連線。照下面「新增網站連線」請使用者提供 SSH 指令。
- 網站名稱是 `(未登記)`：連得上、但 site-manager 沒有這個網域。可以操作，但提醒使用者補登記。
- `環境` 一定要看。同一個網站可能同時有正式站和測試站兩列，**動手前確認是哪一個**。
- 狀態是 `paused` / `closed` 的網站，除非使用者明講，不要去更新或修。

- `(只有 SFTP，不能跑指令)`：這個連線只能傳檔，見下面「只有 SFTP 的網站」。

之後的臨時指令一律透過包裝腳本（它會處理金鑰或密碼登入，不要直接打 `ssh`）：

```bash
bash .claude/skills/kinsta-site-ops/scripts/kinsta-ssh.sh kinsta-shishibeauty 'wp --path=$HOME/public <指令>'
```

### 新增網站連線

請使用者到 MyKinsta → 網站 → Info → SFTP/SSH，複製 SSH 指令（`ssh 使用者@IP -p 埠號`）貼過來。
密碼不需要：公鑰 `~/.ssh/id_ed25519_kinsta.pub` 已加在使用者的 MyKinsta 帳號（User Settings → SSH keys），所有網站通用。

在 `~/.ssh/config` 加一段，然後 `kinsta-ssh.sh <別名> 'hostname'` 測試：

```
Host kinsta-<站名>            # 測試站：kinsta-<站名>-stg
    HostName <IP>
    User <使用者>
    Port <埠號>
    IdentityFile ~/.ssh/id_ed25519_kinsta
    IdentitiesOnly yes
```

連不上時依序檢查：公鑰有沒有加到 MyKinsta、MyKinsta 的 SFTP/SSH 有沒有開 IP 白名單、
埠號是否變了（Kinsta 搬機或重建環境後 IP／埠號會變，要重新複製）。

### 只有 SFTP 的網站

有些網站對方只給 SFTP 帳號密碼，沒有把使用者加進 MyKinsta，金鑰登不進去，也**不能跑任何指令**
（`exec request failed on channel 0`）。目前是：無限創意正式站（`kinsta-williamwong5`）。

- 密碼放在專案 `.env.local`（git 忽略）：別名 `kinsta-<站名>` → `KINSTA_SSH_PASSWORD_<站名大寫，- 換成 _>`，
  值用單引號包起來。`~/.ssh/config` 那一段改成 `PreferredAuthentications password,keyboard-interactive`
  與 `PubkeyAuthentication no`，不寫 `IdentityFile`。
- 只能用 SFTP 看檔案、上傳、下載：

  ```bash
  bash .claude/skills/kinsta-site-ops/scripts/kinsta-sftp.sh kinsta-williamwong5 'ls -la public/wp-content/plugins'
  ```

- **健檢、備份、WP-CLI、清快取都做不到。** 這類需求先在該網站的測試站做（無限創意有 `kinsta-williamwong5-stg`），
  正式站的部分告訴使用者要他自己到後台操作，或請對方開放 SSH。
- 不要為了取得 shell 去動主機上的 `.ssh/authorized_keys`——對方刻意只給了 SFTP。
- 用 SFTP 覆蓋或刪除正式站檔案沒有備份可退：改之前先把原檔 `get` 下來，並取得使用者同意。
- 密碼不要印出來、不要貼進對話或寫進任何會進 git 的檔案。

## 2. 檢查（唯讀，不需要先問）

```bash
bash .claude/skills/kinsta-site-ops/scripts/kinsta-check.sh <SSH 別名>     # 例：kinsta-shishibeauty
```

一次跑完：環境（正式／測試）、對外 HTTP 狀態、核心版本與檔案完整性、可更新的核心／外掛／佈景、
資料庫大小、磁碟用量、PHP 版本、最近的錯誤日誌。

判讀時注意：

- `verify-checksums` 失敗不一定是被入侵，也可能是語系檔；列出是哪些檔案再判斷。
  出現不認得的 `.php` 檔在 `wp-includes`、`wp-admin` 才是警訊。
- Kinsta 的日誌每天輪替：`~/logs/error.log` 只有今天的，舊的是 `~/logs/error.log-<日期>-*`。
  今天是空的不代表沒問題，使用者說「昨天掛了」就去看昨天那一份。`access.log`、`cache-purge.log` 同理。
- must-use 外掛裡的 `kinsta-mu-plugins` 是 Kinsta 自己的，不要停用或刪除。
- 網站打不開時，先分辨是 DNS／CDN／PHP Fatal／資料庫連不上，再談修法。
  腳本裡帶 `--skip-plugins --skip-themes` 的指令還能跑、但網站白畫面，通常是外掛或佈景造成的。
- 改了東西但前台沒變 → 多半是 Kinsta 的頁面快取，見第 5 節。

回報時先講結論（正常／有什麼問題），再列證據。

## 3. 備份（會在主機上寫入檔案，但不動網站本身）

```bash
bash .claude/skills/kinsta-site-ops/scripts/kinsta-backup.sh <SSH 別名>            # 資料庫 + wp-content（不含快取與其他備份）
bash .claude/skills/kinsta-site-ops/scripts/kinsta-backup.sh <SSH 別名> --db-only  # 只備份資料庫，幾秒鐘
```

備份放在主機的 `~/private/backups/<時間>/`，在 `public` 之外，外部抓不到。
腳本結束會印出檔案路徑與大小，把這個路徑回報給使用者——之後還原要用。

- 這是**自己打包的備份**，不是 MyKinsta 的備份。Kinsta 本身每天有自動備份；
  做高風險改動（核心大版本、大量外掛更新）前，另外請使用者到 MyKinsta → Backups 手動點一次，還原比較完整。
- 使用者說「備份 X」→ 做完整備份。
- 自己要改動網站之前 → 至少 `--db-only`；會動到檔案（更新外掛、核心、佈景）就做完整備份。
- 備份算在 Kinsta 方案的磁碟用量裡。完整備份前看一下 `wp-content` 多大，超過 2GB 先跟使用者說。
- 舊備份不要自己刪。要清理時列出來讓使用者決定。
- `~/plugin-backups`、`~/private` 底下既有的其他資料夾是別人或別的工具留下的，不要動。

還原（**一定要先問**）：

```bash
bash .claude/skills/kinsta-site-ops/scripts/kinsta-ssh.sh <別名> 'zcat ~/private/backups/<時間>/db.sql.gz | wp --path=$HOME/public db import -'
bash .claude/skills/kinsta-site-ops/scripts/kinsta-ssh.sh <別名> 'tar -xzf ~/private/backups/<時間>/wp-content.tar.gz -C $HOME/public'
```

## 4. 更新與修正（先備份、先問）

**有測試站的網站，先在測試站做**（`kinsta-sites.sh` 有列出 `測試站` 的那些）。測試站沒問題，
再對正式站重做同樣的步驟——沒有 API key，不能用「推送到正式站」。沒有測試站的就只能直接動正式站，更要照順序：

1. 跟使用者說清楚要改什麼（哪個網站、哪個環境、哪些外掛從幾版到幾版），**等他同意**。
   「更新時時醫美的外掛」這種明確指令本身就是同意，不用再問一次；
   但檢查時發現「順便可以更新」的東西不算，要另外問。
2. 備份（上一節）。
3. 記下改動前的狀態：`curl` 首頁的 HTTP 狀態碼。
4. 一次改一件事。外掛一個一個更新，不要 `--all` 一次全上——出事時才知道是誰。
5. 每改一件就驗證：首頁狀態碼、`wp plugin list` 沒有錯誤、錯誤日誌沒有新的 Fatal。
6. 壞了就立刻退回（外掛：`wp plugin update <slug> --version=<舊版>` 或從備份還原），再回報。
7. 全部做完清一次快取（第 5 節），再驗證一次前台。

常用指令（都帶 `--path=$HOME/public`）：

```bash
wp plugin update <slug>
wp theme update <slug>
wp core update --minor                    # 小版本
wp core update && wp core update-db       # 大版本：風險較高，先看外掛相容性
wp plugin deactivate <slug>               # 懷疑某外掛造成問題時
wp rewrite flush
```

核心大版本升級不要順手做。落後很多版的網站，外掛和 PHP 相容性要一起評估，提出計畫讓使用者決定。
PHP 版本只能在 MyKinsta 後台改，SSH 改不了。

## 5. 清快取

Kinsta 有自己的整頁快取與 CDN，`wp cache flush` 只清物件快取，清不到它們。

```bash
bash .claude/skills/kinsta-site-ops/scripts/kinsta-ssh.sh <別名> 'wp --path=$HOME/public kinsta cache purge --all'    # 整頁 + Edge + CDN + 物件快取
bash .claude/skills/kinsta-site-ops/scripts/kinsta-ssh.sh <別名> 'wp --path=$HOME/public kinsta cache purge --site'   # 只清整頁與 Edge 快取（最常用）
bash .claude/skills/kinsta-site-ops/scripts/kinsta-ssh.sh <別名> 'wp --path=$HOME/public kinsta cache purge --cdn'    # 只清 CDN（改了圖片、CSS、JS）
```

清快取不會弄壞網站，但清完第一批訪客會比較慢。使用者說「清快取」或自己剛改完東西時可以直接做；
流量大的正式站在尖峰時段先提醒一聲。

## 不要做的事

- 不要 `wp db reset`、`wp db drop`、`wp search-replace`（未先 `--dry-run` 並取得同意）、`rm -rf`。
- 不要改 `wp-config.php` 裡的資料庫設定或金鑰。
- 不要把資料庫匯出檔、`wp-config.php` 的內容、使用者資料表貼進對話。
- 不要停用或刪除 `kinsta-mu-plugins`。
- 不要裝 Kinsta 禁用的外掛（多數快取外掛、備份外掛）；使用者要求時先說明 Kinsta 會擋。
- 一個任務只動使用者點名的那個網站、那個環境。
- 這把 SSH 金鑰（`~/.ssh/id_ed25519_kinsta`）只用在 Kinsta，不要複製到任何地方。

## 專案設定的硬性限制

`.claude/settings.json` 與 `.claude/hooks/a2-guard.mjs` 會由程式強制執行以下規則，與上面的文字規則無關：

- `kinsta-sites.sh`、`kinsta-check.sh` 自動放行。
- 任何連到 Kinsta 的 `ssh` / `scp` / `sftp` / `rsync`，以及 `kinsta-ssh.sh`、`kinsta-sftp.sh`、`kinsta-backup.sh`，每次都要使用者確認。
- 連到 Kinsta 的指令含 `rm -r`、`wp db reset|drop|clean`、沒有 `--dry-run` 的 `search-replace`、SQL `DROP` / `TRUNCATE`、`find -delete`、覆寫 `wp-config.php` 時直接被拒絕。

hook 靠指令裡的 `kinsta` 字樣辨認目標，所以**一律用 `kinsta-*` 別名連線，不要直接打 `使用者@IP -p 埠號`**。

被拒絕時不要換個寫法再試（包進腳本、改用 IP、拆成多個指令都算繞過）。
向使用者說明想做什麼與原因，由使用者決定是否自己到主機上執行。

## 範圍

只涵蓋 Kinsta。A2 的網站用 `a2-site-ops`；路可等只能用 SFTP 的網站用 `sftp-site-ops`。
