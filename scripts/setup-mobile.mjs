import { appendFileSync, readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import webpush from 'web-push';

const env = parse(readFileSync('.env'));
const [contact, admins = env.ADMIN_LINE_IDS] = process.argv.slice(2);
if (!/^mailto:[^\s@]+@[^\s@]+$/.test(contact || '') || !/^U[\da-f]{32}(,U[\da-f]{32})*$/i.test(admins || '')) {
  throw new Error('請提供 mailto:聯絡信箱 及以逗號分隔的管理員 LINE ID');
}
if (env.VAPID_PUBLIC_KEY || env.VAPID_PRIVATE_KEY || env.VAPID_SUBJECT || (env.ADMIN_LINE_IDS && env.ADMIN_LINE_IDS !== admins)) {
  throw new Error('已有推播或管理員設定，請保留原有金鑰');
}
const keys = webpush.generateVAPIDKeys();
webpush.setVapidDetails(contact, keys.publicKey, keys.privateKey);
appendFileSync('.env', [
  '', 'VAPID_PUBLIC_KEY=' + keys.publicKey, 'VAPID_PRIVATE_KEY=' + keys.privateKey,
  'VAPID_SUBJECT=' + contact, ...(env.ADMIN_LINE_IDS ? [] : ['ADMIN_LINE_IDS=' + admins]), ''
].join('\n'));
console.log('已寫入本機推播金鑰與管理員設定');
