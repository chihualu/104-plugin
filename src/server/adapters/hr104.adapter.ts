import { mergeCookies } from './hr104.cookies';
import axios from 'axios';
import https from 'https';
import tls from 'tls';
import { XMLParser } from 'fast-xml-parser';
import { logger } from '../utils/logger';

const BASE_URL = 'https://pro104.provision.com.tw:8443/wfmobileweb/Service/eHRFlowMobileService.asmx';
const parser = new XMLParser();

/**
 * 104 專用的 axios instance（含重試）。
 *
 * 為什麼需要：104 這個舊系統偶發性地慢或連不上（實測冷啟動可達 4.6 秒，一般 40ms）。
 * 原本每個呼叫都是「15 秒逾時就直接放棄、零重試」，所以只要 104 抖一下，
 * 使用者看到的就是簽核／打卡失敗——這正是「簽核執行中 (1/17) 失敗」的成因。
 */
/**
 * 連線建立逾時：TCP + TLS 握手完成的期限。
 * 104 正常握手 16~64ms，3 秒已經非常寬鬆。連不上就該快速失敗——批次簽核 17 筆時，
 * 每筆多等的秒數會被放大 17 倍。
 */
const CONNECT_TIMEOUT_MS = 3000;
/**
 * 資料閒置逾時：連上之後，兩次收到資料之間最多可以停多久。
 * 104 正常回應 40~140ms，實測最慢的冷啟動 4.6 秒；設 15 秒是給它足夠的寬容度，
 * 因為連線既然已經建立，慢通常代表對方正在處理而不是壞掉，等下去比重來划算。
 */
const READ_TIMEOUT_MS = 15000;

function timeoutError(code: string, message: string): NodeJS.ErrnoException {
  const e: NodeJS.ErrnoException = new Error(message);
  e.code = code;
  return e;
}

/**
 * 把「連線逾時」和「資料逾時」分開的 agent。
 *
 * axios 只有單一個 `timeout` 選項（在 Node 端是 socket 閒置逾時），連線階段和等待回應
 * 階段共用同一個門檻，而且它不是總時長上限——只要有零星位元組進來就會重置。
 * 這裡改由 agent 自己控制：握手前用 CONNECT_TIMEOUT_MS，secureConnect 之後切換成
 * READ_TIMEOUT_MS。axios 那邊的 timeout 必須設 0，否則它會在 'socket' 事件上
 * 覆寫掉我們設的值。
 *
 * ⚠️ 兩種逾時刻意丟出不同的 code，這關係到重試安全：
 *   - 連線逾時 → ETIMEDOUT：一個 byte 都還沒送出，重送絕對安全。
 *   - 資料逾時 → ECONNABORTED：請求已經送出去了，104 可能已經處理完成，
 *     所以只有唯讀端點能重試（見下方 MUTATING 清單）。若這裡也丟 ETIMEDOUT，
 *     /Approval、/InsertCardData 就會被誤判成可安全重送 → 重複簽核／重複打卡。
 */
class Agent104 extends https.Agent {
  createConnection(options: any, callback?: any): any {
    const socket = tls.connect(options, callback);

    // 連線階段必須用「自己的 setTimeout」而不是 socket.setTimeout()：
    // tls.connect() 回傳的 TLSSocket 包著底層 net.Socket，TCP 握手完成前 socket 的
    // 閒置計時器還沒掛上去，設了也不會觸發（實測黑洞 IP 等滿 21 秒才由 OS 回錯，
    // 3 秒的 socket.setTimeout 完全沒作用）。
    const connectTimer = setTimeout(() => {
      socket.destroy(timeoutError('ETIMEDOUT', `104 connect timeout after ${CONNECT_TIMEOUT_MS}ms`));
    }, CONNECT_TIMEOUT_MS);
    connectTimer.unref(); // 別讓這個計時器拖住行程結束

    socket.once('secureConnect', () => {
      clearTimeout(connectTimer);
      // 握手完成後才換手：這個階段 socket.setTimeout 的閒置計時是可靠的。
      socket.setTimeout(READ_TIMEOUT_MS);
    });
    socket.once('close', () => clearTimeout(connectTimer));

    socket.on('timeout', () => {
      socket.destroy(timeoutError('ECONNABORTED', `104 read timeout after ${READ_TIMEOUT_MS}ms`));
    });

    return socket;
  }
}

