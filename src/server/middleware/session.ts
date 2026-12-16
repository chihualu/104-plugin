import type { Request, Response } from 'express';

const secure = process.env.NODE_ENV === 'production';
const name = secure ? '__Host-ehr' : 'ehr_dev';
const options = { httpOnly: true, secure, sameSite: 'lax' as const, path: '/' };

export function session(req: Request) {
  return req.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(name + '='))?.slice(name.length + 1) || '';
}

export function setSession(res: Response, token?: string) {
  if (token) res.cookie(name, token, { ...options, maxAge: 12 * 3600000 });
  else res.clearCookie(name, options);
}
