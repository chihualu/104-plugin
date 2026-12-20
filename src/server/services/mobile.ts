import { protectDevice, readDevice } from '../deviceSecrets';
import { recentCalls } from '../adapters/hr104.adapter';
import webpush from 'web-push';
import { Notice, Prisma, PrismaClient } from '@prisma/client';
import { RequestHandler, Router } from 'express';
import { z } from 'zod';
import { LineBotService } from './lineBot.service';

const db = new PrismaClient();
const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
const enabled = !!(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT);
if (enabled) webpush.setVapidDetails(VAPID_SUBJECT!, VAPID_PUBLIC_KEY!, VAPID_PRIVATE_KEY!);
const channel = z.enum(['push', 'line', 'both', 'off']);
const preferences = z.object({
  success: channel, failure: channel, missed: channel, expired: channel,
  monthly: channel, tomorrow: channel, audit: channel
});
type Pref = z.infer<typeof preferences>;
const defaults: Pref = {
  success: 'push', failure: 'both', missed: 'both', expired: 'both',
  monthly: 'both', tomorrow: 'off', audit: 'off'
};
const deviceSchema = z.object({
  endpoint: z.string().url().max(2048).refine(value => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      /^(fcm\.googleapis\.com|web\.push\.apple\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)$/.test(url.hostname);
  }),
  keys: z.object({ p256dh: z.string().regex(/^[\w-]{87}$/), auth: z.string().regex(/^[\w-]{22}$/) }),
  label: z.string().min(1).max(60)
});