const client104 = axios.create({
  // 必須是 0：逾時全交給 Agent104 控制，否則 axios 會覆寫 socket 上的設定。
  timeout: 0,
  httpsAgent: new Agent104(),
});

/**
 * 會改變狀態的端點：逾時後**不可**重試。
 * 逾時代表請求可能已經送達 104 並生效了，重送會變成重複打卡／重複簽核。
 * 這些端點只在「連線階段就失敗」（一個 byte 都沒送出）時才重試。
 */
const MUTATING = ['/Approval', '/InsertCardData', '/RequestFormApply', '/Verification', '/Login'];

/** 連線建立階段的失敗——尚未送出任何資料，重送必定安全。 */
const CONNECT_ERRORS = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT'];

/** 總嘗試次數（含第一次）。設 2 = 原始請求 + 最多 1 次重試。 */
const MAX_ATTEMPTS = 2;

/** 從 URL 取出端點名稱（.../eHRFlowMobileService.asmx/Approval → Approval）。 */
function epName(url?: string): string {
  return String(url || '').split('/').pop() || '?';
}

// ── 計時：每一次 104 呼叫都留下耗時紀錄，事後才有辦法回頭檢討「為什麼很慢」。
// __t0 只在第一次設定，所以重試時記錄的是「含重試的總耗時」而不是最後一次的耗時。
client104.interceptors.request.use((cfg: any) => {
  if (!cfg.__t0) cfg.__t0 = Date.now();
  return cfg;
});

const samples: { ms: number; failed: boolean }[] = [];
function recordCall(start: number, failed: boolean) {
  if (!start) return;
  samples.push({ ms: Date.now() - start, failed });
  if (samples.length > 100) samples.shift();
}
export function recentCalls() {
  const total = samples.length;
  return {
    total, errors: samples.filter(sample => sample.failed).length,
    averageMs: total ? Math.round(samples.reduce((sum, sample) => sum + sample.ms, 0) / total) : 0
  };
}

client104.interceptors.response.use(
  (res: any) => {
    const cfg: any = res.config || {};
    recordCall(cfg.__t0, false);
    logger.info({
      msg: '104 call',
      ep: epName(cfg.url),
      ms: cfg.__t0 ? Date.now() - cfg.__t0 : undefined,
      status: res.status,
      bytes: typeof res.data === 'string' ? res.data.length : undefined,
      retries: cfg.__retryCount ?? 0,
    });
    return res;
  },
  (error: any) => {
    const cfg: any = error?.config || {};
    recordCall(cfg.__t0, true);
    logger.warn({
      msg: '104 call failed',
      ep: epName(cfg.url),
      ms: cfg.__t0 ? Date.now() - cfg.__t0 : undefined,
      code: error?.code,
      status: error?.response?.status,
      retries: cfg.__retryCount ?? 0,
      error: error?.message,
    });
    return Promise.reject(error);
  },
);

client104.interceptors.response.use(undefined, async (error: any) => {
  const cfg = error?.config;
  if (!cfg || cfg.scheduledPunch) throw error;

  const attempt = (cfg.__retryCount ?? 0) + 1;
  if (attempt >= MAX_ATTEMPTS) throw error;

  const isConnect = CONNECT_ERRORS.includes(error.code);
  // ECONNABORTED = axios 自己的逾時：請求可能已送達，只有唯讀端點能安全重試。
  const isTimeout = error.code === 'ECONNABORTED';
  const isMutating = MUTATING.some((ep) => String(cfg.url || '').includes(ep));
  const retryable = isConnect || (isTimeout && !isMutating);
  if (!retryable) throw error;

  cfg.__retryCount = attempt;
  const wait = 400 * attempt + Math.floor(Math.random() * 400);
  logger.warn({ msg: '104 request retry', url: cfg.url, attempt, code: error.code, waitMs: wait });
  await new Promise((r) => setTimeout(r, wait));
  return client104.request(cfg);
});

export interface AuthParams {
  token: string;
  companyId: string;
  internalId: string;
  empId: string;
  cookies?: string | null;
  saveCookies?: (headers?: string[] | string) => Promise<string>;
}

