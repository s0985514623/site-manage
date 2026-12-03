---
name: sftp-site-ops
description: 維護只能用 SFTP 連線的客戶網站（路可主機，以及其他只給 SFTP 帳密的網站）：看檔案、下載、上傳、改檔。當使用者點名路可上的網站，或要對「只有 SFTP」的網站「看檔案、抓 log、改 wp-config／.htaccess、上傳外掛或佈景、換檔案、下載備份」時使用。也用於「列出路可／SFTP 的網站」「新增一個路可網站的連線」。
---

# 只有 SFTP 的網站

路可主機上的客戶網站只開放 SFTP：**能看檔案、上傳、下載，不能跑任何指令**。
沒有 WP-CLI、沒有資料庫存取、沒有 shell。每個網站的 IP 不一定相同。

- 連線資訊（主機 IP、埠號、帳號）記在 site-manager 的網站資料，由 `/api/agent/sites` 的 `sftp` 欄位提供。
- 密碼不在 site-manager，放在專案 `.env.local`（git 忽略），腳本依序找：
  1. 該網站專用：`SFTP_PASSWORD_<網域大寫，非英數換成 _>`，例：`example.com.tw` → `SFTP_PASSWORD_EXAMPLE_COM_TW='…'`。
  2. 主機商共用：路可的網站統一用 `LUKE_SERVICE_SFTP_PASSWORD`（使用者把路可各站設成同一組密碼）。
     所以路可的新網站通常不用再加密碼；只有某一站密碼不同時才加第 1 種。
     對照表在 `scripts/sftp-lib.sh` 的 `SFTP_SHARED_KEYS`，靠 site-manager 的主機商名稱（`路可`）比對。
- 這些都是**正式站，而且沒有測試站**；用 SFTP 覆蓋或刪除的檔案主機上沒有還原點。

腳本在這個 skill 的 `scripts/` 底下，用 Git Bash 執行（Bash 工具）。

## 1. 先找出網站

```bash
bash .claude/skills/sftp-site-ops/scripts/sftp-sites.sh          # 全部
bash .claude/skills/sftp-site-ops/scripts/sftp-sites.sh 路可     # 篩選（名稱、客戶、主機商、網域皆可）
```

輸出每列：`網站名稱 | 客戶 | 狀態 | 主機商 | 網域 | 帳號@IP:埠號 | 密碼`。這支腳本只查 site-manager，不會連到網站主機。

- 網站不在清單裡：site-manager 的網站資料還沒填「主機 IP（SFTP）」。請使用者補上（見下面「新增網站連線」）。
- 密碼欄是 `已設定（主機商共用 …）`：用的是主機商共用密碼，可以直接連。
- 密碼欄是 `未設定（SFTP_PASSWORD_…）`：請使用者把密碼加到 `.env.local`，變數名就是括號裡那個。
  路可的網站出現未設定，多半是 site-manager 上這個網站的主機服務項目沒有把主機商填成「路可」。
- 帳號顯示 `?`：site-manager 沒填 SFTP 帳號，連不了。
- 訊息說 API 還沒有 `sftp` 欄位：site-manager 新版尚未部署，請使用者部署並執行 migration。
- 狀態是 `paused` / `closed` 的網站，除非使用者明講，不要去動。

### 新增網站連線

1. 使用者到 site-manager → 該網站 →「網站資料」，填「主機 IP（SFTP）」「SFTP 埠號」「SFTP 帳號」。
   網站的「網址」也要有，腳本靠網域對應密碼。
2. 路可的網站用共用密碼，這一步跳過。其他主機商、或密碼不同的網站：
   使用者在 `D:\Dev\site-support\.env.local` 加一行密碼（變數名用 `sftp-sites.sh` 印出來的）。
   **請使用者自己貼進檔案，不要請他把密碼貼在對話裡**；使用者已經貼了就幫他寫進去，並提醒對話裡留有密碼。
3. 用唯讀指令測試：`sftp-run.sh <網域> 'pwd; ls -la'`。

連不上時依序檢查：IP／埠號／帳號是否填對、密碼是否正確、主機商有沒有鎖來源 IP、
埠號是不是 21（那是 FTP，不是 SFTP，這套腳本連不了，回報使用者）。

## 2. 執行 SFTP 指令

```bash
bash .claude/skills/sftp-site-ops/scripts/sftp-run.sh <網域> '<sftp 指令，以分號或換行分隔>'
```

`<網域>` 用 `sftp-sites.sh` 列出的那個。任何一行失敗就整批中止。每次執行都會請使用者確認。

