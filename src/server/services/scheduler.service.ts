import cron from 'node-cron';
import { PrismaClient } from '@prisma/client';
import { logger } from '../utils/logger';
import { enqueue, notify } from './mobile';
import { HRService } from './hr.service';

const prisma = new PrismaClient();

const TZ = 'Asia/Taipei';

/** 掃描週期：每分鐘撈一次即將到期的任務。 */
const SCAN_INTERVAL_MS = 60_000;
/** 前瞻視窗：只把「未來 5 分鐘內」的任務放進記憶體計時器。 */
const LOOKAHEAD_MS = 5 * 60_000;
/**
 * 補打寬限：已過期但在 10 分鐘內的 PENDING 也撈進來立刻執行。
 * 這是為了容忍主機重啟／短暫停機——晚 10 分鐘打卡，仍遠勝於漏打要跑補卡流程。
 */
const CATCHUP_GRACE_MS = 10 * 60_000;

/** 連線失敗最多重排幾次。 */
const MAX_RETRIES = 5;

/**
 * 第 attempt 次重試（0 起算）要等多久；null 代表額度用盡。
 * 節奏：30s → 60s → 之後三次為「約 60 秒的隨機值」（30–90s），累計約 3.5–6 分鐘。
 * 後段用隨機而非固定間隔，是避免同一波一起失敗的任務永遠同步、每輪都在同一秒重打 104。
 */
function retryDelayMs(attempt: number): number | null {
  if (attempt >= MAX_RETRIES) return null;
  if (attempt === 0) return 30_000;
  if (attempt === 1) return 60_000;
  return 30_000 + Math.floor(Math.random() * 60_000);
}

/** 台北時區的年 / 月（不依賴主機 TZ 設定）。 */
function taipeiYearMonth(): { year: string; month: string } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: 'numeric' }).formatToParts(
    new Date(),
  );
  return {
    year: parts.find((p) => p.type === 'year')!.value,
    month: parts.find((p) => p.type === 'month')!.value,
  };
}

/**
 * 排程打卡的計時引擎（取代原本的 Go scheduler 微服務）。
 *
 * 採「滾動視窗」而非 Go 版的「啟動時載入整個當月」：
 *   - 記憶體只放 5 分鐘的量，不必為了跨月而每月 1 號重載，未來月份的預約自然涵蓋。
 *   - 保留秒級精度（schedule/create 刻意把時間隨機到秒，單純每分鐘輪詢執行會毀掉這個設計）。
 *   - 重啟後下一輪掃描自動補回，最多晚一分鐘；配合 CATCHUP_GRACE_MS 連停機期間的也補打。
 */
export class SchedulerService {
  private static monthlyCheckRunning = false;
  private static scanTimer: NodeJS.Timeout | null = null;
  /** 已排入記憶體計時器的任務 → 避免同一筆被掃描重複排入。 */
  private static armed = new Map<number, NodeJS.Timeout>();
  static lastScan: Date | null = null;

  static init() {
    void this.scan();
    this.scanTimer = setInterval(() => void this.scan(), SCAN_INTERVAL_MS);

    cron.schedule('30 3 * * *', () => {
      const before = new Date(Date.now() - 90 * 86400000);
      void prisma.notice.deleteMany({ where: { createdAt: { lt: before }, retryAt: null } })
        .catch(() => logger.warn('通知歷程清理失敗'));
    }, { timezone: TZ });
    cron.schedule('0 21 * * *', () => void this.remind('tomorrow'), { timezone: TZ });
    cron.schedule('0 9 * * 1-5', () => void this.remind('audit'), { timezone: TZ });
    // 每月 25 號 10:00（台北）出勤異常檢查。
    cron.schedule('0 10 25 * *', () => void this.runMonthlyCheck(), { timezone: TZ });

    logger.info({ msg: 'Scheduler initialized (in-process rolling-window timers)', scanIntervalMs: SCAN_INTERVAL_MS });
  }

  static stop() {
    if (this.scanTimer) clearInterval(this.scanTimer);
    for (const t of this.armed.values()) clearTimeout(t);
    this.armed.clear();

  }

  /** 掃描視窗內的 PENDING 任務並排入計時器。 */
  private static async scan() {
    try {
      const now = Date.now();
      const tasks = await prisma.scheduledTask.findMany({
        where: {
          status: 'PENDING',
          scheduledAt: { gte: new Date(now - CATCHUP_GRACE_MS), lte: new Date(now + LOOKAHEAD_MS) },
        },
        select: { id: true, scheduledAt: true, retryAt: true },
      });

      this.lastScan = new Date();
      void this.checkMissed(now).catch(error => logger.error({ msg: '漏執行檢查失敗', error: error.message }));
      let armedNow = 0;
      for (const t of tasks) {
        if (this.armed.has(t.id)) continue; // 已排入（含重試中）→ 不重複排
        this.arm(t.id, Math.max(0, (t.retryAt ?? t.scheduledAt).getTime() - Date.now()));
        armedNow++;
      }
      if (armedNow > 0) logger.info({ msg: 'Scheduler armed tasks', count: armedNow, inWindow: tasks.length });
    } catch (e: any) {
      logger.error({ msg: 'Scheduler scan failed', error: e.message });
    }
  }

  private static arm(taskId: number, delayMs: number) {
    const existing = this.armed.get(taskId);
    if (existing) clearTimeout(existing);
    this.armed.set(
      taskId,
      setTimeout(() => void this.fire(taskId), delayMs),
    );
  }

