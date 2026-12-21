import { parseApprovalLeave } from './approvalLeave';
import { PrismaClient } from '@prisma/client';
import { verifySalary, withSalaryAccess } from './salaryAccess';
import * as cheerio from 'cheerio';
import { AuthService, type LoginClaims } from './auth.service';
import { CompanyService } from './company.service';
import { HR104Adapter, type AuthParams } from '../adapters/hr104.adapter';
import { logger } from '../utils/logger';
import { enqueue } from './mobile';

/** 網路層錯誤碼——用來區分「104 連不上」與「這張單據本身有問題」。 */
const NETWORK_ERROR_CODES = [
  'ECONNABORTED', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND',
  'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT',
];
/** 連續這麼多筆網路層失敗就中止整批。 */
const MAX_CONSECUTIVE_NET_FAILS = 3;
/**
 * 批次處理每筆之間的間隔——刻意放慢，避免短時間對 104 送出大量請求。
 * 17 筆會累積 8 秒，佔整批時間的比重不低，所以統計時要跟 API 耗時分開列出。
 */
const ITEM_DELAY_MS = 500;
import { DelegationService } from './delegation.service';

const prisma = new PrismaClient();
const RETRY_DELAYS: readonly (number | undefined)[] = [5000, 10000, 15000];
export const UNCERTAIN = '前次打卡結果不明';

function withinPunchWindow(scheduled: Date, at: number) {
  const taipeiDay = (ms: number) => Math.floor((ms + 8 * 3600000) / 86400000);
  return at <= scheduled.getTime() + 600000 && taipeiDay(at) === taipeiDay(scheduled.getTime());
}

export class HRService {
  
  static async applyCheckIn(lineUserId: string, payload: any, progressCallback?: (data: any) => void, actorLineUserId?: string) {
    const creds = await AuthService.getUserCredentials(lineUserId);
    const { dates, timeStart, timeEnd, reason } = payload;
    const fmtStart = timeStart ? timeStart.replace(':', '') : '';
    const fmtEnd = timeEnd ? timeEnd.replace(':', '') : '';

    // Get Worksheet ID from CompanyService
    const companyConfig = CompanyService.getConfig(creds.companyId, creds.internalId);
    const defaultConfig = CompanyService.getDefaultConfig()?.checkIn;
    
    let worksheetId = companyConfig?.checkIn?.fixedWorksheetId;
    const searchKeyword = companyConfig?.checkIn?.searchKeyword || defaultConfig?.searchKeyword || '刷卡';

    if (!worksheetId) {
        try {
            const sheets = await HR104Adapter.getRequestWorksheets(creds);
            const targetSheet = sheets.find((s: any) => s.WorksheetName && s.WorksheetName.includes(searchKeyword));
            if (targetSheet) worksheetId = targetSheet.WORKSHEET_ID;
        } catch (e) { logger.warn('Resolve worksheetId failed'); }
    }
    worksheetId = worksheetId || "23";

    let successCount = 0;
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

    if (progressCallback) progressCallback({ type: 'start', total: dates.length });

    for (const [index, date] of dates.entries()) {
        // 代理操作：每筆前重新確認授權仍有效（撤銷後立即停止）。本人 canActAs 短路、零成本。
        if (actorLineUserId && !(await DelegationService.canActAs(actorLineUserId, lineUserId, 'checkin'))) {
            if (progressCallback) progressCallback({ type: 'progress', index: index + 1, total: dates.length, key: date, status: 'error', error: '代理授權已撤銷，停止後續' });
            break;
        }
        try {
            await HR104Adapter.applyCheckInForm(creds, {
                worksheetId, date, startTime: fmtStart, endTime: fmtEnd, reason
            });
            successCount++;
            if (progressCallback) progressCallback({ type: 'progress', index: index + 1, total: dates.length, key: date, status: 'success' });
        } catch (e: any) {
            if (progressCallback) progressCallback({ type: 'progress', index: index + 1, total: dates.length, key: date, status: 'error', error: e.message });
        }
        if (index !== dates.length - 1) await sleep(500);
    }

    if (successCount > 0) {
        await this.logUsage(creds.dbUser.id, 'CHECK_IN', successCount, `Dates: ${dates.join(', ')}`, actorLineUserId);
    }

    if (progressCallback) progressCallback({ type: 'done', successCount });
  }