export class HR104Adapter {
  private static getAxiosConfig(cookies?: string | null) {
    const config: any = {
      headers: { 
        'Content-Type': 'application/x-www-form-urlencoded', 
        'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
        'Origin': 'https://pro104.provision.com.tw:8443',
        'Referer': 'https://pro104.provision.com.tw:8443/wfmobileweb/Default.aspx',
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'Accept-Language': 'zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7'
      }
      // 逾時不在這裡設：交給 client104 instance（20s + 重試）統一控制。
      // 這裡若再寫 timeout 會蓋掉 instance 的值。
    };
    cookies = mergeCookies(cookies);
    if (cookies) {
      config.headers['Cookie'] = cookies;
    }
    return config;
  }

  static async login(groupUBINo: string, companyID: string, empId: string, password: string) {

    const params = new URLSearchParams();
    params.append('groupUBINo', groupUBINo);
    params.append('companyID', companyID);
    params.append('account', empId);
    params.append('credential', password);
    params.append('language', 'zh-tw');

    try {
        const response = await client104.post(`${BASE_URL}/Login`, params.toString(), this.getAxiosConfig());
        const jsonObj = parser.parse(response.data);
        const result = jsonObj.FunctionExecResult;

        if (result && result.IsSuccess === true) {
            const cookies = mergeCookies(null, response.headers['set-cookie']);
            logger.info({ msg: 'Login success', hasCookies: !!cookies });
            return { token: result.ReturnObject, cookies };
        } else {
            throw new Error(result?.ReturnMessage || 'Login failed');
        }
    } catch (e: any) {
        logger.error({ msg: 'Login 104 failed', error: e.message });
        throw new Error('External Service Error: Login failed');
    }
  }

  static async getCompanyList(groupUBINo: string) {
    const params = new URLSearchParams();
    params.append('groupUBINo', groupUBINo);
    const response = await client104.post(`${BASE_URL}/GetComapnyList`, params.toString(), this.getAxiosConfig());
    const jsonObj = parser.parse(response.data);
    try {
      return JSON.parse(jsonObj.string).Tables[0].Rows;
    } catch (e) { return []; }
  }

  static async getRequestWorksheets(auth: AuthParams) {
    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('language', 'zh-tw');

    const response = await client104.post(`${BASE_URL}/GetRequestListByWorksheet`, params.toString(), this.getAxiosConfig(auth.cookies));
    const jsonObj = parser.parse(response.data);
    const rawJson = jsonObj.FunctionExecResult?.ReturnObject;
    if (!rawJson) return [];
    try { return JSON.parse(rawJson).Tables[0].Rows || []; } catch (e) { return []; }
  }

  static async getEmployeeCalendarList(auth: AuthParams, year: string, month: string) {
    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('QUERY_YEAR', year);
    params.append('QUERY_MONTH', month);
    params.append('LANG', 'zh-tw');

    try {
        const response = await client104.post(`${BASE_URL}/GetEmployeeCalendarList`, params.toString(), this.getAxiosConfig(auth.cookies));
        const jsonObj = parser.parse(response.data);
        if (jsonObj.FunctionExecResult?.IsSuccess === false) {
            logger.error({ msg: 'GetEmployeeCalendarList API error', error: jsonObj.FunctionExecResult.ReturnMessage });
            return [];
        }
        const rawJson = jsonObj.FunctionExecResult?.ReturnObject;
        if (!rawJson) {
            logger.warn({ msg: 'GetEmployeeCalendarList empty ReturnObject' });
            return [];
        }

        const parsedData = JSON.parse(rawJson);
        
        return parsedData.Tables[0].Rows || [];
    } catch (e: any) {
        logger.error({ msg: 'GetEmployeeCalendarList request failed', error: e.message });
        return [];
    }
  }

  static async getSubordinateCalendarList(auth: AuthParams, year: string, month: string) {
    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('QUERY_YEAR', year);
    params.append('QUERY_MONTH', month);

    try {
        const response = await client104.post(`${BASE_URL}/GetSubordinateCalendarList`, params.toString(), this.getAxiosConfig(auth.cookies));
        const jsonObj = parser.parse(response.data);
        if (jsonObj.FunctionExecResult?.IsSuccess === false) {
            logger.error({ msg: 'GetSubordinateCalendarList API error', error: jsonObj.FunctionExecResult.ReturnMessage });
            return [];
        }
        const rawJson = jsonObj.FunctionExecResult?.ReturnObject;
        if (!rawJson) return [];
        return JSON.parse(rawJson).Tables[0].Rows || [];
    } catch (e: any) {
        logger.error({ msg: 'GetSubordinateCalendarList request failed', error: e.message });
        return [];
    }
  }