  private static async fire(taskId: number) {
    try {
      const task = await prisma.scheduledTask.findUnique({ where: { id: taskId }, select: { retryCount: true } });
      if (!task) return;
      const retryDelay = retryDelayMs(task.retryCount);
      await HRService.executeScheduledTask(taskId, { retryDelay });
    } catch (error: any) {
      logger.warn({ msg: '預約執行異常', taskId, error: error.message });
    } finally {
      this.release(taskId);
      // Restore the durable retry deadline without waiting for the next scan.
      try {
        const next = await prisma.scheduledTask.findFirst({
          where: { id: taskId, status: 'PENDING', retryAt: { not: null } }, select: { retryAt: true }
        });
        if (next?.retryAt && next.retryAt.getTime() > Date.now()) this.arm(taskId, Math.max(100, next.retryAt.getTime() - Date.now()));
      } catch { logger.warn({ msg: '重試時間將由掃描器重新載入', taskId }); }
    }
  }

  private static release(taskId: number) {
    const t = this.armed.get(taskId);
    if (t) clearTimeout(t);
    this.armed.delete(taskId);

  }

  /** 取消：立即拆掉記憶體計時器（DB 狀態由 controller 負責改）。 */
  static cancel(taskId: number) {
    this.release(taskId);
  }

  static cancelMany(taskIds: number[]) {
    for (const id of taskIds) this.release(id);
  }

  /**
   * 建立後立即排入（若落在前瞻視窗內）。視窗外的任務不用管——掃描到期前自然會撈到，
   * 這也是為什麼跨月預約不再需要任何特別處理。
   */
  static onTaskCreated(taskId: number, scheduledAt: Date) {
    const delay = scheduledAt.getTime() - Date.now();
    if (delay >= 0 && delay <= LOOKAHEAD_MS) this.arm(taskId, delay);
  }

  private static async checkMissed(now: number) {
    const cutoff = new Date(now - CATCHUP_GRACE_MS);
    const stale = await prisma.scheduledTask.findMany({
      where: { OR: [
        { status: 'PENDING', scheduledAt: { lt: cutoff } },
        { status: 'RUNNING', updatedAt: { lt: cutoff } }
      ] },
      select: { id: true, status: true, updatedAt: true, scheduledAt: true, user: { select: { lineUserId: true } } }
    });
    for (const task of stale) {
      const reason = task.status === 'RUNNING' ? '執行結果未確認，請先核對出勤' : '已超過補執行時限';
      const changed = await prisma.$transaction(async tx => {
        const result = await tx.scheduledTask.updateMany({
          where: { id: task.id, status: task.status, updatedAt: task.updatedAt },
          data: { status: task.status === 'RUNNING' ? 'UNKNOWN' : 'EXPIRED', result: reason, retryAt: null }
        });
        if (result.count) {
          await enqueue(task.user.lineUserId, 'missed', task.scheduledAt.toLocaleString('zh-TW', { timeZone: TZ }) + ' ' + reason, task.id, tx);
        }
        return result.count;
      });
      if (changed) this.release(task.id);
    }
  }

  private static async remind(event: 'tomorrow' | 'audit') {
    try {
      const prefs = await prisma.noticePreference.findMany();
      for (const pref of prefs) {
        const setting = (pref.channels as Record<string, string>)[event];
        if (!setting || setting === 'off') continue;
        try {
          const user = await prisma.userBinding.findUnique({ where: { id: pref.owner } });
          if (!user?.encryptedToken) continue;
          if (event === 'audit') {
            const items = await HRService.getAuditList(user.lineUserId);
            if (items.length) await notify(user.lineUserId, event, '待簽核 ' + items.length + ' 筆');
            continue;
          }
          const date = new Date(Date.now() + 32 * 3600000).toISOString().slice(0, 10);
          const start = Date.parse(date + 'T00:00:00+08:00');
          const count = await prisma.scheduledTask.count({ where: {
            userId: user.id, status: 'PENDING', scheduledAt: { gte: new Date(start), lt: new Date(start + 86400000) }
          } });
          if (count) continue;
          const calendar = await HRService.getPersonalAttendance(user.lineUserId, date.slice(0,4), String(Number(date.slice(5,7))));
          if (calendar.some((day: any) => day.date === date && day.isWorkDay)) {
            await notify(user.lineUserId, event, '明天是工作日，尚未設定預約');
          }
        } catch { logger.warn({ msg: '個人提醒檢查失敗', event, owner: pref.owner }); }
      }
    } catch { logger.error({ msg: '提醒排程失敗', event }); }
  }

  static async runMonthlyCheck() {
    // In-process guard：避免重複觸發造成雙重推播。
    if (SchedulerService.monthlyCheckRunning) {
      logger.warn('Monthly check already running; skipping duplicate trigger');
      return;
    }
    SchedulerService.monthlyCheckRunning = true;
    logger.info('Starting Monthly Attendance Check...');
    try {
      const users = await prisma.userBinding.findMany({ where: { encryptedToken: { not: '' } } });
      const { year, month } = taipeiYearMonth();

      for (const user of users) {
        try {
          const abnormalities = await HRService.checkMonthlyAttendance(user.lineUserId, year, month);
          if (abnormalities.length > 0) {
            const msg = `【出勤異常提醒】\n您本月 (${month}月) 尚有 ${abnormalities.length} 筆出勤異常或未打卡紀錄，請盡快處理。\n\n異常日期：\n${abnormalities
              .map((a: any) => `- ${a.date} (${a.dayType})`)
              .join('\n')}`;
            await notify(user.lineUserId, 'monthly', msg);
          }
        } catch (e: any) {
          logger.error({ msg: `Monthly check failed`, error: e.message });
        }
      }
      logger.info('Monthly Attendance Check Completed.');
    } catch (e: any) {
      logger.error({ msg: 'Monthly check fatal error', error: e.message });
    } finally {
      SchedulerService.monthlyCheckRunning = false;
    }
  }
}
