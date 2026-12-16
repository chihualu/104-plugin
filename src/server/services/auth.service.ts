import { PrismaClient, Prisma } from '@prisma/client';
import { seal, open } from '../encryption';
import { HR104Adapter } from '../adapters/hr104.adapter';
import { CompanyService } from './company.service';
import jwt from 'jsonwebtoken';
import { logger } from '../utils/logger';

const prisma = new PrismaClient();

if (!process.env.JWT_SECRET) {
  logger.error('CRITICAL ERROR: JWT_SECRET is not defined. The application cannot start safely.');
  process.exit(1);
}

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = '12h';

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

  static async bindUser(lineUserId: string, payload: any) {
    const { groupUBINo, companyID, empId, password } = payload;
    
    // Verify credentials with 104
    // Now returns { token, cookies }
    const loginResult = await HR104Adapter.login(groupUBINo, companyID, empId, password);
    const token = typeof loginResult === 'string' ? loginResult : loginResult.token;
    const cookies = typeof loginResult === 'string' ? null : loginResult.cookies;

    if (!token) throw new Error('Missing HR session');
    const encryptedData = seal(token, lineUserId, 'token');

    const user = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "UserBinding" WHERE "lineUserId" = ${lineUserId} FOR UPDATE`;
      const current = await tx.userBinding.findUnique({ where: { lineUserId } });
      const data = { companyId: groupUBINo, internalCompanyId: companyID, empId, encryptedToken: encryptedData, iv: "v1", cookies: cookies ? seal(cookies, lineUserId, "cookie") : null };
      if (current) {
        const changed = current.companyId !== groupUBINo || current.internalCompanyId !== companyID || current.empId !== empId;
        if (!changed) return tx.userBinding.update({ where: { id: current.id }, data });
        if (current.encryptedToken) {
          throw Object.assign(new Error('請先從個人資訊解除原帳號綁定，再切換工號'), { status: 409 });
        }
        await this.detach(tx, current.id);
        // Preserve historical records under a separate, inactive identity.
        await tx.userBinding.update({ where: { id: current.id }, data: { lineUserId: 'archived-' + current.id } });
      }
      return tx.userBinding.create({ data: { lineUserId, ...data } });
    });

    // Generate JWT
    const jwtToken = this.generateToken(user);
    return { message: 'Binding successful', token: jwtToken };
  }

  static async getBindingStatus(lineUserId: string) {
    const user = await prisma.userBinding.findUnique({
      where: { lineUserId },
      include: { logs: true }
    });

    if (user?.encryptedToken) {
      const checkInCount = user.logs.filter((l: any) => l.action === 'CHECK_IN').reduce((acc, cur) => acc + cur.count, 0);
      const auditCount = user.logs.filter((l: any) => l.action === 'AUDIT').reduce((acc, cur) => acc + cur.count, 0);
      const scheduledTasksCount = user.logs.filter((l: any) => l.action === 'SCHEDULE').reduce((acc, cur) => acc + cur.count, 0);
      
      // Generate a fresh token for the returning user
      const token = this.generateToken(user);
      const companyName = await CompanyService.getCompanyName(user.companyId!, user.internalCompanyId!);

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

  static generateToken(user: any) {
    return jwt.sign(
      { 
        lineUserId: user.lineUserId,
        bindingId: user.id,
        version: user.sessionVersion,
        empId: user.empId,
        companyId: user.companyId 
      }, 
      JWT_SECRET, 
      { expiresIn: JWT_EXPIRES_IN, audience: 'ehr-verified' }
    );
  }

  static async verifyToken(token: string) {
    try {
        const session = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'], audience: 'ehr-verified' });
        if (typeof session === 'string' || !session.bindingId || !Number.isInteger(session.version)) throw new Error();
        const current = await prisma.userBinding.findUnique({ where: { id: session.bindingId },
          select: { sessionVersion: true, lineUserId: true, encryptedToken: true } });
        if (!current?.encryptedToken || current.lineUserId !== session.lineUserId || current.sessionVersion !== session.version) throw new Error();
        return session;
    } catch (e) {
        throw new Error('Invalid Token');
    }
  }
}
