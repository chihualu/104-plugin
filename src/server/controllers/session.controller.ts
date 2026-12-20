import { PrismaClient, type Prisma } from '@prisma/client';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { setSession } from '../middleware/session';
import type { LoginClaims } from '../services/auth.service';

const db = new PrismaClient();
const pageSize = 20;
const filters = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  employee: z.string().trim().max(256).optional()
});
const reason = z.enum(['unrecognized', 'lost', 'reported']);

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

// Only the server-side admin router can select the broader scope.
function list(admin: boolean): RequestHandler {
  return async (req, res) => {
    const { page, employee } = filters.parse(req.query);
    const owner = req.user.bindingId;
    const items = await db.loginSession.findMany({
      where: {
        bindingId: admin ? undefined : owner,
        expiresAt: { gt: new Date() },
        binding: { encryptedToken: { not: '' }, empId: admin && employee ? employee : undefined }
      },
      orderBy: [{ createdAt: 'desc' }, { publicId: 'desc' }],
      skip: (page - 1) * pageSize, take: pageSize + 1,
      select: {
        id: true, publicId: true, deviceLabel: true, createdAt: true, lastSeenAt: true, expiresAt: true,
        newDevice: true, binding: { select: { id: true, empId: true, companyId: true, internalCompanyId: true } }
      }
    });
    // Never serialize the JTI, device hash, LINE identity, or salary fields.
    const sessions = items.slice(0, pageSize).map(row => ({
      id: row.publicId, device: row.deviceLabel, current: row.id === req.user.jti,
      createdAt: row.createdAt, lastSeenAt: row.lastSeenAt, expiresAt: row.expiresAt, newDevice: row.newDevice,
      ...(admin ? { account: row.binding } : {})
    }));
    res.json({ sessions, page, hasMore: items.length > pageSize });
  };
}

async function stillActive(tx: Prisma.TransactionClient, user: LoginClaims) {
  const session = await tx.loginSession.findFirst({
    where: { id: user.jti, bindingId: user.bindingId, expiresAt: { gt: new Date() },
      binding: { sessionVersion: user.version, lineUserId: user.lineUserId, encryptedToken: { not: '' } } },
    select: { id: true }
  });
  if (!session) fail(401, '請重新登入');
}

function revoke(admin: boolean): RequestHandler {
  return async (req, res) => {
    const publicId = z.uuid().parse(req.params.id);
    const cause = admin ? reason.parse(req.body?.reason) : 'owner';
    const user: LoginClaims = req.user;
    await db.$transaction(async tx => {
      const target = await tx.loginSession.findFirst({
        where: { publicId, bindingId: admin ? undefined : user.bindingId, expiresAt: { gt: new Date() } },
        select: { id: true, bindingId: true, deviceHash: true }
      });
      if (!target) fail(404, '這筆登入已結束或不存在');
      if (target.id === user.jti) fail(409, '請使用「登出這台裝置」');
      await tx.$queryRaw`SELECT id FROM "UserBinding" WHERE id = ${target.bindingId} FOR UPDATE`;
      await stillActive(tx, user);
      const removed = await tx.loginSession.deleteMany({
        where: { publicId, id: target.id, bindingId: target.bindingId, expiresAt: { gt: new Date() } }
      });
      if (!removed.count) fail(409, '這筆登入已變更，請重新整理');
      if (target.deviceHash) await tx.loginDevice.deleteMany({
        where: { deviceHash: target.deviceHash, bindingId: target.bindingId }
      });
      await tx.usageLog.create({ data: {
        userId: target.bindingId, actorUserId: user.bindingId,
        action: admin ? 'ADMIN_SESSION_REVOKE' : 'SESSION_REVOKE',
        count: 1, details: JSON.stringify({ publicId, reason: cause })
      } });
    });
    res.sendStatus(204);
  };
}

export const logoutAll: RequestHandler = async (req, res) => {
  const user: LoginClaims = req.user;
  const bindingId = user.bindingId;
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "UserBinding" WHERE id = ${bindingId} FOR UPDATE`;
    await stillActive(tx, user);
    const { count } = await tx.loginSession.deleteMany({ where: { bindingId } });
    await tx.loginDevice.deleteMany({ where: { bindingId } });
    await tx.usageLog.create({ data: {
      userId: bindingId, actorUserId: bindingId, action: 'SESSION_LOGOUT_ALL', count
    } });
  });
  setSession(res);
  res.sendStatus(204);
};

export const listMine = list(false);
export const listForAdmin = list(true);
export const revokeMine = revoke(false);
export const revokeForAdmin = revoke(true);
