// Offline migration only. The runtime must never accept legacy CBC envelopes.
import { createHash, createDecipheriv } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { seal, open } from '../src/server/encryption';
import { protectDevice, readDevice } from '../src/server/deviceSecrets';

const db = new PrismaClient();
async function main() {
  const old = process.env.LEGACY_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(old) || process.env.EHR_OFFLINE !== 'yes') throw new Error('Offline use only');
  await db.$transaction(async tx => {
    const quarantine = new Set<string>(JSON.parse(process.env.STALE_HASHES || '[]'));
    const rows = await tx.userBinding.findMany();
    for (const row of rows) {
      const uid = row.lineUserId;
      if (!row.encryptedToken && !row.cookies) continue;
      if (row.iv === 'v1') {
        open(row.encryptedToken, uid, 'token');
        if (row.cookies) open(row.cookies, uid, 'cookie');
        continue;
      }
      const hash = createHash('sha256').update([row.id, row.iv, row.encryptedToken].join('|')).digest('hex');
      if (quarantine.delete(hash)) {
        if (await tx.scheduledTask.count({ where: { userId: row.id, status: { in: ['PENDING','RUNNING'] } } }) ||
            await tx.pushDevice.count({ where: { owner: row.id } }) ||
            await tx.delegation.count({ where: { active: true, OR: [{ granterId: row.id }, { granteeId: row.id }] } }))
          throw new Error('Unexpected active dependency');
        const original = JSON.stringify([uid,row.iv,row.encryptedToken,row.cookies]);
        const sealed = seal(original, String(row.id), 'archive');
        const saved = await tx.legacyEnvelope.create({ data: { bindingId: row.id, sealed } });
        if (open(saved.sealed, String(row.id), 'archive') !== original) throw new Error('Archive failed');
        await tx.userBinding.update({ where: { id: row.id }, data: {
          encryptedToken: '', cookies: null, iv: '', sessionVersion: { increment: 1 }
        } });
        continue;
      }
      const decipher = createDecipheriv('aes-256-cbc', Buffer.from(old, 'hex'), Buffer.from(row.iv, 'hex'));
      const raw = Buffer.concat([decipher.update(Buffer.from(row.encryptedToken, 'hex')), decipher.final()]);
      const encryptedToken = seal(raw.toString(), uid, 'token');
      const cookies = row.cookies ? seal(row.cookies, uid, 'cookie') : null;
      if (!raw.equals(Buffer.from(open(encryptedToken, uid, 'token'))) ||
          (cookies && open(cookies, uid, 'cookie') !== row.cookies)) throw new Error('Rekey check failed');
      await tx.userBinding.update({ where: { id: row.id }, data: { encryptedToken, cookies, iv: 'v1' } });
    }
    if (quarantine.size) throw new Error('Unmatched envelope');
    const devices = await tx.pushDevice.findMany();
    for (const device of devices) {
      if (!device.endpoint.startsWith('https://')) { readDevice(device); continue; }
      const data = protectDevice(device.owner, device.endpoint, device.keys);
      const restored = readDevice({ ...data, owner: device.owner });
      if (restored.endpoint !== device.endpoint || JSON.stringify(restored.keys) !== JSON.stringify(device.keys))
        throw new Error('Device check failed');
      await tx.pushDevice.update({ where: { id: device.id }, data });
    }
    console.log('Validated bindings and devices', rows.length, devices.length);
  }, { timeout: 60000 });
}
main().catch(() => { console.error('Migration aborted'); process.exitCode = 1; }).finally(() => db.$disconnect());
