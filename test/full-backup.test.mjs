import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, readFile, stat, rename } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeFullBackup, encodeFullBackup } from '../full-backup.mjs';

test('only the superadmin can export and restore a complete encrypted snapshot atomically', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'checkbot-full-backup-test-'));
  const adminPassword = randomBytes(16).toString('hex');
  const superPassword = randomBytes(16).toString('hex');
  const keyPath = join(directory, 'test.sqlite.backup-key');
  let fileKey;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0',
      CHECKBOT_DB: join(directory, 'test.sqlite'), CHECKBOT_ADMIN_USER: 'admin',
      CHECKBOT_ADMIN_PASSWORD: adminPassword, CHECKBOT_SUPERADMIN_USER: 'superadmin',
      CHECKBOT_SUPERADMIN_PASSWORD: superPassword, CHECKBOT_SECURE_COOKIE: '0',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(server, 'exit');
  try {
    const port = await Promise.race([
      once(server.stdout, 'data').then(([output]) => String(output).match(/127\.0\.0\.1:(\d+)/)?.[1]),
      exited.then(([code]) => { throw new Error('Server exited with code ' + code); }),
    ]);
    assert.ok(port);
    const base = 'http://127.0.0.1:' + port;
    async function request(path, { cookie, data, status = 200, method = data === undefined ? 'GET' : 'POST' } = {}) {
      const headers = {};
      if (cookie) headers.Cookie = cookie;
      if (data !== undefined && !(data instanceof FormData)) headers['Content-Type'] = 'application/json';
      const response = await fetch(base + path, {
        method,
        headers, body: data instanceof FormData ? data : JSON.stringify(data),
      });
      assert.equal(response.status, status);
      return response;
    }
    async function login(username, password) {
      const response = await request('/api/login', { data: { username, password } });
      return response.headers.get('set-cookie').split(';')[0];
    }
    async function restore(file, { cookie, confirm = 'yes', status = 200, scope = 'system' }) {
      const upload = new FormData();
      upload.set('backup', new Blob([file]), 'backup.checkbot');
      upload.set('confirm', confirm);
      return request(`/api/${scope}-backup/restore`, { cookie, data: upload, status });
    }

    const root = await login('superadmin', superPassword);
    const admin = await login('admin', adminPassword);
    const downloadRequest = {};
    await request('/api/system-backup/export', { data: downloadRequest, status: 401 });
    await request('/api/system-backup/export', { cookie: admin, data: downloadRequest, status: 403 });
    const transfer = await (await request('/api/transfers', {
      cookie: admin, data: { amount: '100', sender: 'علی', recipient: 'رضا', description: 'آزمایش' }, status: 201,
    })).json();
    await request('/api/transfers/' + transfer.id + '/receipts', {
      cookie: admin, data: { amount: '40', trackingCode: '00042' }, status: 201,
    });
    const checkDay = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: 'Asia/Tehran' }).format(new Date());
    const checkPath = '/api/daily-checklist?day=' + checkDay;
    const [entry] = await (await request(checkPath, { cookie: admin })).json();
    await request('/api/daily-checklist', { cookie: admin, data: { day: checkDay, key: entry.key, fingerprint: entry.fingerprint, completed: true } });
    await request('/api/transfers/' + transfer.id + '/system-registration', { cookie: admin, method: 'PATCH', data: { registered: true } });
    const followup = await (await request('/api/follow-ups', {
      cookie: admin, data: { transferId: transfer.id, note: 'گرفتن تأیید' },
    })).json();
    await request('/api/follow-ups/' + followup.id, {
      cookie: admin, method: 'PATCH', data: { result: 'تأیید دریافت شد' },
    });
    await request('/api/follow-ups/' + followup.id, {
      cookie: admin, method: 'PATCH', data: { reopen: true },
    });
    await request('/api/contacts', { cookie: admin, data: { name: 'مخاطب اصلی', accountingCode: '0370' }, status: 201 });
    await request('/api/chat/messages', {
      cookie: admin, data: { clientId: '00000000-0000-4000-8000-000000000001', message: 'پیام اصلی' }, status: 201,
    });
    await request('/api/users', {
      cookie: admin, data: { name: 'حسابدار نمونه', username: 'clerk', password: adminPassword }, status: 201,
    });
    const clerk = await login('clerk', adminPassword);
    await request('/api/shop-backup/export', { cookie: clerk, data: downloadRequest, status: 403 });
    await request('/api/shops', {
      cookie: root, data: { shopName: 'مغازه دوم', name: 'مدیر دوم', username: 'second-admin', password: adminPassword },
      status: 201,
    });
    const secondAdmin = await login('second-admin', adminPassword);
    await request('/api/follow-ups/' + followup.id, {
      cookie: secondAdmin, method: 'PATCH', data: { result: 'نباید ذخیره شود' }, status: 404,
    });
    assert.deepEqual(await (await request('/api/follow-ups', { cookie: secondAdmin })).json(), []);
    const partialTransfer = await (await request('/api/transfers', {
      cookie: secondAdmin, data: { amount: '90', sender: 'حواله خصوصی', recipient: 'رضا', description: 'مغازه دوم' },
      status: 201,
    })).json();
    const partialPath = '/api/transfers/' + partialTransfer.id;
    await request(partialPath + '/receipts', { cookie: secondAdmin, data: { amount: '20' }, status: 201 });
    await request(partialPath + '/system-registration', { cookie: secondAdmin, method: 'PATCH', data: { registered: true } });
    await request(partialPath + '/receipts', { cookie: secondAdmin, data: { amount: '10' }, status: 201 });
    const { path: shopPath, filename: shopFilename } = await (await request('/api/shop-backup/export', {
      cookie: admin, data: downloadRequest, status: 201,
    })).json();
    assert.match(shopFilename, /^checkbot-shop-.+\.checkbot$/);
    const shopFile = Buffer.from(await (await request(shopPath)).arrayBuffer());
    fileKey = await readFile(keyPath);
    assert.equal(fileKey.length, 32);
    if (process.platform !== 'win32') assert.equal((await stat(keyPath)).mode & 0o777, 0o600);
    const shopSnapshot = await decodeFullBackup(shopFile, fileKey);
    assert.equal(shopSnapshot.tables, undefined);
    assert.deepEqual(shopSnapshot.transfers.map(row => row.id), [transfer.id]);
    assert.equal(shopSnapshot.transfers[0].systemRegistered, 1);
    await restore(shopFile, { cookie: clerk, status: 403, scope: 'shop' });
    await restore(shopFile, { cookie: secondAdmin, status: 400, scope: 'shop' });
    await restore(Buffer.from('<html>backup</html>'), { cookie: admin, status: 400, scope: 'shop' });
    await restore(shopFile, { cookie: root, status: 400 });

    const oldClerk = await (await request('/api/me', { cookie: clerk })).json();
    await request('/api/users/' + oldClerk.id, { cookie: admin, method: 'DELETE', data: {} });
    const newClerkPassword = randomBytes(16).toString('hex');
    await request('/api/users', { cookie: admin, data: { name: 'حسابدار جدید', username: 'clerk', password: newClerkPassword }, status: 201 });
    const newClerk = await login('clerk', newClerkPassword);
    const newClerkId = (await (await request('/api/me', { cookie: newClerk })).json()).id;
    assert.notEqual(newClerkId, oldClerk.id);
    const { path, filename } = await (await request('/api/system-backup/export', {
      cookie: root, data: downloadRequest, status: 201,
    })).json();
    assert.match(filename, /^checkbot-full-.+\.checkbot$/);
    const attachment = await request(path);
    assert.equal(attachment.headers.get('content-disposition'), `attachment; filename="${filename}"`);
    const file = Buffer.from(await attachment.arrayBuffer());
    const snapshot = await decodeFullBackup(file, fileKey);
    assert.equal(snapshot.tables.sessions, undefined);
    assert.equal(snapshot.tables.users.filter(user => user.username === 'clerk').length, 2);
    assert.equal(snapshot.tables.daily_checklist.length, 1);
    assert.equal(snapshot.tables.daily_checklist[0].completed_by, 'مدیر سامانه');
    assert.equal(snapshot.tables.receipts[0].tracking_code, '00042');
    assert.equal(snapshot.tables.transfers.find(row => row.id === transfer.id).system_registered, 1);
    assert.equal(snapshot.tables.receipts[0].system_registered, 1);
    assert.equal(snapshot.tables.receipts[0].registration_checkpoint, 1);
    assert.equal(snapshot.tables.contacts[0].name, 'مخاطب اصلی');
    assert.equal(snapshot.tables.chat_messages[0].message, 'پیام اصلی');
    assert.ok(snapshot.tables.recent_changes.some(row => row.action === 'receipt-created'));
    assert.equal(snapshot.tables.transfer_followups[0].result, 'تأیید دریافت شد');
    assert.equal(snapshot.tables.transfer_followups[0].pending, 1);
    const addedAt = snapshot.tables.transfer_followups[0].added_at;
    assert.ok(Number.isFinite(Date.parse(addedAt)));
    const oldFollowupSnapshot = structuredClone(snapshot);
    delete oldFollowupSnapshot.tables.transfer_followups[0].pending;
    delete oldFollowupSnapshot.tables.transfer_followups[0].added_at;
    delete oldFollowupSnapshot.tables.daily_checklist[0].completed_by;
    for (const receipt of oldFollowupSnapshot.tables.receipts) { delete receipt.system_registered; delete receipt.registration_checkpoint; }
    const oldFollowupFile = await encodeFullBackup(oldFollowupSnapshot, fileKey);
    const legacy = structuredClone(snapshot);
    delete legacy.tables.transfer_followups;
    delete legacy.tables.recent_changes;
    delete legacy.tables.daily_checklist;
    for (const transfer of legacy.tables.transfers) delete transfer.system_registered;
    for (const receipt of legacy.tables.receipts) { delete receipt.system_registered; delete receipt.registration_checkpoint; }
    const legacyFile = await encodeFullBackup(legacy, fileKey);

    await restore(file, { cookie: admin, status: 400, scope: 'shop' });
    await request('/api/transfers/' + transfer.id, { cookie: admin, method: 'DELETE', data: {} });
    const later = await (await request('/api/transfers', {
      cookie: admin, data: { amount: '80', sender: 'ثبت جدید', recipient: 'رضا' }, status: 201,
    })).json();
    const shopResult = await (await restore(shopFile, { cookie: admin, scope: 'shop', confirm: 'no' })).json();
    assert.equal(shopResult.transfers.restored, 1);
    const shopTransfers = await (await request('/api/transfers', { cookie: admin })).json();
    assert.deepEqual(shopTransfers.map(row => row.id), [later.id, transfer.id]);
    assert.equal(shopTransfers[1].receipts[0].tracking_code, '00042');
    assert.equal((await (await request('/api/transfers', { cookie: secondAdmin })).json()).length, 1);

    await request('/api/contacts', { cookie: admin, data: { name: 'مخاطب تازه' }, status: 201 });
    await restore(file, { cookie: admin, status: 403 });
    await restore(file, { cookie: root, confirm: 'no', status: 400 });
    await restore(await encodeFullBackup(snapshot, randomBytes(32)), { cookie: root, status: 400 });
    const oldEnvelope = Buffer.from(file);
    oldEnvelope.write('CHECKBOT1');
    await restore(oldEnvelope, { cookie: root, status: 400 });
    await rename(keyPath, keyPath + '.saved');
    try {
      await restore(file, { cookie: root, status: 400 });
      await assert.rejects(stat(keyPath), { code: 'ENOENT' });
    } finally {
      await rename(keyPath + '.saved', keyPath);
    }
    const corrupt = Buffer.from(file);
    corrupt[corrupt.length - 1] ^= 1;
    await restore(corrupt, { cookie: root, status: 400 });
    snapshot.tables.receipts[0].transfer_id = 9000;
    const broken = await encodeFullBackup(snapshot, fileKey);
    await restore(broken, { cookie: root, status: 400 });
    assert.equal((await (await request('/api/contacts', { cookie: admin })).json()).length, 2);

    const restored = await restore(file, { cookie: root });
    assert.deepEqual(await readFile(keyPath), fileKey);
    assert.match(restored.headers.get('set-cookie'), /Max-Age=0/);
    await request('/api/me', { cookie: root, status: 401 });
    await request('/api/me', { cookie: admin, status: 401 });
    await request(path, { status: 404 });
    const signedIn = await login('admin', adminPassword);
    await request('/api/login', { data: { username: 'clerk', password: adminPassword }, status: 401 });
    const restoredClerk = await login('clerk', newClerkPassword);
    assert.equal((await (await request('/api/me', { cookie: restoredClerk })).json()).id, newClerkId);
    const [restoredTick] = await (await request(checkPath, { cookie: signedIn })).json();
    assert.equal(restoredTick.completed, true);
    assert.equal(restoredTick.completedBy, 'مدیر سامانه');
    const contacts = await (await request('/api/contacts', { cookie: signedIn })).json();
    assert.deepEqual(contacts.map(contact => contact.name), ['مخاطب اصلی']);
    const transfers = await (await request('/api/transfers', { cookie: signedIn })).json();
    assert.equal(transfers[0].receipts[0].tracking_code, '00042');
    assert.equal(transfers[0].system_registered, 1);
    assert.equal(transfers[0].receipts[0].system_registered, 1);
    assert.equal(transfers[0].receipts[0].registration_checkpoint, 1);
    const restoredSecond = await login('second-admin', adminPassword);
    const partial = await (await request(partialPath, { cookie: restoredSecond })).json();
    assert.equal(partial.system_registered, 0);
    assert.deepEqual(partial.receipts.map(row => row.system_registered), [1, 0]);

    const entries = await (await request('/api/follow-ups', { cookie: signedIn })).json();
    assert.equal(entries[0].note, 'گرفتن تأیید');
    assert.equal(entries[0].result, 'تأیید دریافت شد');
    assert.equal(entries[0].transfer.followup_pending, 1);
    assert.equal(entries[0].added_at, addedAt);
    const signedInRoot = await login('superadmin', superPassword);
    await restore(oldFollowupFile, { cookie: signedInRoot });
    const oldFollowupAdmin = await login('admin', adminPassword);
    const [anonymousTick] = await (await request(checkPath, { cookie: oldFollowupAdmin })).json();
    assert.equal(anonymousTick.completed, true);
    assert.equal(anonymousTick.completedBy, null);
    const oldFollowups = await (await request('/api/follow-ups', { cookie: oldFollowupAdmin })).json();
    assert.equal(oldFollowups[0].transfer.followup_pending, 0);
    assert.equal(oldFollowups[0].transfer.receipts[0].system_registered, 1);
    assert.equal(oldFollowups[0].added_at, null);
    const legacyRoot = await login('superadmin', superPassword);
    await restore(legacyFile, { cookie: legacyRoot });
    const legacyAdmin = await login('admin', adminPassword);
    assert.deepEqual(await (await request('/api/follow-ups', { cookie: legacyAdmin })).json(), []);
    assert.equal((await (await request('/api/transfers', { cookie: legacyAdmin })).json())[0].system_registered, 0);
  } finally {
    server.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
});
