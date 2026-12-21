import { z } from 'zod';
import { PrismaClient } from '@prisma/client';
import { Request, Response, NextFunction } from 'express';
import { HRService } from '../services/hr.service';
import { CompanyService } from '../services/company.service';
import { DelegationService } from '../services/delegation.service';
import { SchedulerService } from '../services/scheduler.service';
import { CheckInRequestSchema, CheckInNowRequestSchema, SalaryVerifySchema, ApproveRequestSchema, LineUserIdSchema, YearSchema, MonthSchema, SalaryIdSchema } from '../schemas/api.schema';

const prisma = new PrismaClient();

export class HRController {

  // 授權檢查：本人或已被授權者，可「以 lineUserId 身分」操作。
  // 注意：薪資相關端點不使用此檢查，維持「僅本人」。
  private static async canAct(req: Request, lineUserId: string, scope: 'checkin' | 'attendance' | 'audit'): Promise<boolean> {
    return !!req.user && await DelegationService.canActAs(req.user.lineUserId, lineUserId, scope);
  }
  
  static async checkIn(req: Request, res: Response, _next: NextFunction) {
    try {
        const payload = CheckInRequestSchema.parse(req.body);
        const lineUserId = LineUserIdSchema.parse(req.body.lineUserId);
        
        if (!(await HRController.canAct(req, lineUserId, 'checkin'))) return res.status(403).json({ success: false, message: 'Forbidden: 無權代理此帳號' });

        res.setHeader('Content-Type', 'application/x-ndjson');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        // 權限檢查通過就先送出標頭：後續（讀綁定、查表單 ID）可能要等 104 好幾秒，
        // 前端靠「多久內收到回應」判斷連線是否卡住。之後的失敗一律走串流內的 {type:'error'}。
        res.flushHeaders();

        await HRService.applyCheckIn(lineUserId, payload, (data) => {
            res.write(JSON.stringify(data) + '\n');
        }, req.user?.lineUserId);
        res.end();
    } catch (e: any) {
        if (!res.headersSent) res.status(e.status || 400).json({ success: false, message: e.message });
        else res.write(JSON.stringify({ type: 'error', message: e.message }) + '\n');
        res.end();
    }
  }

  static async checkInNow(req: Request, res: Response, next: NextFunction) {
    try {
        const payload = CheckInNowRequestSchema.parse(req.body);
        const lineUserId = LineUserIdSchema.parse(req.body.lineUserId);
        if (!(await HRController.canAct(req, lineUserId, 'checkin'))) return res.status(403).json({ success: false, message: 'Forbidden: 無權代理此帳號' });
        await HRService.checkInNow(lineUserId, payload, req.user?.lineUserId);
        res.json({ success: true });
    } catch (e) { next(e); }
  }

  static async runMonthlyAttendanceCheck(_req: Request, res: Response, next: NextFunction) {
    try {
        // 觸發月度出勤檢查：長時間任務，fire-and-forget 避免請求逾時，立即回應。
        void SchedulerService.runMonthlyCheck();
        res.json({ success: true, message: 'Monthly check triggered' });
    } catch (e) { next(e); }
  }

  static async verifySalary(req: Request, res: Response, next: NextFunction) {
    try {
        const { code } = SalaryVerifySchema.parse(req.body);
        const lineUserId = LineUserIdSchema.parse(req.body.lineUserId);
        if (req.user?.lineUserId !== lineUserId) return res.status(403).json({ success: false, message: 'Forbidden: User mismatch' });
        const expiresAt = await HRService.verifySalaryCode(req.user, code);
        res.json({ success: true, expiresAt });
    } catch (e) { next(e); }
  }

  static async getSalaryYears(req: Request, res: Response, next: NextFunction) {
    try {
        const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
        if (req.user?.lineUserId !== lineUserId) return res.status(403).json({ success: false, message: 'Forbidden: User mismatch' });
        const data = await HRService.getSalaryYears(req.user);
        res.json({ success: true, data });
    } catch (e) { next(e); }
  }

  static async getSalaryList(req: Request, res: Response, next: NextFunction) {
    try {
        const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
        const year = YearSchema.parse(req.query.year); 
        if (req.user?.lineUserId !== lineUserId) return res.status(403).json({ success: false, message: 'Forbidden: User mismatch' });
        const data = await HRService.getSalaryList(req.user, year);
        res.json({ success: true, data });
    } catch (e) { next(e); }
  }

