import { createHash } from 'node:crypto';
import { seal, open } from './encryption';

export function protectDevice(owner: number, endpoint: string, keys: unknown) {
  const digest = createHash('sha256').update(endpoint).digest('hex');
  return { endpoint: digest, keys: { sealed: seal(JSON.stringify({ endpoint, keys }), String(owner), 'push:' + digest) } };
}

export function readDevice(device: { owner: number; endpoint: string; keys: unknown }) {
  const { sealed } = device.keys as { sealed: string };
  return JSON.parse(open(sealed, String(device.owner), 'push:' + device.endpoint));
}
