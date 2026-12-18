# 容器版 2.2.0 維運

正式服務須由 HTTPS 反向代理連到本機 3000。瀏覽器與 API 使用同一來源。代理要覆寫轉送 IP 並保留 Cookie、Set-Cookie 及 X-EHR-Client。正式 Cookie 為 Secure、HttpOnly，最長 12 小時。舊版前端須重新整理，再經 LINE 驗證。

## 資料庫角色

Compose 使用 EHR_VOLUME 指向既有 PostgreSQL 18 資料卷。切勿把持有 CBC 資料的舊卷直接交給新版程式。僅管理員能存取主機的 .env、設定及備份目錄。設定檔、備份、掃描輸出均不應提交到 Git。

全新環境需先建立專用空卷並啟動 db。由管理員建立三個非超級使用者登入角色，分別使用 .env 中三個獨立的高熵十六進位密碼。撤銷 PUBLIC 對 public schema 的 CREATE，給三者 USAGE。只有 ehr_migrate 可 CREATE 及擁有應用資料表。執行遷移後依下表授權。

|角色|用途|
|---|---|
|ehr_runtime|UserBinding、ScheduledTask、UsageLog、Delegation、PushDevice、Notice、NoticePreference 的 SELECT、INSERT、UPDATE、DELETE，以及序列 USAGE。禁止讀取 LegacyEnvelope。|
|ehr_migrate|僅在維護期間執行結構變更。新表需另外檢查執行及備份權限。|
|ehr_backup|所有應用表及序列 SELECT，包括遷移紀錄及封存表。|

## 更新前

1. 用唯讀帳戶建立自訂格式 dump。停止寫入後再次備份，確認無 RUNNING 或即將到期任務。保留原本的資料卷、映像、設定和對應金鑰。
2. 在隔離網路的全新資料庫，以 pg_restore --exit-on-error --no-owner --no-acl --role=ehr_migrate 還原。逐表核對筆數、排序後的資料 SHA-256 與所有序列。還原副本不可啟動排程、推播或連線到營運 API。
3. 用新映像在副本進行遷移，驗證新備份也能還原後才切換。任何差異均停止切換。正式服務不在啟動時自行遷移。
4. 新版 AES-GCM 憑證需搭配同一版本的 ENCRYPTION_KEY。切勿覆寫或遺失金鑰。scripts/rotate-secrets.ts 僅供 2.0 到 2.2 的離線轉換，不能當作日常啟動指令。LegacyEnvelope 保留舊失效密文與舊 IV，還原舊資料還需保留原金鑰。

## 常用指令

以下命令分開使用，遷移只在完成前述確認後執行。

~~~sh
docker compose build app db
docker compose --profile maintenance run --rm --no-deps migrate
docker compose --profile backup up -d db app backup
docker compose --profile backup run --rm --no-deps -e BACKUP_ONCE=1 backup
docker compose --profile backup ps
docker compose logs --tail 5 backup
~~~

backup 啟動即備份，之後每 24 小時一次，保留約 30 天，寫入 db_backups 卷。腳本檢查目錄清單；正式更新仍須另外做實際還原。此卷與正式資料庫位於同一台主機，應另行安排異地加密保存。

## 回復

停止新版寫入，先保留新資料和備份。若切換後已有新增任務或打卡紀錄，必須先核對差異及已完成任務，避免重複執行。確認使用相符的舊版環境、舊映像與原始卷，僅啟動一套排程。不要以舊程式操作新結構。檢查綁定、預約和通知筆數及排程啟動訊息。