  static async checkInNow(lineUserId: string, payload: any, actorLineUserId?: string) {
    const creds = await AuthService.getUserCredentials(lineUserId);
    await HR104Adapter.insertCard(creds, payload);
    await this.logUsage(creds.dbUser.id, 'CHECK_IN', 1, `GPS: ${payload.lat},${payload.lng}`, actorLineUserId);
  }

  static async executeScheduledTask(taskId: number) {
    const claim = await prisma.scheduledTask.updateMany({
      where: { id: taskId, status: 'PENDING', OR: [{ retryAt: null }, { retryAt: { lte: new Date() } }], scheduledAt: { gte: new Date(Date.now() - 600000), lte: new Date() } },
      data: { status: 'RUNNING', retryAt: null }
    });
    if (!claim.count) return;
    let submitted = false;
    let uncertain = false;
    try {
      // 1. Get Task
      const task = await prisma.scheduledTask.findUnique({ where: { id: taskId } });
      if (!task || task.status !== 'RUNNING') throw new Error('Task not found or not pending');

      uncertain = task.result === UNCERTAIN;
      if (!task.triggeredAt) {
        await prisma.scheduledTask.update({ where: { id: taskId }, data: { triggeredAt: new Date() } });
      }
      await HRService.logUsage(task.userId, 'SCHEDULE_TRIGGER', 1, String(task.id));

      // 2. Get User Credentials
      const user = await prisma.userBinding.findUnique({ where: { id: task.userId } });
      if (!user) throw new Error('User not found');

      const creds = await AuthService.getUserCredentials(user.lineUserId);

      if (!withinPunchWindow(task.scheduledAt, Date.now())) {
        throw new Error('已超過當日補執行時限');
      }
      try {
        await HR104Adapter.insertCard(creds, {
          lat: task.lat, lng: task.lng, address: '', memo: ''
        }, true);
      } catch (error: any) {
        const status = error?.response?.status;
        uncertain ||= status >= 500 || ['ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT'].includes(error?.code);
        const transient = error?.response
          ? [502, 503, 504].includes(status)
          : NETWORK_ERROR_CODES.includes(error?.code);
        const delay = RETRY_DELAYS[task.retryCount];
        const retryAt = delay ? new Date(Date.now() + delay) : null;
        if (transient && retryAt && withinPunchWindow(task.scheduledAt, retryAt.getTime())) {
          await prisma.scheduledTask.updateMany({
            where: { id: taskId, status: 'RUNNING' },
            data: {
              status: 'PENDING', retryAt, retryCount: { increment: 1 },
              result: uncertain ? UNCERTAIN : null
            }
          });
          logger.warn({ taskId, retryAt, msg: '預約打卡暫時失敗，已安排重試' });
          return;
        }
        throw error;
      }
      submitted = true;
      // Commit the result and delivery jobs together. Never retry a submitted punch.
      await prisma.$transaction(async tx => {
        const completed = await tx.scheduledTask.update({
          where: { id: task.id, status: 'RUNNING' },
          data: { status: 'COMPLETED', result: 'Success' }
        });
        await enqueue(user.lineUserId, 'success', '預約打卡成功，完成時間 ' + this.tpeTime(completed.updatedAt), taskId, tx);
      });
      await this.logUsage(task.userId, 'SCHEDULE', 1, String(taskId));
      logger.info({ msg: `Scheduled task ${task.id} completed successfully` });
      return { success: true };
    } catch (e: any) {
      if (submitted) {
        logger.error({ taskId, msg: '打卡已送出，狀態寫入異常' });
        return;
      }
      await this.failScheduledTask(taskId, e, uncertain);
      throw e;
    }
  }

