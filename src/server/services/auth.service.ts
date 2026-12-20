import { createHash, randomUUID } from 'node:crypto';
import { deviceLifetime, sessionSeconds, type browserDevice } from '../middleware/session';
import { PrismaClient, Prisma, type UserBinding } from '@prisma/client';
import { seal, open } from '../encryption';
import { HR104Adapter } from '../adapters/hr104.adapter';
import { CompanyService } from './company.service';
import { lockEmployee } from './employeeLock';
import jwt from 'jsonwebtoken';
import { logger } from '../utils/logger';

const prisma = new PrismaClient();

if (!process.env.JWT_SECRET) {
  logger.error('CRITICAL ERROR: JWT_SECRET is not defined. The application cannot start safely.');
  process.exit(1);
}

const JWT_SECRET = process.env.JWT_SECRET;
const RENEW_WINDOW = 86400;
const MAX_SESSION = 30 * 86400;
const AUDIENCE = 'ehr-session-v2';
type BrowserDevice = ReturnType<typeof browserDevice>;

export interface LoginClaims {
  jti: string;
  lineUserId: string;
  bindingId: number;
  version: number;
  iat: number;
  exp: number;
}

function readClaims(token: string): LoginClaims | null {
  if (!token) return null;
  try {
    const value = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'], audience: AUDIENCE });
    if (typeof value === 'string' || typeof value.lineUserId !== 'string' ||
        !Number.isInteger(value.bindingId) || !Number.isInteger(value.version) ||
        !Number.isInteger(value.exp) || !Number.isInteger(value.iat) ||
        typeof value.jti !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.jti)) return null;
    return value as LoginClaims;
  } catch { return null; }
}

export class AuthService {
  private static async detach(tx: Prisma.TransactionClient, id: number) {
    await tx.scheduledTask.updateMany({
      where: { userId: id, status: 'PENDING' },
      data: { status: 'CANCELLED', cancelledBy: id, result: '解除綁定' }
    });
    if (await tx.scheduledTask.count({ where: { userId: id, status: 'RUNNING' } })) {
      throw Object.assign(new Error('打卡執行中，請稍後再解除綁定'), { status: 409 });
    }
    await tx.delegation.updateMany({
      where: { OR: [{ granterId: id }, { granteeId: id }] }, data: { active: false }
    });
    await tx.pushDevice.deleteMany({ where: { owner: id } });
    await tx.loginSession.deleteMany({ where: { bindingId: id } });
    await tx.loginDevice.deleteMany({ where: { bindingId: id } });
    await tx.noticePreference.deleteMany({ where: { owner: id } });
    await tx.notice.updateMany({ where: { owner: id, retryAt: { not: null } },
      data: { retryAt: null, outcome: '已取消' } });
    await tx.userBinding.update({ where: { id }, data: {
      encryptedToken: '', cookies: null, iv: '', sessionVersion: { increment: 1 }
    } });
  }