  static async getSubordinateCalendarDetail(auth: AuthParams, year: string, month: string, day: string) {
    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('QUERY_YEAR', year);
    params.append('QUERY_MONTH', month);
    params.append('QUERY_DAY', day);
    params.append('LANG', 'zh-tw');

    let retries = 2;
    while (retries >= 0) {
        try {
            const response = await client104.post(`${BASE_URL}/GetSubordinateCalendarDetail`, params.toString(), this.getAxiosConfig(auth.cookies));
            const jsonObj = parser.parse(response.data);
            if (jsonObj.FunctionExecResult?.IsSuccess === false) {
                throw new Error(jsonObj.FunctionExecResult.ReturnMessage || 'API Error');
            }
            const rawJson = jsonObj.FunctionExecResult?.ReturnObject;
            if (!rawJson) return [];
            return JSON.parse(rawJson).Tables[0].Rows || [];
        } catch (e: any) {
            if (retries === 0) {
                logger.error({ msg: `GetSubordinateCalendarDetail failed after retries for ${year}-${month}-${day}`, error: e.message });
                return [];
            }
            logger.warn({ msg: `Retrying GetSubordinateCalendarDetail for ${year}-${month}-${day}...`, attemptsLeft: retries });
            retries--;
            await new Promise(r => setTimeout(r, 300));
        }
    }
    return [];
  }

  static async applyCheckInForm(auth: AuthParams, payload: { worksheetId: string, date: string, startTime: string, endTime: string, reason: string }) {
    
    const formVars = {
        WorksheetId: payload.worksheetId,
        STARTDATE: payload.startTime ? payload.date : "",
        STARTTIME: payload.startTime,
        LEAVE_ID_1: "<=VALUE][NAME=>請選擇",
        ENDDATE: payload.endTime ? payload.date : "",
        ENDTIME: payload.endTime,
        LEAVE_ID_2: "<=VALUE][NAME=>請選擇",
        LEAVE_REASON: payload.reason || "補打卡",
        FILE_UPLOAD: ""
    };

    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('language', 'zh-tw');
    params.append('formVars', JSON.stringify(formVars));
    params.append('fileuploadid', '');

    const response = await client104.post(`${BASE_URL}/RequestFormApply`, params.toString(), this.getAxiosConfig(auth.cookies));
    const jsonObj = parser.parse(response.data);
    if (jsonObj.FunctionExecResult?.IsSuccess === true) return true;
    else throw new Error(jsonObj.FunctionExecResult?.ReturnMessage || 'Apply failed');
  }

  static async insertCard(auth: AuthParams, payload: { lat: number, lng: number, address?: string, memo?: string }, scheduledPunch = false) {

    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('language', 'zh-tw');
    params.append('latitude', payload.lat.toString());
    params.append('longitude', payload.lng.toString());
    params.append('address', payload.address || '');
    params.append('memo', payload.memo || '');
    params.append('mobile_info', '');
    params.append('locationID', '0');
    params.append('Offset', '0');
    params.append('temperature', '');

    // Scheduled punches use the durable task retry budget only.
    const config = { ...this.getAxiosConfig(auth.cookies), scheduledPunch };
    const response = await client104.post(`${BASE_URL}/InsertCardData`, params.toString(), config);
    const jsonObj = parser.parse(response.data);
    if (jsonObj.FunctionExecResult?.IsSuccess === true) return true;
    else throw new Error(jsonObj.FunctionExecResult?.ReturnMessage || 'Check-in failed');
  }