  static async getSalaryDetail(req: Request, res: Response, next: NextFunction) {
    try {
        const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
        const id = SalaryIdSchema.parse(req.query.id);
        if (req.user?.lineUserId !== lineUserId) return res.status(403).json({ success: false, message: 'Forbidden: User mismatch' });
        const data = await HRService.getSalaryDetail(req.user, id);
        res.json({ success: true, data });
    } catch (e) { next(e); }
  }

  static async getSalarySummary(req: Request, res: Response, next: NextFunction) {
    try {
        const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
        const year = YearSchema.parse(req.query.year);
        if (req.user?.lineUserId !== lineUserId) return res.status(403).json({ success: false, message: 'Forbidden: User mismatch' });
        const data = await HRService.getSalarySummary(req.user, year);
        res.json({ success: true, data });
    } catch (e) { next(e); }
  }

  static async getTeamAttendance(req: Request, res: Response, next: NextFunction) {
    try {
        const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
        const year = YearSchema.parse(req.query.year);
        const month = MonthSchema.parse(req.query.month);

        if (!(await HRController.canAct(req, lineUserId, 'attendance'))) return res.status(403).json({ success: false, message: 'Forbidden: 無權代理此帳號' });

        const data = await HRService.getTeamAttendance(lineUserId, year, month);
        res.json({ success: true, data });
    } catch (e) { next(e); }
  }

  static async getPersonalAttendance(req: Request, res: Response, next: NextFunction) {
    try {
        const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
        const year = YearSchema.parse(req.query.year);
        const month = MonthSchema.parse(req.query.month);

        if (!(await HRController.canAct(req, lineUserId, 'attendance'))) return res.status(403).json({ success: false, message: 'Forbidden: 無權代理此帳號' });

        const data = await HRService.getPersonalAttendance(lineUserId, year, month);
        res.json({ success: true, data });
    } catch (e) { next(e); }
  }

  static async getLeaveStatus(req: Request, res: Response, next: NextFunction) {
    try {
        const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
        if (!(await HRController.canAct(req, lineUserId, 'attendance'))) return res.status(403).json({ success: false, message: 'Forbidden: 無權代理此帳號' });
        const data = await HRService.getLeaveStatus(lineUserId);
        res.json({ success: true, data });
    } catch (e) { next(e); }
  }

  static async getAuditList(req: Request, res: Response, next: NextFunction) {
    try {
        const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
        if (!(await HRController.canAct(req, lineUserId, 'audit'))) return res.status(403).json({ success: false, message: 'Forbidden: 無權代理此帳號' });
        const data = await HRService.getAuditList(lineUserId, req.query.leave === '1');
        res.json({ success: true, data });
    } catch (e) { next(e); }
  }

  static async approveWorkflows(req: Request, res: Response, _next: NextFunction) {
    try {
        const { approvalKeys } = ApproveRequestSchema.parse(req.body);
        const lineUserId = LineUserIdSchema.parse(req.body.lineUserId);

        if (!(await HRController.canAct(req, lineUserId, 'audit'))) return res.status(403).json({ success: false, message: 'Forbidden: 無權代理此帳號' });

        res.setHeader('Content-Type', 'application/x-ndjson');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        // 權限檢查通過就先送出標頭：後續（讀綁定、查表單 ID）可能要等 104 好幾秒，
        // 前端靠「多久內收到回應」判斷連線是否卡住。之後的失敗一律走串流內的 {type:'error'}。
        res.flushHeaders();

        await HRService.approveWorkflows(lineUserId, approvalKeys, (data) => {
            res.write(JSON.stringify(data) + '\n');
        }, req.user?.lineUserId);
        res.end();
    } catch (e: any) {
        if (!res.headersSent) res.status(e.status || 400).json({ success: false, message: e.message });
        else res.write(JSON.stringify({ type: 'error', message: e.message }) + '\n');
        res.end();
    }
  }

  static async getUsagesStats(_req: Request, res: Response, next: NextFunction) {
    try {
        const data = await HRService.getUsagesStats();
        res.json({ success: true, data });
    } catch (e) { next(e); }
  }