  static async unbind(lineUserId: string, version: number) {
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "UserBinding" WHERE "lineUserId" = ${lineUserId} FOR UPDATE`;
      const current = await tx.userBinding.findUniqueOrThrow({ where: { lineUserId } });
      if (current.sessionVersion !== version) throw Object.assign(new Error('請重新登入'), { status: 401 });
      await this.detach(tx, current.id);
    });
  }

  static async bindUser(lineUserId: string, payload: any, previousToken = '', device?: BrowserDevice) {
    const { groupUBINo, companyID, empId, password } = payload;
    
    // Verify credentials with 104
    // Now returns { token, cookies }
    const loginResult = await HR104Adapter.login(groupUBINo, companyID, empId, password);
    const token = typeof loginResult === 'string' ? loginResult : loginResult.token;
    const cookies = typeof loginResult === 'string' ? null : loginResult.cookies;

    if (!token) throw new Error('Missing HR session');
    const encryptedData = seal(token, lineUserId, 'token');

    const jwtToken = await prisma.$transaction(async tx => {
      await lockEmployee(tx, groupUBINo, companyID, empId);
      await tx.$queryRaw`SELECT id FROM "UserBinding" WHERE "lineUserId" = ${lineUserId} FOR UPDATE`;
      const current = await tx.userBinding.findUnique({ where: { lineUserId } });
      const refreshing = current?.encryptedToken && current.companyId === groupUBINo &&
        current.internalCompanyId === companyID && current.empId === empId;
      if (!refreshing && await tx.userBinding.findFirst({
        where: { companyId: groupUBINo, internalCompanyId: companyID, empId, encryptedToken: { not: '' } },
        select: { id: true }
      })) throw Object.assign(new Error('此員編已有有效綁定，請先確認原帳號。'), { status: 409 });
      const data = { companyId: groupUBINo, internalCompanyId: companyID, empId, encryptedToken: encryptedData, iv: "v1", cookies: cookies ? seal(cookies, lineUserId, "cookie") : null };
      if (current) {
        const changed = current.companyId !== groupUBINo || current.internalCompanyId !== companyID || current.empId !== empId;
        if (!changed) {
          const user = await tx.userBinding.update({ where: { id: current.id }, data });
          // A renewed HR credential invalidates all salary grants, including in-flight verification.
          await tx.loginSession.updateMany({ where: { bindingId: user.id },
            data: { salaryGrant: null, salaryCookies: null, salaryUntil: null } });
          return this.issueSession(tx, user, previousToken, device);
        }
        if (current.encryptedToken) {
          throw Object.assign(new Error('請先從個人資訊解除原帳號綁定，再切換工號'), { status: 409 });
        }
        await this.detach(tx, current.id);
        // Preserve historical records under a separate, inactive identity.
        await tx.userBinding.update({ where: { id: current.id }, data: { lineUserId: 'archived-' + current.id } });
      }
      const user = await tx.userBinding.create({ data: { lineUserId, ...data } });
      return this.issueSession(tx, user, previousToken, device);
    });

    return { message: 'Binding successful', token: jwtToken };
  }

  static async getBindingStatus(lineUserId: string, freshLineLogin: boolean, previousToken: string, device?: BrowserDevice) {
    const user = await prisma.userBinding.findUnique({
      where: { lineUserId },
      include: { logs: true }
    });

    if (user?.encryptedToken) {
      const checkInCount = user.logs.filter((l: any) => l.action === 'CHECK_IN').reduce((acc, cur) => acc + cur.count, 0);
      const auditCount = user.logs.filter((l: any) => l.action === 'AUDIT').reduce((acc, cur) => acc + cur.count, 0);
      const scheduledTasksCount = user.logs.filter((l: any) => l.action === 'SCHEDULE').reduce((acc, cur) => acc + cur.count, 0);
      
      const companyName = await CompanyService.getCompanyName(user.companyId!, user.internalCompanyId!);
      // Background checks must never mint a second session from a cookie.
      const token = freshLineLogin
        ? await prisma.$transaction(tx => this.issueSession(tx, user, previousToken, device))
        : undefined;

      return {
        isBound: true,
        token,
        empId: user.empId,
        companyId: user.companyId,
        companyName,
        internalId: user.internalCompanyId,
        stats: { checkIn: checkInCount, audit: auditCount, scheduledTasks: scheduledTasksCount }
      };
    } else {
      if (freshLineLogin) await this.logout(previousToken);
      return { isBound: false };
    }
  }
  
  static async getUserCredentials(lineUserId: string) {
    const user = await prisma.userBinding.findUnique({ where: { lineUserId } });
    if (!user || !user.companyId || !user.internalCompanyId || !user.empId) {
        throw new Error('User not bound');
    }
    let token: string;
    try {
      token = open(user.encryptedToken, lineUserId, 'token');
    } catch {
      // ENCRYPTION_KEY 換過（或遺失）→ 舊密文永遠解不開。
      // 這不是伺服器故障，而是「這筆綁定已失效」，所以回 403：
      // 前端的全域攔截器看到 403 會自動把使用者導到綁定頁重新輸入 104 帳密。
      //
      // 刻意不刪除這一列：bindUser 是以 lineUserId upsert，重新綁定會就地覆寫
      // encryptedToken/iv 而列 id 不變，因此排程、使用紀錄、代理授權全部保留。
      logger.warn({ msg: 'Stale binding: token undecryptable, forcing re-bind', empId: user.empId });
      const err: any = new Error('綁定已失效，請重新綁定您的 104 帳號');
      err.status = 403;
      throw err;
    }
    return {
        token,
        companyId: user.companyId,
        internalId: user.internalCompanyId,
        empId: user.empId,
        cookies: user.cookies ? open(user.cookies, lineUserId, 'cookie') : null,
        dbUser: user
    };
  }

  private static async issueSession(tx: Prisma.TransactionClient, user: UserBinding, previousToken: string, device?: BrowserDevice) {
    // Serialize issue, recognition and logout-all for this binding. A stale
    // check-binding response must not create a session after the binding changed.
    const locked = await tx.$queryRaw<Array<{id: number}>>`SELECT id FROM "UserBinding"
      WHERE id = ${user.id} AND "sessionVersion" = ${user.sessionVersion}
      AND "lineUserId" = ${user.lineUserId} AND "encryptedToken" <> '' FOR UPDATE`;
    if (!locked.length) throw Object.assign(new Error('請重新登入'), { status: 401 });
    await this.logout(previousToken, tx);
    const now = new Date();
    const publicId = randomUUID();
    const deviceHash = device && createHash('sha256').update(user.id + ':' + device.key).digest('hex');
    let newDevice = false;
    if (deviceHash && device) {
      const known = await tx.loginDevice.findUnique({ where: { deviceHash } });
      newDevice = !known || now.getTime() - known.lastLoginAt.getTime() >= deviceLifetime;
      await tx.loginDevice.upsert({
        where: { deviceHash },
        create: { deviceHash, bindingId: user.id, lastLoginAt: now },
        update: { lastLoginAt: now }
      });
      await tx.loginSession.deleteMany({ where: { bindingId: user.id, deviceHash } });
      if (newDevice) {
        const time = now.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
        // The existing outbox delivers and retries after commit. No external I/O during login.
        await tx.notice.create({ data: {
          owner: user.id, event: 'newDevice', channel: 'line', outcome: '待發送', retryAt: now,
          body: ['104 小幫手｜新裝置登入', device.label + ' · ' + publicId.slice(0, 8), time + '（台北時間）',
            '若非本人操作，請到「個人資訊」的「登入裝置」登出該裝置，並檢查 LINE 帳號安全。'].join('\n')
        } });
      }
    }
    const jti = randomUUID();
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + sessionSeconds;
    await tx.loginSession.create({ data: {
      id: jti, publicId, bindingId: user.id, expiresAt: new Date(exp * 1000),
      deviceHash, deviceLabel: device?.label ?? '其他裝置', createdAt: now, lastSeenAt: now, newDevice
    } });
    return jwt.sign({ jti, iat, exp, lineUserId: user.lineUserId, bindingId: user.id,
      version: user.sessionVersion }, JWT_SECRET, { algorithm: 'HS256', audience: AUDIENCE });
  }

  static async verifyToken(token: string, renew?: (token: string, lifetime: number) => void, expectedUid?: string) {
    const claims = readClaims(token);
    if (!claims || (expectedUid !== undefined && claims.lineUserId !== expectedUid)) throw new Error('Invalid Token');
    const active = await prisma.loginSession.findFirst({
      where: { id: claims.jti, bindingId: claims.bindingId, expiresAt: { gt: new Date() },
        binding: { lineUserId: claims.lineUserId, sessionVersion: claims.version, encryptedToken: { not: '' } } },
      select: { id: true, lastSeenAt: true, createdAt: true, expiresAt: true }
    });
    if (!active) throw new Error('Invalid Token');
    const now = Math.floor(Date.now() / 1000);
    const deadline = Math.floor(active.createdAt.getTime() / 1000) + MAX_SESSION;
    if (now >= deadline || now >= claims.exp) throw new Error('Invalid Token');

    if (renew && claims.exp - now <= RENEW_WINDOW && claims.exp < deadline) {
      // Keep the original session ID, device and salary authorization intact.
      // Concurrent requests and lost responses can reuse the persisted expiry.
      let exp = Math.floor(active.expiresAt.getTime() / 1000);
      if (exp === claims.exp) {
        const target = Math.min(now + sessionSeconds, deadline);
        const updated = await prisma.loginSession.updateMany({
          where: { id: active.id, expiresAt: active.expiresAt },
          data: { expiresAt: new Date(target * 1000), lastSeenAt: new Date() }
        });
        if (updated.count) exp = target;
        else {
          const current = await prisma.loginSession.findUnique({
            where: { id: active.id }, select: { expiresAt: true }
          });
          if (!current) throw new Error('Invalid Token');
          exp = Math.floor(current.expiresAt.getTime() / 1000);
        }
      }
      exp = Math.min(exp, deadline);
      if (exp > claims.exp) {
        const { jti, bindingId, lineUserId, version } = claims;
        const next = jwt.sign({ jti, bindingId, lineUserId, version, iat: now, exp },
          JWT_SECRET, { algorithm: 'HS256', audience: AUDIENCE });
        renew(next, exp - now);
        return { ...claims, iat: now, exp };
      }
    }
    const stale = new Date(Date.now() - 60_000);
    if (active.lastSeenAt < stale) {
      await prisma.loginSession.updateMany({ where: { id: active.id, lastSeenAt: { lt: stale } },
        data: { lastSeenAt: new Date() } });
    }
    return claims;
  }

  static async logout(token: string, tx: Prisma.TransactionClient = prisma) {
    const claims = readClaims(token);
    if (claims) await tx.loginSession.deleteMany({ where: { id: claims.jti, bindingId: claims.bindingId } });
  }

  static async cleanupSessions() {
    const now = new Date();
    await prisma.loginSession.deleteMany({ where: { expiresAt: { lte: now } } });
    await prisma.loginDevice.deleteMany({
      where: { lastLoginAt: { lte: new Date(now.getTime() - deviceLifetime) }, session: null }
    });
    await prisma.loginSession.updateMany({ where: { salaryUntil: { lte: now } },
      data: { salaryGrant: null, salaryUntil: null, salaryCookies: null } });
  }
}
