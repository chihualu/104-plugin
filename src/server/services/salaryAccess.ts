import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { HR104Adapter, type AuthParams } from '../adapters/hr104.adapter';
import { mergeCookies } from '../adapters/hr104.cookies';
import { open, seal } from '../encryption';
import { AuthService, type LoginClaims } from './auth.service';

const db = new PrismaClient();
const lifetime = 5 * 60_000;
const cleared = { salaryUntil: null, salaryCookies: null, salaryGrant: null };

function requireVerification(): never {
  throw Object.assign(new Error('請重新驗證薪資查詢'), { status: 403, salaryCode: 'SALARY_SESSION' });
}

function active(session: LoginClaims) {
  if (!session?.jti || !session.bindingId || !session.lineUserId || !Number.isInteger(session.version)) requireVerification();
  return {
    id: session.jti, bindingId: session.bindingId, expiresAt: { gt: new Date() },
    binding: { lineUserId: session.lineUserId, sessionVersion: session.version, encryptedToken: { not: '' } }
  };
}

function purpose(session: LoginClaims, grant: string) {
  return 'salary:' + session.jti + ':' + grant;
}

// Do not hold a transaction over an external call. A new verification replaces
// the attempt ID before the call; stale responses cannot revive an old grant.
export async function verifySalary(session: LoginClaims, code: string) {
  const grant = randomUUID();
  const started = await db.loginSession.updateMany({
    where: active(session), data: { ...cleared, salaryGrant: grant }
  });
  if (!started.count) requireVerification();
  try {
    const creds = await AuthService.getUserCredentials(session.lineUserId);
    if (creds.dbUser.id !== session.bindingId || creds.dbUser.sessionVersion !== session.version) requireVerification();
    // Start with the HR login cookies only. The adapter mutates this private copy.
    const auth: AuthParams = { ...creds, cookies: mergeCookies(creds.cookies) };
    await HR104Adapter.verifySalaryCode(auth, code);
    const until = new Date(Math.min(session.exp * 1000, Date.now() + lifetime));
    const saved = await db.loginSession.updateMany({
      where: { ...active(session), salaryGrant: grant },
      data: {
        salaryUntil: until,
        salaryCookies: auth.cookies ? seal(auth.cookies, session.lineUserId, purpose(session, grant)) : null
      }
    });
    if (!saved.count) requireVerification();
    return until;
  } catch (error) {
    await db.loginSession.updateMany({ where: { id: session.jti, salaryGrant: grant }, data: cleared });
    throw error;
  }
}

export async function withSalaryAccess<T>(session: LoginClaims,
  read: (auth: AuthParams, check: () => Promise<void>) => Promise<T>) {
  const row = await db.loginSession.findFirst({
    where: { ...active(session), salaryUntil: { gt: new Date() } },
    select: { salaryGrant: true, salaryCookies: true }
  });
  if (!row?.salaryGrant) requireVerification();
  const grant = row.salaryGrant;
  const key = purpose(session, grant);
  const valid = () => ({ ...active(session), salaryGrant: grant, salaryUntil: { gt: new Date() } });
  const check = async () => {
    if (!await db.loginSession.findFirst({ where: valid(), select: { id: true } })) requireVerification();
  };
  const creds = await AuthService.getUserCredentials(session.lineUserId);
  if (creds.dbUser.id !== session.bindingId || creds.dbUser.sessionVersion !== session.version) requireVerification();
  const decrypt = (value: string | null) => value ? open(value, session.lineUserId, key) : '';

  // List and summary can rotate cookies in parallel. Merge into the latest
  // encrypted jar for this grant only, never back into UserBinding.cookies.
  const saveCookies = (headers?: string[] | string) => db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "LoginSession" WHERE id = ${session.jti}::uuid FOR UPDATE`;
    const current = await tx.loginSession.findFirst({ where: valid(), select: { salaryCookies: true } });
    if (!current) requireVerification();
    const merged = mergeCookies(decrypt(current.salaryCookies), headers);
    await tx.loginSession.update({ where: { id: session.jti }, data: {
      salaryCookies: merged ? seal(merged, session.lineUserId, key) : null
    } });
    return merged;
  });

  try {
    await check();
    const result = await read({ ...creds, cookies: decrypt(row.salaryCookies), saveCookies }, check);
    await check(); // Never return data after logout, re-verification, or expiry.
    return result;
  } catch (error: any) {
    if (error.salaryCode === 'SALARY_SESSION' || [401, 403].includes(error.response?.status)) {
      await db.loginSession.updateMany({ where: { id: session.jti, salaryGrant: grant }, data: cleared });
      requireVerification();
    }
    throw error;
  }
}
