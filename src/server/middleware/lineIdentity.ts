import { session as readSession } from './session';
import { RequestHandler } from 'express';
import { AuthService } from '../services/auth.service';

export const lineIdentity: RequestHandler = async (req, res, next) => {
  const uid = req.method === 'GET' ? req.query.lineUserId : req.body?.lineUserId;
  const reject = () => res.status(401).json({ success: false, message: '請重新登入 LINE' });
  if (!uid || typeof uid !== 'string') return reject();
  const access = req.get('X-Line-Access');
  if (!access) {
    try {
      const session = await AuthService.verifyToken(readSession(req));
      if (typeof session !== 'string' && session.lineUserId === uid) {
        res.locals.sessionToken = readSession(req);
        return next();
      }
    } catch {}
    return reject();
  }
  try {
    const channel = process.env.LIFF_ID?.split('-')[0];
    if (!channel) return reject();
    const verify = await fetch('https://api.line.me/oauth2/v2.1/verify?access_token=' + encodeURIComponent(access),
      { signal: AbortSignal.timeout(8000) });
    if (!verify.ok || (await verify.json()).client_id !== channel) return reject();
    const profile = await fetch('https://api.line.me/v2/profile', {
      headers: { Authorization: 'Bearer ' + access }, signal: AbortSignal.timeout(8000)
    });
    if (!profile.ok || (await profile.json()).userId !== uid) return reject();
    next();
  } catch {
    res.status(503).json({ success: false, message: 'LINE 驗證暫時無法使用' });
  }
};

export function isAdmin(uid: string) {
  return !!uid && (process.env.ADMIN_LINE_IDS || '').split(',').map(s => s.trim()).includes(uid);
}