  private static async salaryRequest(
    auth: AuthParams,
    endpoint: 'Verification' | 'GetEmpSalaryYear' | 'GetEmpSalaryName' | 'GetEmpSalaryData',
    fields: Record<string, string> = {}
  ): Promise<any[]> {
    const verify = endpoint === 'Verification';
    const params = new URLSearchParams({
      key: auth.token, groupUBINo: auth.companyId, companyID: auth.internalId, account: auth.empId,
      ...(verify ? {} : fields), language: 'zh-tw', ...(verify ? fields : {})
    });
    const previous = auth.cookies;
    const config = this.getAxiosConfig(previous);
    Object.assign(config.headers, {
      Accept: 'application/xml, text/xml, */*; q=0.01',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'Accept-Language': 'zh-TW,zh-Hant;q=0.9',
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      Referer: config.headers.Origin + '/wfmobileweb/' + (verify ? 'verification.htm' : 'GetEmpSalarylist.htm')
    });
    // Never forward HR credentials to a redirect target.
    config.maxRedirects = 0;
    const fail = (reason: string, status = 502, upstreamStatus?: number): never => {
      logger.warn({ msg: 'Salary request rejected', endpoint, reason, upstreamStatus, hasCookie: !!config.headers.Cookie });
      throw Object.assign(new Error(reason), { status, salaryCode: reason });
    };
    const response = await client104.post(BASE_URL + '/' + endpoint, params.toString(), config)
      .catch(err => {
        const status = err.response?.status;
        if (status === 401 || status === 403) return fail('SALARY_SESSION', 403, status);
        return fail(status === 404 ? 'SALARY_NOT_FOUND' : 'SALARY_UPSTREAM', 502, status);
      });
    let result;
    try { result = parser.parse(response.data)?.FunctionExecResult; }
    catch { return fail('SALARY_FORMAT'); }
    if (result?.IsSuccess === false) {
      const message = String(result.ReturnMessage || '');
      if (/登入|逾時|session|expired/i.test(message)) return fail('SALARY_SESSION', 403);
      if (verify && /驗證碼.{0,8}(錯誤|不正確|不符)|invalid code|incorrect code/i.test(message))
        return fail('SALARY_CODE', 422);
      return fail('SALARY_REJECTED', 422);
    }
    if (result?.IsSuccess !== true) return fail('SALARY_FORMAT');

    const incoming = response.headers['set-cookie'];
    const next = mergeCookies(previous, incoming);
    logger.info({ msg: 'Salary session', endpoint, hasCookie: !!config.headers.Cookie,
      receivedCookie: !!incoming?.length, changed: next !== (previous ?? '') });
    if (next !== (previous ?? '')) {
      auth.cookies = auth.saveCookies ? await auth.saveCookies(incoming) : next;
    }
    if (verify) return [];
    let rows;
    try { rows = JSON.parse(result.ReturnObject)?.Tables?.[0]?.Rows; }
    catch { return fail('SALARY_FORMAT'); }
    if (!Array.isArray(rows)) return fail('SALARY_FORMAT');
    return rows;
  }

  static async verifySalaryCode(auth: AuthParams, code: string) {
    await this.salaryRequest(auth, 'Verification', { code });
  }

  static getSalaryYears(auth: AuthParams) {
    return this.salaryRequest(auth, 'GetEmpSalaryYear');
  }

  static getSalaryList(auth: AuthParams, year: string) {
    return this.salaryRequest(auth, 'GetEmpSalaryName', { year });
  }

  static async getSalaryDetail(auth: AuthParams, id: string) {
    const rows = await this.salaryRequest(auth, 'GetEmpSalaryData', { SALARY_CLOSE_ID: id });
    return rows[0]?.ShowData ?? '';
  }

  static async getLeaveStatus(auth: AuthParams) {
    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('language', 'zh-tw');

    const response = await client104.post(`${BASE_URL}/GetEmpLeaveOp`, params.toString(), this.getAxiosConfig(auth.cookies));
    const jsonObj = parser.parse(response.data);
    const rawJson = jsonObj.FunctionExecResult?.ReturnObject;
    if (!rawJson) throw new Error('No leave data found');
    try {
      const rows = JSON.parse(rawJson).Tables[0].Rows;
      return rows.length > 0 ? rows[0].ShowData : '';
    } catch (e) { throw new Error('Parse leave data failed'); }
  }

  // Approval methods...
  static async getApprovalCategories(auth: AuthParams) {
    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('language', 'zh-tw');
    params.append('viewID', '');
    params.append('EmpName', '');
    params.append('startDate', '2000/01/01');
    params.append('endDate', '2050/12/31');
    params.append('worksheetID', '');
    params.append('empID', '');
    params.append('pointStatus', '0');

    const response = await client104.post(`${BASE_URL}/GetApprovalCountGroupByWorksheet`, params.toString(), this.getAxiosConfig(auth.cookies));
    const jsonObj = parser.parse(response.data);
    const rawJson = jsonObj.FunctionExecResult?.ReturnObject;
    if (!rawJson) return [];
    try { return JSON.parse(rawJson).Tables[0].Rows || []; } catch (e) { return []; }
  }