export const mobileRoutes = Router();
mobileRoutes.use(async (req, res, next) => {
  const user = await db.userBinding.findUnique({ where: { lineUserId: req.user.lineUserId }, select: { id: true } });
  if (!user) return res.sendStatus(401);
  res.locals.owner = user.id;
  next();
});
mobileRoutes.get('/', async (_req, res) => {
  const owner = res.locals.owner;
  const [devices, pref, history] = await Promise.all([
    db.pushDevice.findMany({ where: { owner }, select: { id: true, label: true, updatedAt: true } }),
    db.noticePreference.findUnique({ where: { owner } }),
    db.notice.findMany({ where: { owner }, orderBy: { id: 'desc' }, take: 20 })
  ]);
  const channels = preferences.parse(pref?.channels || (devices.length ? defaults : { ...defaults, success: 'line' }));
  if (!devices.length || !enabled) {
    for (const event of Object.keys(channels) as (keyof Pref)[]) {
      if (channels[event] === 'push') channels[event] = important.has(event) ? 'line' : 'off';
    }
  }
  const unread = await db.notice.count({ where: { owner, readAt: null } });
  res.json({ unread, devices, history, channels, key: enabled ? VAPID_PUBLIC_KEY : null });
});
mobileRoutes.post('/device', async (req, res) => {
  if (!enabled) return res.sendStatus(503);
  const device = deviceSchema.parse(req.body);
  const owner = res.locals.owner;
  const data = protectDevice(owner, device.endpoint, device.keys);
  const saved = await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "UserBinding" WHERE id = ${owner} FOR UPDATE`;
    const user = await tx.userBinding.findUniqueOrThrow({ where: { id: owner } });
    if (!user.encryptedToken || user.sessionVersion !== req.user.version) return null;
    const existing = await tx.pushDevice.findUnique({ where: { endpoint: data.endpoint } });
    if (existing) {
      if (existing.owner !== owner) return null;
      const prior = readDevice(existing);
      if (prior.keys.auth !== device.keys.auth || prior.keys.p256dh !== device.keys.p256dh) return null;
      return tx.pushDevice.update({ where: { id: existing.id, owner }, data: { label: device.label } });
    }
    if (await tx.pushDevice.count({ where: { owner } }) >= 8) return null;
    return tx.pushDevice.create({ data: { ...data, owner, label: device.label } });
  }).catch(err => { if (err.code !== 'P2002') throw err; return null; });
  if (!saved) return res.status(409).json({ message: '請先解除原裝置綁定，或確認裝置未超過 8 台' });
  res.json({ id: saved.id });
});
mobileRoutes.delete('/device/:id', async (req, res) => {
  await db.pushDevice.deleteMany({ where: { owner: res.locals.owner, id: z.coerce.number().int().parse(req.params.id) } });
  res.sendStatus(204);
});
mobileRoutes.put('/preferences', async (req, res) => {
  const channels = preferences.parse(req.body);
  const owner = res.locals.owner;
  if (Object.values(channels).includes('push') && (!enabled || !await db.pushDevice.count({ where: { owner } }))) {
    return res.status(409).json({ message: '請先啟用手機推播，或選擇 LINE' });
  }
  await db.noticePreference.upsert({ where: { owner }, create: { owner, channels }, update: { channels } });
  res.sendStatus(204);
});
const inboxScope = (owner: number) => ({
  owner, createdAt: { gte: new Date(Date.now() - 30 * 86400000) }
});
const punchEvents = ['created','cancelled','success','failure','missed','tomorrow','monthly'];
mobileRoutes.get('/unread', async (_req, res) => {
  const unread = await db.notice.count({ where: { ...inboxScope(res.locals.owner), readAt: null } });
  res.json({ unread });
});
mobileRoutes.get('/inbox', async (req, res) => {
  const query = z.object({
    filter: z.enum(['all','unread','punch','system']).default('all'),
    before: z.coerce.number().int().positive().max(2147483647).optional()
  }).safeParse(req.query);
  if (!query.success) return res.sendStatus(400);
  const { filter, before } = query.data;
  const scope = inboxScope(res.locals.owner);
  const [items, unread] = await Promise.all([
    db.notice.findMany({
      where: { ...scope, id: before ? { lt: before } : undefined,
        readAt: filter === 'unread' ? null : undefined,
        event: filter === 'punch' ? { in: punchEvents } : filter === 'system' ? { notIn: punchEvents } : undefined },
      select: { id:true, event:true, body:true, createdAt:true, readAt:true, taskId:true, channel:true, outcome:true, attempts:true },
      orderBy: { id: 'desc' }, take: 31
    }),
    db.notice.count({ where: { ...scope, readAt: null } })
  ]);
  res.json({ items: items.slice(0,30), more: items.length > 30, unread });
});
mobileRoutes.post('/read', async (req, res) => {
  const body = z.object({ id: z.number().int().positive().max(2147483647).optional() }).strict().safeParse(req.body ?? {});
  if (!body.success) return res.sendStatus(400);
  await db.notice.updateMany({ where: { ...inboxScope(res.locals.owner), id: body.data.id, readAt: null }, data: { readAt: new Date() } });
  res.sendStatus(204);
});
mobileRoutes.post('/test', async (req, res) => {
  const jobs = await enqueue(req.user.lineUserId, 'test', '手機通知測試');
  const results = await Promise.all(jobs.map(send));
  res.json({ accepted: results.includes(true) });
});

const important = new Set(['failure', 'missed', 'expired', 'monthly', 'newDevice']);
export async function enqueue(lineUserId: string, event: keyof Pref | 'test', body: string, taskId?: number, tx?: Prisma.TransactionClient): Promise<Notice[]> {
  if (!tx) return db.$transaction(client => enqueue(lineUserId, event, body, taskId, client));
  const user = await tx.userBinding.findUnique({ where: { lineUserId },
    include: { devices: { select: { id: true } }, preference: true } });
  if (!user?.encryptedToken) return [];
  const owner = user.id;
  const devices = enabled ? user.devices : [];
  const mode = event === 'test' ? 'push' : user.preference
    ? preferences.parse(user.preference.channels)[event]
    : !devices.length && event === 'success' ? 'line' : defaults[event];
  const targets: { channel: string; deviceId?: number }[] = [];
  if (mode === 'push' || mode === 'both') {
    for (const d of devices) targets.push({ channel: 'push', deviceId: d.id });
  }
  if (mode === 'both' || mode === 'line' || (mode === 'push' && !devices.length && important.has(event))) {
    targets.push({ channel: 'line' });
  }
  if (!targets.length) targets.push({ channel: 'inbox' });
  const jobs = [];
  for (const target of targets) {
    jobs.push(await tx.notice.create({ data: {
    owner, event, body, taskId, ...target, outcome: target.channel === 'inbox' ? '站內' : '待發送',
    retryAt: target.channel === 'inbox' ? null : new Date()
    } }));
  }
  return jobs;
}

async function send(job: Notice) {
  if (!job.retryAt) return false;
  const claim = await db.notice.updateMany({
    where: { id: job.id, attempts: job.attempts, retryAt: { lte: new Date() } },
    data: { outcome: '發送中', attempts: { increment: 1 }, retryAt: new Date(Date.now() + 90000) }
  });
  if (!claim.count) return false;
  const user = await db.userBinding.findUniqueOrThrow({ where: { id: job.owner } });
  let outcome = '已受理';
  let retryAt: Date | null = null;
  try {
    if (!user.encryptedToken || Date.now() - job.createdAt.getTime() > 3600000) {
      outcome = '已過期';
    } else if (job.channel === 'line') {
      if (!important.has(job.event) && !await hasBudget()) outcome = '保留額度，僅站內';
      else await LineBotService.pushMessage(user.lineUserId, job.body, job.deliveryKey);
    } else {
      const device = await db.pushDevice.findFirst({ where: { owner: job.owner, id: job.deviceId! } });
      if (!device || !enabled) outcome = '裝置已停用';
      else {
        const page = job.event === 'audit' ? 'audit' : ['expired','newDevice'].includes(job.event)
          ? 'settings' : job.taskId || job.event === 'tomorrow' ? 'schedule' : 'inbox';
        await webpush.sendNotification(readDevice(device), JSON.stringify({ body: job.body, page, taskId: job.taskId, tag: job.deliveryKey }),
        { TTL: 3600, timeout: 10000 });
      }
    }
  } catch (error: any) {
    const status = error.statusCode || error.response?.status;
    if (job.deviceId && [404,410].includes(status)) {
      await db.pushDevice.deleteMany({ where: { id: job.deviceId, owner: job.owner } });
    }
    if ((!status || status === 429 || status >= 500) && job.attempts < 3) {
      retryAt = new Date(Date.now() + [30000,120000,300000][job.attempts]);
    }
    outcome = (retryAt ? '等待重試 ' : '失敗 ') + (status || '連線異常');
  }
  await db.$transaction(async tx => {
    const done = await tx.notice.updateMany({
      where: { id: job.id, attempts: job.attempts + 1, outcome: '發送中' }, data: { outcome, retryAt }
    });
    if (!done.count || retryAt || job.channel !== 'push' || !important.has(job.event) ||
        outcome === '已受理' || outcome === '已過期') return;
    // Serialize the last failed device before deciding whether LINE is needed.
    await tx.$queryRaw`SELECT id FROM "UserBinding" WHERE id = ${job.owner} FOR UPDATE`;
    const group = { owner: job.owner, event: job.event, taskId: job.taskId, createdAt: job.createdAt };
    const covered = await tx.notice.count({ where: { ...group,
      OR: [{ channel: 'line' }, { outcome: '已受理' }, { retryAt: { not: null } }] } });
    if (!covered) await tx.notice.create({ data: {
      ...group, body: job.body, channel: 'line', outcome: '待發送', retryAt: new Date()
    } });
  });
  return outcome === '已受理';
}

let processing = false;
export async function drain() {
  if (processing) return;
  processing = true;
  try {
    const due = await db.notice.findMany({ where: { retryAt: { lte: new Date() } }, orderBy: { retryAt: 'asc' }, take: 30 });
    for (const job of due) await send(job);
  } catch { console.error('通知佇列處理失敗'); }
  finally { processing = false; }
}

export async function notify(uid: string, event: keyof Pref, message: string, taskId?: number) {
  try { await enqueue(uid, event, message, taskId); }
  catch { console.error('通知寫入失敗', event, taskId); }
}

async function hasBudget() {
  const [limit, used] = await Promise.all([quota(''), quota('/consumption')]);
  if (limit?.type === 'none') return true;
  if (!Number.isFinite(limit?.value) || !Number.isFinite(used?.totalUsage)) throw new Error('LINE quota unavailable');
  return used.totalUsage < limit.value * 0.8;
}

async function quota(suffix: string) {
    const response = await fetch('https://api.line.me/v2/bot/message/quota' + suffix, {
      headers: { Authorization: 'Bearer ' + process.env.LINE_CHANNEL_ACCESS_TOKEN },
      signal: AbortSignal.timeout(5000)
    });
    return response.ok ? response.json() : null;
}

export const monitor: RequestHandler = async (_req, res) => {
  const since = new Date(Date.now() - 86400000);
  const [limit, used, devices, failed, overdue, pending, accepted, channels] = await Promise.all([
    quota('').catch(() => null), quota('/consumption').catch(() => null),
    db.pushDevice.count(),
    db.notice.count({ where: { createdAt: { gte: since }, outcome: { startsWith: '失敗' } } }),
    db.scheduledTask.count({ where: { status: 'PENDING', scheduledAt: { lt: new Date(Date.now() - 600000) } } }),
    db.scheduledTask.count({ where: { status: 'PENDING' } }),
    db.notice.count({ where: { createdAt: { gte: since }, outcome: '已受理' } }),
    db.notice.groupBy({ by: ['channel', 'owner'], where: { createdAt: { gte: since }, outcome: '已受理' } })
  ]);
  const monthEnd = new Date();
  monthEnd.setUTCHours(monthEnd.getUTCHours() + 8);
  const boundary = new Date(Date.UTC(monthEnd.getUTCFullYear(), monthEnd.getUTCMonth() + 1, 1, -8));
  const scheduled = await db.scheduledTask.groupBy({
    by: ['userId'], where: { status: 'PENDING', scheduledAt: { lt: boundary } }, _count: true
  });
  const owners = scheduled.map(row => row.userId);
  const subscriptions = await db.pushDevice.findMany({ where: { owner: { in: owners } }, select: { owner: true } });
  const subscribed = new Set(subscriptions.map(row => row.owner));
  const prefs = await db.noticePreference.findMany({ where: { owner: { in: owners } } });
  const routes = new Map(prefs.map(row => [row.owner, preferences.parse(row.channels).success]));
  const forecast = scheduled.reduce((total, row) => {
    const route = routes.get(row.userId) || (subscribed.has(row.userId) ? 'push' : 'line');
    return total + (route === 'line' || route === 'both' ? row._count : 0);
  }, 0);
  const { SchedulerService } = await import('./scheduler.service');
  const queued = await db.notice.count({ where: { retryAt: { not: null } } });
  const start = new Date(Date.now() + 28800000);
  start.setUTCHours(-8, 0, 0, 0);
  const today = await db.scheduledTask.groupBy({
    by: ['status'], where: { scheduledAt: { gte: start, lt: new Date(start.getTime() + 86400000) } }, _count: true
  });
  res.json({ calls: recentCalls(), today: Object.fromEntries(today.map(row => [row.status, row._count])), queued, lastScan: SchedulerService.lastScan, forecast, limit: limit?.value, used: used?.totalUsage, devices, failed, overdue, pending, accepted,
    lineUsers: channels.filter(row => row.channel === 'line').length,
    pushUsers: channels.filter(row => row.channel === 'push').length
  });
};
