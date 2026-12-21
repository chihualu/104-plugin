import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { EmpIdSchema } from '../schemas/api.schema';
import { lockEmployee } from './employeeLock';

const prisma = new PrismaClient();
const day = 86400000;
const grantSchema = z.object({
  granteeEmpId: EmpIdSchema,
  scopes: z.array(z.enum(['checkin', 'attendance', 'audit', 'schedule'])).min(1).max(4)
    .refine(scopes => new Set(scopes).size === scopes.length),
  expiresAt: z.iso.datetime({ offset: true }),
  confirmAllScopes: z.boolean().optional()
}).strict();

function rejectGrant(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

/**
 * 代理授權服務。
 * Delegation: granter（被代理人）授權 grantee（操作者）代為操作其帳號。
 * 所有對外函式都以 lineUserId 為介面，內部轉成 UserBinding.id 操作。
 */
export class DelegationService {

  /**
   * 判斷 actor 是否可以「以 target 的身分」操作。
   * 規則：actor === target（本人），或存在一筆 active 且未過期的授權
   *       （granter = target, grantee = actor）。
   */
  static async canActAs(actorLineUserId: string, targetLineUserId: string, scope: string): Promise<boolean> {
    if (!actorLineUserId || !targetLineUserId) return false;
    if (actorLineUserId === targetLineUserId) return true; // 本人

    const [actor, target] = await Promise.all([
      prisma.userBinding.findUnique({ where: { lineUserId: actorLineUserId } }),
      prisma.userBinding.findUnique({ where: { lineUserId: targetLineUserId } }),
    ]);
    if (!actor?.encryptedToken || !target?.encryptedToken) return false;

    const now = new Date();
    const delegation = await prisma.delegation.findFirst({
      where: {
        granterId: target.id,
        granteeId: actor.id,
        active: true,
        scopes: { has: scope },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    });
    return !!delegation;
  }

  /**
   * 驗證 actor 可否操作 target，並回傳 target 的 UserBinding（否則 null）。
   * 比 canActAs 多回傳 binding，讓呼叫端不必再查一次 target（省一次 DB round-trip）。
   */
  static async resolveActable(actorLineUserId: string, targetLineUserId: string, scope = 'schedule') {
    if (!actorLineUserId || !targetLineUserId) return null;
    const target = await prisma.userBinding.findUnique({ where: { lineUserId: targetLineUserId } });
    if (!target?.encryptedToken) return null;
    if (actorLineUserId === targetLineUserId) return target; // 本人
    const actor = await prisma.userBinding.findUnique({ where: { lineUserId: actorLineUserId } });
    if (!actor?.encryptedToken) return null;
    const now = new Date();
    const delegation = await prisma.delegation.findFirst({
      where: {
        granterId: target.id,
        granteeId: actor.id,
        active: true,
        scopes: { has: scope },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    });
    return delegation ? target : null;
  }

  // All new grants and explicit replacements use one validation and write path.
  // Existing grants (including those without a deadline) are never backfilled.
  static async grantByEmpId(granterLineUserId: string, input: unknown) {
    const parsed = grantSchema.safeParse(input);
    if (!parsed.success) rejectGrant('請填寫員編、選擇不重複的代理權限及有效期限。');
    const { granteeEmpId, scopes, confirmAllScopes } = parsed.data;
    if (scopes.length === 4 && !confirmAllScopes) rejectGrant('請明確確認授予全部四項代理權限。');
    const expiresAt = new Date(parsed.data.expiresAt);

    return prisma.$transaction(async tx => {
      const owner = await tx.userBinding.findUnique({ where: { lineUserId: granterLineUserId } });
      if (!owner?.companyId || !owner.internalCompanyId || !owner.encryptedToken) rejectGrant('授權人尚未綁定');
      if (owner.empId === granteeEmpId) rejectGrant('不可授權給自己');

      const { companyId, internalCompanyId } = owner;
      await lockEmployee(tx, companyId, internalCompanyId, granteeEmpId);
      // Lock in stable order so that unbinding cannot change either identity mid-grant.
      const rows = await tx.$queryRaw<Array<{ id: number }>>`
        SELECT id FROM "UserBinding"
        WHERE "companyId" = ${companyId} AND "internalCompanyId" = ${internalCompanyId}
          AND "encryptedToken" <> '' AND (
            (id = ${owner.id} AND "lineUserId" = ${granterLineUserId} AND "sessionVersion" = ${owner.sessionVersion})
            OR "empId" = ${granteeEmpId})
        ORDER BY id FOR UPDATE`;
      if (!rows.some(row => row.id === owner.id)) rejectGrant('綁定已變更，請重新登入。', 409);
      const matches = rows.filter(row => row.id !== owner.id);
      if (!matches.length) rejectGrant('找不到該員編的已綁定同事。');
      if (matches.length > 1) rejectGrant('此員編有多個有效綁定，請先確認帳號。本次未變更授權。', 409);
      const now = Date.now();
      if (!Number.isFinite(+expiresAt) || +expiresAt <= now || +expiresAt > now + 365 * day) {
        rejectGrant('請指定未來 365 天內的到期時間。');
      }
      const pair = { granterId: owner.id, granteeId: matches[0].id };
      const grant = { active: true, scopes, expiresAt };
      return tx.delegation.upsert({
        where: { granterId_granteeId: pair }, update: grant, create: { ...pair, ...grant }
      });
    });
  }

  /**
   * 撤銷授權（設為 inactive，保留紀錄以利稽核）。由 granter 本人發起。
   */
  static async revokeDelegation(granterLineUserId: string, granteeLineUserId: string) {
    const [granter, grantee] = await Promise.all([
      prisma.userBinding.findUnique({ where: { lineUserId: granterLineUserId } }),
      prisma.userBinding.findUnique({ where: { lineUserId: granteeLineUserId } }),
    ]);
    if (!granter || !grantee) throw new Error('使用者不存在');

    await prisma.delegation.updateMany({
      where: { granterId: granter.id, granteeId: grantee.id },
      data: { active: false },
    });
  }

  /**
   * 被代理人列出「我授權出去的對象」（我把代理權給了誰）。
   */
  static async listGranted(granterLineUserId: string) {
    const granter = await prisma.userBinding.findUnique({ where: { lineUserId: granterLineUserId } });
    if (!granter) return [];
    const rows = await prisma.delegation.findMany({
      where: { granterId: granter.id, active: true },
      include: { grantee: true },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(r => ({
      granteeLineUserId: r.grantee.lineUserId,
      granteeEmpId: r.grantee.empId,
      scopes: r.scopes,
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
    }));
  }

  /**
   * 操作者列出「我可以代理的對象」（誰授權給我，且仍有效）。
   */
  static async listActingFor(granteeLineUserId: string) {
    const grantee = await prisma.userBinding.findUnique({ where: { lineUserId: granteeLineUserId } });
    if (!grantee) return [];
    const now = new Date();
    const rows = await prisma.delegation.findMany({
      where: {
        granteeId: grantee.id,
        active: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      include: { granter: true },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(r => ({
      granterLineUserId: r.granter.lineUserId,
      granterEmpId: r.granter.empId,
      granterCompanyId: r.granter.companyId,
      scopes: r.scopes,
      expiresAt: r.expiresAt,
    }));
  }
}
