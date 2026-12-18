import crypto from 'node:crypto';
import 'dotenv/config';

const keyHex = process.env.ENCRYPTION_KEY || '';
if (!/^[0-9a-f]{64}$/i.test(keyHex)) throw new Error('Invalid encryption key');
const key = Buffer.from(keyHex, 'hex');

export function seal(text: string, uid: string, purpose: string) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(JSON.stringify([purpose, uid])));
  const bytes = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return ['v1', nonce.toString('hex'), cipher.getAuthTag().toString('hex'), bytes.toString('hex')].join('.');
}

export function open(value: string, uid: string, purpose: string) {
  if (!/^v1.[a-f0-9]{24}.[a-f0-9]{32}.(?:[a-f0-9]{2})+$/.test(value)) throw new Error('Invalid ciphertext');
  const [, nonce, tag, bytes] = value.split('.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'hex'), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(JSON.stringify([purpose, uid])));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(bytes, 'hex')), decipher.final()]).toString('utf8');
}
