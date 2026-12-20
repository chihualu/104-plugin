# 容器版維運

正式服務須由 HTTPS 反向代理連到本機 3000。瀏覽器與 API 使用同一來源。代理要覆寫轉送 IP 並保留 Cookie、Set-Cookie 及 X-EHR-Client。正式登入 Cookie 為 Secure、HttpOnly，有效期為 7 天。剩餘 24 小時內，已驗證的請求會自動續期，最長至首次登入後 30 天。薪資驗證期限獨立，登出或撤銷後無法續期。舊版前端須重新整理，再經 LINE 驗證。

## 資料庫角色

Compose 使用 EHR_VOLUME 指向既有 PostgreSQL 18 資料卷。切勿把持有 CBC 資料的舊卷直接交給新版程式。僅管理員能存取主機的 .env、設定及備份目錄。設定檔、備份、掃描輸出均不應提交到 Git。

全新環境需先建立專用空卷並啟動 db。由管理員建立三個非超級使用者登入角色，分別使用 .env 中三個獨立的高熵十六進位密碼。撤銷 PUBLIC 對 public schema 的 CREATE，給三者 USAGE。只有 ehr_migrate 可 CREATE 及擁有應用資料表。執行遷移後依下表授權。

|角色|用途|
|---|---|
|ehr_runtime|UserBinding、LoginSession、LoginDevice、ScheduledTask、UsageLog、Delegation、PushDevice、Notice、NoticePreference 的 SELECT、INSERT、UPDATE、DELETE，以及序列 USAGE。禁止讀取 LegacyEnvelope。|
|ehr_migrate|僅在維護期間執行結構變更。新表需另外檢查執行及備份權限。|
|ehr_backup|所有應用表及序列 SELECT，包括遷移紀錄及封存表。|

## 更新前

1. 用唯讀帳戶建立自訂格式 dump。停止寫入後再次備份，確認無 RUNNING 或即將到期任務。保留原本的資料卷、映像、設定和對應金鑰。
2. 在隔離網路的全新資料庫，以 pg_restore --exit-on-error --no-owner --no-acl --role=ehr_migrate 還原。逐表核對筆數、排序後的資料 SHA-256 與所有序列。還原副本不可啟動排程、推播或連線到營運 API。
3. 用新映像在副本進行遷移，驗證新備份也能還原後才切換。任何差異均停止切換。正式服務不在啟動時自行遷移。
4. 新版 AES-GCM 憑證需搭配同一版本的 ENCRYPTION_KEY。切勿覆寫或遺失金鑰。scripts/rotate-secrets.ts 僅供 2.0 到 2.2 的離線轉換，不能當作日常啟動指令。LegacyEnvelope 保留舊失效密文與舊 IV，還原舊資料還需保留原金鑰。

## 工作階段與代理授權升級

完成上方備份及實際還原核對後，依序套用尚未執行的 `20261218160000_login_sessions`、`20261218170000_login_devices`，再切換應用程式。確認 ehr_runtime 對 LoginSession、LoginDevice 有讀寫權、ehr_backup 只有讀取權。既有綁定、代理與預約不需轉換。請勿讓舊版與新版實例同時服務。

* 首次導入 LoginSession 前簽發的登入 Cookie 會失效，使用者須再經 LINE 驗證，無須解除 104 綁定。已有 LoginSession 的環境升級到 LoginDevice 時保留有效登入，標為「舊版登入」，登入與初始最近連線時間由到期時間回推 12 小時。升級本身不發通知。
* 薪資須本人另行驗證，最長 5 分鐘，薪資 Cookie 依登入分開加密。到期時立即拒絕存取，背景每 5 分鐘清理過期資料。
* 如果從較早的備份復原服務，完成還原核對後，在開放使用前清空復原副本的 LoginSession，以免恢復已登出的登入紀錄。不要清除 UserBinding、Delegation 或 ScheduledTask。回退到不認識 LoginSession 的舊程式時要另外使舊版 JWT 失效。
* 既有多重綁定可繼續登入及更新原綁定，既有不限期代理維持生效。新增同公司同員編的重複綁定、授權給多個候選帳號都會被拒絕。新增或主動重設代理須明選權限及未來 365 天內的到期時間，授予全部四項須確認。請另行人工複核舊授權。
* 隔離環境使用假資料執行 `test/security.cjs`、`test/session-isolation.cjs`、`test/login-devices.cjs`、`test/salary-session.cjs`、`test/mobile-reliability.cjs`。這些測試會寫入測試資料庫，只能使用無對外網路、可拋棄的空白資料庫。不要在正式服務內執行。

## 登入裝置管理

* 使用者在「個人資訊 → 登入裝置」可檢視本人的有效登入，以登入編號對照 LINE 警告，登出其他裝置或一次登出全部裝置（包含本機）。最近連線包含前景頁面每分鐘的登入狀態檢查，無法據此判斷本人是否正在操作。
* 管理員從「使用統計 → 管理登入裝置」以完整員編查詢，核對公司、帳號、登入編號及時間後，選擇原因並確認強制登出。管理權限沿用 ADMIN_LINE_IDS。UsageLog 會記錄操作人、目標帳號和動作，單筆登出另存公開登入編號與原因。動作為 SESSION_REVOKE、SESSION_LOGOUT_ALL 或 ADMIN_SESSION_REVOKE。
* 遠端登出或全部登出會一併撤銷對應的薪資授權與裝置辨識紀錄，保留 104 綁定、代理、預約和手機推播訂閱。遺失裝置時可另到「手機通知」解除訂閱。伺服器在交易完成後即拒絕該登入的後續請求。已開啟的網頁會在下次驗證、回到前景或前景定期檢查時要求手動重新登入。離線期間無法遠端清除已載入的畫面。
* 正式環境另用 Secure、HttpOnly 的 `__Host-ehr-device` Cookie 識別瀏覽器，每次成功登入後續期 90 天。伺服器僅以綁定編號和隨機值的雜湊比對，該 Cookie 無法用於登入。裝置標籤依瀏覽器提供的資訊推估，未保存原始 User-Agent 或 IP 到這兩張表。同一手機的 LINE 和 Safari 若使用不同 Cookie，會分開列出。
* 每個帳號首次在新瀏覽器登入時，包含升級後首次辨識、清除 Cookie 或遠端撤銷後重新登入，會寫入一筆 newDevice 通知。一般重整或本機登出後以同一瀏覽器再次登入不重複通知。通知在交易提交後由現有 LINE 佇列發送及重試，實際送達受好友狀態、額度和 LINE 服務影響，可在通知中心核對。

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