  // Global totals only. Keep the personal schedule list scoped to its owner.
  static async getTodayCounts(_req: Request, res: Response, next: NextFunction) {
    try {
        const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());
        const gte = new Date(date + 'T00:00:00+08:00');
        const today = { gte, lt: new Date(gte.getTime() + 86400000) };
        const [tasks, instant] = await Promise.all([
            prisma.scheduledTask.groupBy({
                by: ['status'], _count: true,
                where: { scheduledAt: today, status: { in: ['PENDING', 'RUNNING', 'COMPLETED'] } }
            }),
            // CHECK_IN also covers retroactive requests. Only immediate punches log GPS.
            prisma.usageLog.aggregate({
                where: { createdAt: today, action: 'CHECK_IN', details: { startsWith: 'GPS:' } },
                _sum: { count: true }
            })
        ]);
        const count = (status: string) => tasks.find(t => t.status === status)?._count ?? 0;
        return res.json({ success: true, data: {
            pending: count('PENDING') + count('RUNNING'),
            completed: count('COMPLETED') + (instant._sum.count ?? 0)
        } });
    } catch (e) { next(e); }
  }

  static async getScheduleList(req: Request, res: Response, next: NextFunction) {
    try {
        const lineUserId = LineUserIdSchema.parse(req.query.lineUserId);
        const status = req.query.status ? (req.query.status as string).split(',') : undefined; // e.g. PENDING
        const cursor = req.query.cursor ? parseInt(req.query.cursor as string) : undefined;
        const limit = z.coerce.number().int().min(1).max(100).parse(req.query.limit ?? 20);

        const user = await DelegationService.resolveActable(req.user?.lineUserId, lineUserId);
        if (!user) return res.status(403).json({ success: false, message: 'Forbidden: 無權操作此帳號或對方未綁定' });

        if (req.query.calendar === '1') {
            const upcoming = await prisma.scheduledTask.findMany({
                where: { userId: user.id, status: { in: ['PENDING','RUNNING','UNKNOWN','COMPLETED','FAILED','EXPIRED'] },
                  scheduledAt: { gte: new Date(Date.now() - 93 * 86400000) } },
                select: { scheduledAt: true, kind: true, status: true }
            });
            return res.json({ success: true, data: upcoming });
        }
        const where: any = { userId: user.id };
        if (req.query.taskId) where.id = z.coerce.number().int().positive().parse(req.query.taskId);
        if (status) {
            if (status.includes('HISTORY')) {
                where.status = { in: ['COMPLETED', 'FAILED', 'EXPIRED', 'CANCELLED', 'UNKNOWN'] };
            } else {
                where.status = { in: status.includes('PENDING') ? [...status, 'RUNNING'] : status };
            }
        }

        const tasks = await prisma.scheduledTask.findMany({
            where,
            orderBy: status?.includes('PENDING')
                ? [{ scheduledAt: 'asc' }, { id: 'asc' }]
                : [{ updatedAt: 'desc' }, { id: 'desc' }],
            take: limit,
            skip: cursor ? 1 : 0,
            cursor: cursor ? { id: cursor } : undefined,
        });

        const nextCursor = tasks.length === limit ? tasks[tasks.length - 1].id : undefined;
        const triggerLogs = (status?.includes('HISTORY') || req.query.taskId) && tasks.length > 0
            ? await prisma.usageLog.findMany({
                where: {
                    userId: user.id,
                    action: 'SCHEDULE_TRIGGER',
                    details: { in: tasks.map(task => String(task.id)) },
                },
                orderBy: { createdAt: 'asc' },
                select: { details: true, createdAt: true },
            })
            : [];
        const triggerTimes = new Map<string, Date[]>();
        for (const log of triggerLogs) {
            if (!log.details) continue;
            const dates = triggerTimes.get(log.details) || [];
            dates.push(log.createdAt);
            triggerTimes.set(log.details, dates);
        }
        // Fetch config only if it's the first page/init load (optional, but good for frontend)
        let defaultLocation = undefined;
        if (!cursor) {
            const config = CompanyService.getConfig(user.companyId!, user.internalCompanyId!);
            const defaultConfig = CompanyService.getDefaultConfig();
            defaultLocation = config?.location || defaultConfig?.location;
        }

        res.json({ 
            success: true, 
            data: {
                tasks: tasks.map(task => ({
                    ...task,
                    firstTriggeredAt: task.triggeredAt ?? triggerTimes.get(String(task.id))?.[0] ?? null,
                    attempts: triggerTimes.get(String(task.id)) || [],
                })),
                nextCursor,
                defaultLocation
            }
        });
    } catch (e) { next(e); }
  }

  static async classifySchedule(req: Request, res: Response) {
    const { id, kind } = z.object({
      id: z.number().int().positive(), kind: z.enum(['CHECK_IN','CHECK_OUT'])
    }).parse(req.body);
    const owner = req.user.bindingId;
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "UserBinding" WHERE id = ${owner} FOR UPDATE`;
      const task = await tx.scheduledTask.findFirst({
        where: { id, userId: owner, kind: null, status: { in: ['PENDING','COMPLETED'] } }
      });
      if (!task) throw Object.assign(new Error('任務已變更或需由本人核對'), { status: 409 });
      const local = new Date(task.scheduledAt.getTime() + 28800000).toISOString().slice(0,10);
      const start = Date.parse(local + 'T00:00:00+08:00');
      const conflict = await tx.scheduledTask.count({ where: {
        userId: owner, kind, status: { in: ['PENDING','RUNNING','COMPLETED'] },
        scheduledAt: { gte: new Date(start), lt: new Date(start + 86400000) }
      } });
      if (conflict) throw Object.assign(new Error('同日已有此類型預約'), { status: 409 });
      // Keep the original completion timestamp for historical records.
      await tx.scheduledTask.update({ where: { id, kind: null, status: task.status },
        data: { kind, updatedAt: task.updatedAt } });
      await tx.usageLog.create({ data: { userId: owner, actorUserId: owner, action: 'CLASSIFY', count: 1, details: id + ':' + kind } });
    });
    res.sendStatus(204);
  }

  static async createSchedules(req: Request, res: Response, next: NextFunction) {
    try {
        const { lineUserId, schedules } = req.body; 
        // schedules: [{ type: 'CHECK_IN'|'CHECK_OUT', date: 'YYYY-MM-DD', timeRange: ['HH:mm', 'HH:mm'], lat, lng }]
        
        const user = await DelegationService.resolveActable(req.user?.lineUserId, lineUserId);
        if (!user) return res.status(403).json({ success: false, message: 'Forbidden: 無權操作此帳號或對方未綁定' });

        const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
        const entries = z.array(z.object({
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          type: z.enum(['CHECK_IN', 'CHECK_OUT']),
          timeRange: z.tuple([clock, clock]),
          lat: z.number().min(-90).max(90),
          lng: z.number().min(-180).max(180)
        })).min(1).max(124).parse(schedules);
        const actor = await prisma.userBinding.findUniqueOrThrow({
          where: { lineUserId: req.user.lineUserId }, select: { id: true }
        });
        const tasks = await prisma.$transaction(async tx => {
          // Serialize submissions for this account, including delegated requests.
          await tx.$queryRaw`SELECT id FROM "UserBinding" WHERE id = ${user.id} FOR UPDATE`;
          const locked = await tx.userBinding.findUniqueOrThrow({ where: { id: user.id } });
          if (!locked.encryptedToken || locked.sessionVersion !== user.sessionVersion) {
            throw Object.assign(new Error('綁定已變更，請重新整理'), { status: 409 });
          }
          if (actor.id !== user.id && !await tx.delegation.findFirst({ where: {
            granteeId: actor.id, granterId: user.id, active: true, scopes: { has: 'schedule' },
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
          } })) throw Object.assign(new Error('代理權已失效'), { status: 403 });
          const first = entries.map(s => s.date).sort()[0];
          if (!Number.isFinite(Date.parse(first))) throw Object.assign(new Error('預約日期無效'), { status: 400 });
          const existing = await tx.scheduledTask.findMany({
            where: { userId: user.id, status: { in: ['PENDING','RUNNING','COMPLETED','UNKNOWN'] },
              scheduledAt: { gte: new Date(first + 'T00:00:00+08:00') } },
            select: { kind: true, scheduledAt: true }
          });
          const occupied = new Set<string>();
          const uncertain = new Map<string, string[]>();
          for (const task of existing) {
            const local = new Date(task.scheduledAt.getTime() + 28800000).toISOString();
            const date = local.slice(0, 10);
            if (task.kind === 'CHECK_IN' || task.kind === 'CHECK_OUT') occupied.add(date + task.kind);
            else uncertain.set(date, [...(uncertain.get(date) || []), local.slice(11, 19)]);
          }
          const created = [];
          for (const entry of entries) {
            const { date, type, timeRange: [from, to] } = entry;
            const start = Date.parse(date + 'T' + from + ':00+08:00');
            const end = Date.parse(date + 'T' + to + ':00+08:00');
            const bad = !Number.isFinite(start) || new Date(start + 28800000).toISOString().slice(0,10) !== date;
            if (bad || end <= start || end <= Date.now()) {
              throw Object.assign(new Error(date + ' 時段無效或已過期，整批未建立'), { status: 400 });
            }
            if (uncertain.has(date)) {
              throw Object.assign(new Error(date + ' 有舊預約或待確認紀錄 ' + uncertain.get(date)!.join('、') + '，請先核對。整批未建立'), { status: 409 });
            }
            if (occupied.has(date + type)) {
              throw Object.assign(new Error(date + (type === 'CHECK_IN' ? ' 上班' : ' 下班') + '已預約，整批未建立'), { status: 409 });
            }
            occupied.add(date + type);
            const earliest = Math.max(start, Date.now());
            const scheduledAt = new Date(earliest + Math.floor(Math.random() * (end - earliest)));
            created.push(await tx.scheduledTask.create({ data: {
              userId: user.id, actorId: actor.id, kind: type, scheduledAt,
              lat: entry.lat + (Math.random() - 0.5) * 0.00018,
              lng: entry.lng + (Math.random() - 0.5) * 0.00018
            }}));
          }
          await tx.notice.createMany({ data: created.map(task => ({
            owner: user.id, taskId: task.id, event: 'created', channel: 'inbox', outcome: '站內',
            body: '建立預約 ' + task.scheduledAt.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })
          })) });
          return created;
        });
        for (const task of tasks) {
            // 同程序直接排入計時器。落在前瞻視窗外的任務不必處理——排程器每分鐘掃描時
            // 自然會撈到，所以跨月預約也不需要任何特別處理。
            SchedulerService.onTaskCreated(task.id, task.scheduledAt);
        }

        res.json({ success: true, created: tasks.length });
    } catch (e) { next(e); }
  }

  private static async cancelPending(userId: number, actorUid: string, taskId?: number) {
    return prisma.$transaction(async tx => {
      const actor = await tx.userBinding.findUniqueOrThrow({ where: { lineUserId: actorUid } });
      const targets = await tx.scheduledTask.findMany({
        where: { userId, id: taskId, status: 'PENDING' }, select: { id: true, scheduledAt: true }
      });
      const ids: number[] = [];
      for (const task of targets) {
        const changed = await tx.scheduledTask.updateMany({
          where: { id: task.id, userId, status: 'PENDING' },
          data: { status: 'CANCELLED', cancelledBy: actor.id, retryAt: null }
        });
        if (!changed.count) continue;
        ids.push(task.id);
        await tx.notice.create({ data: {
          owner: userId, taskId: task.id, event: 'cancelled', channel: 'inbox', outcome: '站內',
          body: '取消預約 ' + task.scheduledAt.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })
        } });
      }
      return ids;
    });
  }

  static async cancelSchedule(req: Request, res: Response, next: NextFunction) {
    try {
        const { lineUserId, taskId } = req.body;
        const user = await DelegationService.resolveActable(req.user?.lineUserId, lineUserId);
        if (!user) return res.status(403).json({ success: false, message: 'Forbidden: 無權操作此帳號或對方未綁定' });

        const ids = await HRController.cancelPending(user.id, req.user.lineUserId, z.number().int().parse(taskId));
        if (!ids.length) return res.status(409).json({ message: '任務狀態已變更' });
        SchedulerService.cancel(taskId);

        res.json({ success: true });
    } catch (e) { next(e); }
  }

  static async cancelAllSchedules(req: Request, res: Response, next: NextFunction) {
    try {
        const { lineUserId } = req.body;
        const user = await DelegationService.resolveActable(req.user?.lineUserId, lineUserId);
        if (!user) return res.status(403).json({ success: false, message: 'Forbidden: 無權操作此帳號或對方未綁定' });

        const ids = await HRController.cancelPending(user.id, req.user.lineUserId);
        SchedulerService.cancelMany(ids);

        res.json({ success: true });
    } catch (e) { next(e); }
  }
}
