import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

const secure = process.env.NODE_ENV === 'production';
const name = secure ? '__Host-ehr' : 'ehr_dev';
const deviceName = secure ? '__Host-ehr-device' : 'ehr_dev_device';
export const deviceLifetime = 90 * 86400000;
const options = { httpOnly: true, secure, sameSite: 'lax' as const, path: '/' };

function readCookie(req: Request, key: string) {
  return req.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(key + '='))?.slice(key.length + 1) || '';
}

export function session(req: Request) {
  return readCookie(req, name);
}

// A separate first-party identifier, never used to authenticate a request.
export function browserDevice(req: Request) {
  const cookie = readCookie(req, deviceName);
  const key = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(cookie) ? cookie : randomUUID();
  const ua = (req.get('user-agent') || '').slice(0, 512);
  const os = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '其他裝置';
  const browser = /\bLine\//i.test(ua) ? 'LINE' : /Edg(?:e|A|iOS)?\//.test(ua) ? 'Edge'
    : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome'
    : /Safari/.test(ua) ? 'Safari' : '瀏覽器';
  return { key, label: os + ' · ' + browser };
}

export function rememberBrowser(res: Response, key: string) {
  res.cookie(deviceName, key, { ...options, maxAge: deviceLifetime });
}

export const sessionSeconds = 7 * 86400;

export function setSession(res: Response, token?: string, lifetime = sessionSeconds) {
  if (token) res.cookie(name, token, { ...options, maxAge: lifetime * 1000 });
  else res.clearCookie(name, options);
}