  /** 台北時區的 HH:mm:ss（不依賴主機 TZ 設定）。 */
  private static tpeTime(at: Date | string): string {
    return new Date(at).toLocaleTimeString('zh-TW', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZone: 'Asia/Taipei',
    });
  }

  private static async failScheduledTask(taskId: number, e: any, uncertain: boolean) {
    await prisma.$transaction(async tx => {
      const updated = await tx.scheduledTask.updateMany({
        where: { id: taskId, status: 'RUNNING' },
        data: { status: uncertain ? 'UNKNOWN' : 'FAILED', result: String(e?.message ?? e).slice(0, 500) }
      });
      if (!updated.count) return;
      const task = await tx.scheduledTask.findUniqueOrThrow({
        where: { id: taskId }, include: { user: { select: { lineUserId: true } } }
      });
      const expired = e?.status === 403 && !e.response;
      const message = expired ? '104 綁定需要重新驗證，請重新登入。'
        : '預約 ' + this.tpeTime(task.scheduledAt) + ' 未確認成功，請先核對出勤紀錄。';
      await enqueue(task.user.lineUserId, expired ? 'expired' : 'failure', message, taskId, tx);
    });
  }

  static async verifySalaryCode(session: LoginClaims, code: string) {
    return verifySalary(session, code);
  }

  static async getSalaryYears(session: LoginClaims) {
    return withSalaryAccess(session, creds => HR104Adapter.getSalaryYears(creds));
  }

  static async getSalaryList(session: LoginClaims, year: string) {
    return withSalaryAccess(session, creds => HR104Adapter.getSalaryList(creds, year));
  }

  static async getSalaryDetail(session: LoginClaims, id: string) {
    const rawHtml = await withSalaryAccess(session, creds => HR104Adapter.getSalaryDetail(creds, id));

    if (!rawHtml) return { html: '', items: [] };

    const html = HR104Adapter.unescapeHTML(rawHtml);
    const $ = cheerio.load(html);
    const items: { label: string, value: string, type?: 'earning' | 'deduction' | 'info' }[] = [];

    // Heuristic parsing for 104 Salary HTML Table
    // Strategy: Look for rows with 2 or 4 columns.
    $('table tr').each((_i, el) => {
        const tds = $(el).find('td');
        
        // Helper to add item
        const addItem = (labelTd: any, valueTd: any) => {
            const label = $(labelTd).text().trim();
            const value = $(valueTd).text().trim();
            if (label && value) {
                // Guess type based on value or label
                let type: 'earning' | 'deduction' | 'info' = 'info';
                const num = parseFloat(value.replace(/,/g, ''));
                
                // Common keywords for Deductions
                if (label.includes('扣') || label.includes('稅') || label.includes('勞保') || label.includes('健保')) {
                    type = 'deduction';
                } else if (!isNaN(num) && num > 0 && !label.includes('費') && !label.includes('率')) {
                    // Likely earning if positive number and not a rate/fee info
                    type = 'earning';
                }
                
                items.push({ label, value, type });
            }
        };

        if (tds.length === 2) {
             addItem(tds[0], tds[1]);
        } else if (tds.length === 4) {
             addItem(tds[0], tds[1]);
             addItem(tds[2], tds[3]);
        }
    });

    return { html, items };
  }

  static async getSalarySummary(session: LoginClaims, year: string) {
    return withSalaryAccess(session, (creds, check) => this.buildSalarySummary(creds, year, check));
  }

  private static async buildSalarySummary(creds: AuthParams, year: string, check: () => Promise<void>) {
    const list = await HR104Adapter.getSalaryList(creds, year);
    if (list.length === 0) return { tax: 0, income: 0, deduction: 0, real: 0 };

    const summary = { tax: 0, income: 0, deduction: 0, real: 0 };
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

    for (let i = 0; i < list.length; i += 5) {
        await check();
        const chunk = list.slice(i, i + 5);
        const details = await Promise.all(chunk.map((item: any) => 
            HR104Adapter.getSalaryDetail(creds, item.SALARY_CLOSE_ID)
        ));

        details.forEach((rawHtml: string) => {
            if (!rawHtml) return;
            const html = HR104Adapter.unescapeHTML(rawHtml);
            const $ = cheerio.load(html);
            const parseValue = (keyword: string) => {
                try {
                    const el = $(`span:contains('${keyword}'), td:contains('${keyword}')`).last();
                    if (el.length > 0) {
                        const tr = el.closest('tr');
                        const valueTd = tr.find('td[id$="_value"]');
                        if (valueTd.length > 0) return parseInt(valueTd.text().trim().replace(/,/g, ''), 10) || 0;
                    }
                } catch (e) {}
                return 0;
            };
            summary.tax += parseValue('應稅總額');
            summary.income += parseValue('應發總額');
            summary.deduction += parseValue('應扣總額');
            summary.real += parseValue('實發金額');
        });
        await sleep(200);
    }

    return summary;
  }

  static async getTeamAttendance(lineUserId: string, year: string, month: string) {
    const creds = await AuthService.getUserCredentials(lineUserId);
    
    // 1. Get Dates (01)
    const dateList = await HR104Adapter.getSubordinateCalendarList(creds, year, month);
    if (!dateList || dateList.length === 0) return { leaves: [], punches: [] };

    const dates = dateList.map((d: any) => d.QUERY_DATE);

    // 2. Get Details for each date (Serial Processing)
    const allDetails: any[] = [];
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

    for (const dateStr of dates) {
        try {
            const day = dateStr.split('-')[2];
            const rows = await HR104Adapter.getSubordinateCalendarDetail(creds, year, month, day);
            const enrichedRows = rows.map((r: any) => ({ ...r, DATE: dateStr }));
            allDetails.push(...enrichedRows);
        } catch (e) {
            logger.warn(`Failed to fetch details for ${dateStr}, skipping.`);
        }
        await sleep(200); // Small delay between each request
    }

    // 3. Group by Type (LEAVE vs PUNCH)
    const result = {
        leaves: [] as any[],
        punches: [] as any[]
    };

    for (const item of allDetails) {
        const record = {
            empId: item.EMPLOYEE_ID,
            empName: item.EMPLOYEE_CNAME,
            dept: item.EMPLOYEE_JOB_DEPARTMENT,
            date: item.DATE,
            info: item.INFO_TYPE === '1' ? item.ASK_LEAVE_INFO : item.CARD_DATA_NAME
        };

        if (item.INFO_TYPE === '1') { // Leave
            result.leaves.push(record);
        } else if (item.INFO_TYPE === '2') { // Punch / Card Data
            // Include ALL card data, no filtering for "abnormal"
            if (record.info) {
                result.punches.push(record);
            }
        }
    }
    
    // Sort by empId, then date desc
    const sortFn = (a: any, b: any) => {
        if (a.empId !== b.empId) {
            return a.empId.localeCompare(b.empId);
        }
        return b.date.localeCompare(a.date);
    };
    result.leaves.sort(sortFn);
    result.punches.sort(sortFn);

    return result;
  }

  static async getPersonalAttendance(lineUserId: string, year: string, month: string) {
    const creds = await AuthService.getUserCredentials(lineUserId);
    const rows = await HR104Adapter.getEmployeeCalendarList(creds, year, month);

    return rows.map((r: any) => ({
        date: r.QUERY_DATE,
        dayType: r.CALENDAR_NAME, // 工作日, 休息日...
        isWorkDay: r.IS_WORKDAY === '1',
        punchText: r.CARD_DATA_DATE, // 上班08:45 / 下班17:45
        holidayName: r.HOLIDAY_NAME,
        exceptionName: r.CARD_DATA_NAME // 異常資訊，如：忘記刷卡
    }));
  }

  static async checkMonthlyAttendance(lineUserId: string, year: string, month: string) {
    const data = await this.getPersonalAttendance(lineUserId, year, month);
    const today = new Date().toISOString().split('T')[0];
    
    const abnormalities = data.filter((d: any) => {
        if (d.date > today) return false; // Skip future
        
        // 1. Explicit Exception
        if (d.exceptionName) return true;

        // 2. Missing Punch on Workday
        if (d.isWorkDay) {
            // Check if punchText indicates missing data (e.g. "上班--", "下班--")
            // Or if it's completely empty? Usually 104 returns "上班-- / 下班--" for missing
            if (!d.punchText || d.punchText.includes('--')) return true;
        }
        
        return false;
    });

    return abnormalities;
  }

  static async getLeaveStatus(lineUserId: string) {
    const creds = await AuthService.getUserCredentials(lineUserId);
    const rawHtml = await HR104Adapter.getLeaveStatus(creds);
    
    // Parse HTML to JSON
    const $ = cheerio.load(rawHtml);
    const data: any[] = [];
    let currentLeave: any = null;

    $('table tr').each((_i, el) => {
        const tds = $(el).find('td');
        
        // Header Row: contains "假勤名稱" and spans 2 columns
        if (tds.length === 1 && $(tds[0]).attr('colspan') === '2') {
            const headerText = $(tds[0]).text().trim();
            if (headerText.includes('假勤名稱')) {
                if (currentLeave) data.push(currentLeave);
                currentLeave = {
                    name: headerText.replace(/^假勤名稱\s*[:：]?/, '').trim(),
                    total: '',
                    used: '',
                    balance: '',
                    expiry: ''
                };
            }
        } 
        // Detail Row: contains attribute name and value in two cells
        else if (tds.length === 2 && currentLeave) {
            const label = $(tds[0]).text().trim();
            const value = $(tds[1]).text().trim();
            
            if (label.includes('可休')) {
                const parts = value.match(/^(.*?)\s*\/\s*(\d{3,4}\/\d{1,2}\/\d{1,2})$/);
                currentLeave.total = parts ? parts[1].trim() : value;
                currentLeave.expiry = parts?.[2] || '';
            }
            else if (label.includes('已休')) currentLeave.used = value;
            else if (label.includes('剩餘')) currentLeave.balance = value;
        }
    });
    
    if (currentLeave) data.push(currentLeave);
    
    return data;
  }

  static async getAuditList(lineUserId: string, includeLeave = false) {
    const creds = await AuthService.getUserCredentials(lineUserId);
    const categories = await HR104Adapter.getApprovalCategories(creds);
    let allItems: any[] = [];
    for (const cat of categories) {
      if (parseInt(cat.wsdCount) > 0) {
        const list = await HR104Adapter.getApprovalList(creds, cat.WORKSHEET_ID);
        list.forEach((item: any) => item._category = cat.WorksheetName);
        allItems = allItems.concat(list);
      }
    }
    if (includeLeave) {
      // Keep the dashboard and scheduled reminders list-only. Bound the extra
      // requests on the review page, even when 104 stops responding.
      const pending = allItems.filter(item => /請假單/.test(item._category) && item.EnWorksheetDataID);
      const signal = AbortSignal.timeout(10000);
      const worker = async () => {
        while (pending.length && !signal.aborted) {
          const item = pending.shift();
          try {
            const html = await HR104Adapter.getApprovalShowData(creds, item.EnWorksheetDataID, signal);
            item.leave = parseApprovalLeave(html);
          } catch {
            item.leave = null;
          }
        }
      };
      await Promise.all([worker(), worker()]);
    }
    return allItems;
  }

  static async approveWorkflows(lineUserId: string, approvalKeys: string[], progressCallback?: (data: any) => void, actorLineUserId?: string) {
    const creds = await AuthService.getUserCredentials(lineUserId);
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
    let successCount = 0;
    let consecutiveNetFails = 0;
    const itemMs: number[] = [];
    const tBatch = Date.now();

    logger.info({ msg: 'Approval batch started', total: approvalKeys.length, empId: creds.dbUser.empId });
    if (progressCallback) progressCallback({ type: 'start', total: approvalKeys.length });

    for (const [index, key] of approvalKeys.entries()) {
        // 代理操作：每筆前重新確認授權仍有效（撤銷後立即停止）。本人 canActAs 短路、零成本。
        if (actorLineUserId && !(await DelegationService.canActAs(actorLineUserId, lineUserId, 'audit'))) {
            if (progressCallback) progressCallback({ type: 'progress', index: index + 1, total: approvalKeys.length, key, status: 'error', error: '代理授權已撤銷，停止後續' });
            break;
        }
        const tItem = Date.now();
        try {
            await HR104Adapter.approveWorkflow(creds, key);
            const ms = Date.now() - tItem;
            itemMs.push(ms);
            successCount++;
            consecutiveNetFails = 0;
            logger.info({ msg: 'Approval progress', index: index + 1, total: approvalKeys.length, ms, status: 'success' });
            if (progressCallback) progressCallback({ type: 'progress', index: index + 1, total: approvalKeys.length, key, status: 'success', ms });
        } catch (e: any) {
            const ms = Date.now() - tItem;
            itemMs.push(ms);
            logger.warn({ msg: 'Approval progress', index: index + 1, total: approvalKeys.length, ms, status: 'error', code: e.code, error: e.message });
            if (progressCallback) progressCallback({ type: 'progress', index: index + 1, total: approvalKeys.length, key, status: 'error', error: e.message, ms });

            // 熔斷：連續多筆都是「網路層」失敗，代表 104 當下整個不通，
            // 硬跑完剩下的只是白等（每筆都要耗掉逾時×重試）並持續捶對方。
            // 業務錯誤（例如單據已被簽核）不計入——那是個別單據的問題，不該中斷整批。
            if (NETWORK_ERROR_CODES.includes(e.code)) {
                consecutiveNetFails++;
                if (consecutiveNetFails >= MAX_CONSECUTIVE_NET_FAILS) {
                    logger.warn({ msg: 'Batch approval aborted: 104 unreachable', done: index + 1, total: approvalKeys.length });
                    if (progressCallback)
                        progressCallback({ type: 'progress', index: index + 1, total: approvalKeys.length, key, status: 'error',
                            error: `連續 ${consecutiveNetFails} 筆無法連線，已中止剩餘 ${approvalKeys.length - index - 1} 筆，請稍後再試` });
                    break;
                }
            } else {
                consecutiveNetFails = 0;
            }
        }
        if (index !== approvalKeys.length - 1) await sleep(ITEM_DELAY_MS);
    }

    if (successCount > 0) {
        await this.logUsage(creds.dbUser.id, 'AUDIT', successCount, `Keys: ${approvalKeys.length}`, actorLineUserId);
    }

    // 整批統計：把「104 到底花了多久」跟「我們自己 sleep 掉多久」分開，
    // 否則看到總時間只會知道慢，看不出慢在對方還是慢在自己。
    const totalMs = Date.now() - tBatch;
    const apiMs = itemMs.reduce((a, b) => a + b, 0);
    const sleepMs = Math.max(0, itemMs.length - 1) * ITEM_DELAY_MS;
    logger.info({
        msg: 'Approval batch finished',
        total: approvalKeys.length,
        processed: itemMs.length,
        success: successCount,
        failed: itemMs.length - successCount,
        totalMs,
        apiMs,
        sleepMs,
        avgItemMs: itemMs.length ? Math.round(apiMs / itemMs.length) : 0,
        maxItemMs: itemMs.length ? Math.max(...itemMs) : 0,
        minItemMs: itemMs.length ? Math.min(...itemMs) : 0,
    });

    if (progressCallback) progressCallback({ type: 'done', successCount, totalMs, apiMs, sleepMs });
  }

  static async getUsagesStats() {
    // 1. Get User Counts (Bound Users)
    const userGroups = await prisma.userBinding.groupBy({
        where: { encryptedToken: { not: '' } },
        by: ['companyId', 'internalCompanyId'],
        _count: { id: true }
    });

    const companyStats: Record<string, any> = {};

    // Initialize stats with user counts
    for (const g of userGroups) {
        if (!g.companyId) continue;
        const key = `${g.companyId}_${g.internalCompanyId || '?'}`;
        const companyName = await CompanyService.getCompanyName(g.companyId, g.internalCompanyId || '?');
        
        companyStats[key] = {
            companyId: g.companyId,
            companyName,
            internalId: g.internalCompanyId || '?',
            userCount: g._count.id,
            checkInTotal: 0,
            auditTotal: 0,
            scheduleTotal: 0
        };
    }

    // 2. Get Usage Logs
    const logs = await prisma.usageLog.findMany({
      include: { user: true }
    });

    for (const log of logs) {
      const u = log.user;
      if (!u.companyId) continue;
      
      const key = `${u.companyId}_${u.internalCompanyId || '?'}`;
      
      // If we have logs for a company that somehow has no current users (e.g. all unbound), create entry
      if (!companyStats[key]) {
          const companyName = await CompanyService.getCompanyName(u.companyId, u.internalCompanyId || '?');
          companyStats[key] = {
            companyId: u.companyId,
            companyName,
            internalId: u.internalCompanyId || '?',
            userCount: 0,
            checkInTotal: 0,
            auditTotal: 0,
            scheduleTotal: 0
          };
      }

      if (log.action === 'CHECK_IN') companyStats[key].checkInTotal += log.count;
      if (log.action === 'AUDIT') companyStats[key].auditTotal += log.count;
      if (log.action === 'SCHEDULE') companyStats[key].scheduleTotal += log.count;
    }

    return Object.values(companyStats);
  }

  private static async logUsage(userId: number, action: 'CHECK_IN' | 'AUDIT' | 'SCHEDULE' | 'SCHEDULE_TRIGGER', count: number, details?: string, actorLineUserId?: string) {
    try {
        // 解析實際操作者 id（代理時=操作者，本人時=該帳號本人）。未提供則為 null。
        let actorUserId: number | null = null;
        if (actorLineUserId) {
            const actor = await prisma.userBinding.findUnique({ where: { lineUserId: actorLineUserId } });
            actorUserId = actor?.id ?? null;
        }
        await prisma.usageLog.create({ data: { userId, action, count, details, actorUserId } });
    } catch (e) { logger.error({ err: e }, 'Log Usage failed'); }
  }
}