看檔案（不改動任何東西）：

```bash
sftp-run.sh example.com.tw 'pwd; ls -la'
sftp-run.sh example.com.tw 'ls -la public_html/wp-content/plugins'
sftp-run.sh example.com.tw 'get public_html/wp-content/debug.log <本機暫存路徑>/debug.log'
```

每家主機的目錄結構不同（`public_html`、`www`、`httpdocs`、網域名稱資料夾…），**第一次連先 `ls` 找出網站根目錄，不要猜路徑**。

已知的網站根目錄：

| 網站 | 根目錄 | 備註 |
|---|---|---|
| BCST-BLOG、51Talk 部落格、台中手機館 | `/html` | 登入後就在這裡 |
| WM健康計劃主機 | `/data` | 登入後落在 `/config`（SSH 設定），要先 `cd /data`；Docker 架設（有 `wp-config-docker.php`） |
下載的檔案放在本機的暫存資料夾，不要放進專案目錄；看完 log 或設定檔後不要把帳密、金鑰貼進對話。

## 3. 能做與不能做

能做（都是檔案層級）：

- 看目錄、下載檔案：錯誤日誌、`.htaccess`、佈景與外掛的程式碼。
- 判斷版本：下載 `wp-includes/version.php` 看核心版本；外掛版本看外掛主檔的檔頭。
- 改檔：下載 → 本機修改 → 上傳。
- 停用出問題的外掛：把 `wp-content/plugins/<slug>` 改名（`rename`），WordPress 會自動停用它。白畫面時最常用。
- 上傳外掛或佈景的新版檔案。

做不到，遇到時直接告訴使用者要從 WordPress 後台或主機商控制台處理：

- WP-CLI、資料庫匯出／匯入／查詢、`search-replace`。
- 資料庫備份（只能備份檔案）。
- 清伺服器快取、改 PHP 版本、重啟服務。
- 需要執行升級程序的更新（核心大版本、會動資料表的外掛）。

## 4. 改動前（一定要先問、先留原檔）

沒有測試站、沒有還原點，所以每一次改動：

1. 跟使用者說清楚要改哪個網站的哪個檔案、改什麼，**等他同意**。
2. 先把原檔 `get` 到本機暫存資料夾留底；要整個換掉的資料夾（例如外掛），先在主機上 `rename` 成 `<名稱>.bak-<日期>`，不要直接覆蓋。
3. 記下改動前首頁的 HTTP 狀態碼（`curl -s -o /dev/null -w '%{http_code}' <網址>`）。
4. 一次改一件事，改完立刻再 `curl` 驗證。
5. 壞了就立刻把原檔傳回去（或把資料夾名稱改回來），再回報。
6. 留底的 `.bak-*` 資料夾不要自己刪，列出來讓使用者決定。

## 不要做的事

- 不要 `rm` 搭配萬用字元，不要刪資料夾（`rmdir`）；要移除東西用 `rename` 改名，由使用者確認後再清。
- 不要覆蓋 `wp-config.php` 裡的資料庫設定或金鑰；不要把它的內容貼進對話。
- 不要上傳任何能執行指令或開後門的檔案（web shell、檔案管理器、資料庫管理工具）來彌補沒有 shell——對方只給了 SFTP。
- 不要去動主機上的 `.ssh/authorized_keys`。
- 密碼不要印出來、不要貼進對話、不要寫進任何會進 git 的檔案。
- 一個任務只動使用者點名的那個網站。

## 專案設定的硬性限制

`.claude/settings.json` 與 `.claude/hooks/a2-guard.mjs` 會由程式強制執行以下規則，與上面的文字規則無關：

- `sftp-sites.sh` 自動放行（不連網站主機）。
- `sftp-run.sh` 每次都要使用者確認。
- 指令裡有 `rm` 搭配萬用字元時直接被拒絕。

連線一律透過 `sftp-run.sh`，不要直接打 `sftp 帳號@IP`（hook 認不出目標）。
被拒絕時不要換個寫法再試；向使用者說明想做什麼與原因，由使用者決定。

## 範圍

涵蓋 site-manager 裡有填 SFTP 連線資訊的網站（目前是路可）。A2 用 `a2-site-ops`，Kinsta 用 `kinsta-site-ops`。
無限創意正式站雖然也只有 SFTP，但它在 Kinsta 上，連線記在 `~/.ssh/config`，用 `kinsta-site-ops` 的 `kinsta-sftp.sh`。