  static async getApprovalList(auth: AuthParams, worksheetId: string) {
    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('language', 'zh-tw');
    params.append('viewID', '');
    params.append('EmpName', '');
    params.append('empID', '');
    params.append('startDate', '2000/01/01');
    params.append('endDate', '2050/12/31');
    params.append('worksheetID', worksheetId);
    params.append('pointStatus', '0');
    params.append('pageIndex', '0');
    params.append('pageSize', '100');
    params.append('sort', 'WORKSHEET_DATA_ID DESC');

    const response = await client104.post(`${BASE_URL}/GetApprovalListByWorksheet`, params.toString(), this.getAxiosConfig(auth.cookies));
    const jsonObj = parser.parse(response.data);
    const rawJson = jsonObj.FunctionExecResult?.ReturnObject;
    if (!rawJson) return [];
    try {
      const tables = JSON.parse(rawJson).Tables;
      return tables.length > 1 ? (tables[1].Rows || []) : [];
    } catch (e) { return []; }
  }

  static async getApprovalKey(auth: AuthParams, wsdID: string) {
    const row = await this.approvalRow(auth, wsdID);
    if (!row.ApprovalKey) throw new Error('No ApprovalKey found');
    return row.ApprovalKey;
  }

  static async getApprovalShowData(auth: AuthParams, wsdID: string, signal: AbortSignal): Promise<string> {
    const row = await this.approvalRow(auth, wsdID, signal);
    return typeof row.ShowData === 'string' ? row.ShowData : '';
  }

  private static async approvalRow(auth: AuthParams, wsdID: string, signal?: AbortSignal) {
    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('language', 'zh-tw');
    params.append('wsdID', wsdID);

    const response = await client104.post(`${BASE_URL}/GetWSDShowDataByID`, params.toString(), { ...this.getAxiosConfig(auth.cookies), signal });
    const jsonObj = parser.parse(response.data);
    const rawJson = jsonObj.FunctionExecResult?.ReturnObject;
    if (!rawJson) throw new Error('Failed to get detail data');
    try {
      const rows = JSON.parse(rawJson).Tables[0].Rows;
      if (Array.isArray(rows) && rows.length > 0) return rows[0];
      throw new Error('No ApprovalKey found');
    } catch (e) { throw new Error('Parse detail failed'); }
  }

  static async approveWorkflow(auth: AuthParams, approvalKey: string) {
    // We assume the caller might pass wsdID as approvalKey initially, so we resolve it first
    // 分段計時：一筆簽核其實是兩次 104 呼叫（先查明細取 ApprovalKey，再送簽核），
    // 分開記錄才看得出慢在哪一段。
    let realKey = '';
    const tKey = Date.now();
    try {
        realKey = await this.getApprovalKey(auth, approvalKey);
    } catch (e: any) {
        const err: any = new Error(`Get ApprovalKey failed: ${e.message}`);
        err.code = e.code; // 保留網路錯誤碼，讓上層的重試／熔斷判斷仍然成立
        throw err;
    }
    const keyMs = Date.now() - tKey;

    const params = new URLSearchParams();
    params.append('key', auth.token);
    params.append('groupUBINo', auth.companyId);
    params.append('companyID', auth.internalId);
    params.append('account', auth.empId);
    params.append('language', 'zh-tw');
    params.append('approvalKey', realKey);
    params.append('comment', '同意');

    const tApprove = Date.now();
    const response = await client104.post(`${BASE_URL}/Approval`, params.toString(), this.getAxiosConfig(auth.cookies));
    const approveMs = Date.now() - tApprove;
    const jsonObj = parser.parse(response.data);
    const ok = jsonObj.FunctionExecResult?.IsSuccess === true;
    logger.info({ msg: 'Approval item timing', keyMs, approveMs, totalMs: keyMs + approveMs, ok });
    if (ok) return true;
    else throw new Error(jsonObj.FunctionExecResult?.ReturnMessage || 'Approval failed');
  }

  static unescapeHTML(str: string) {
    return str.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  }
}
