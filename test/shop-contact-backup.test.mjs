import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeFullBackup, encodeFullBackup } from '../full-backup.mjs';

test('shop backup restores contacts safely, including contact-only and legacy backups', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'checkbot-contact-backup-'));
  const random = () => randomBytes(16).toString('hex');
  const adminUser = random(), rootUser = random(), clerkUser = random(), otherUser = random();
  const adminPassword = random(), rootPassword = random(), filePassword = random();
  const server = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0',
      CHECKBOT_DB: join(directory, 'test.sqlite'), CHECKBOT_ADMIN_USER: adminUser,
      CHECKBOT_ADMIN_PASSWORD: adminPassword, CHECKBOT_SUPERADMIN_USER: rootUser,
      CHECKBOT_SUPERADMIN_PASSWORD: rootPassword, CHECKBOT_SECURE_COOKIE: '0',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(server, 'exit');
  try {
    const port = await Promise.race([
      once(server.stdout, 'data').then(([output]) => String(output).match(/127\.0\.0\.1:(\d+)/)?.[1]),
      exited.then(([code]) => { throw new Error('Server exited: ' + code); }),
    ]);
    assert.ok(port);
    async function request(path, { cookie, data, status = 200, method = data === undefined ? 'GET' : 'POST' } = {}) {
      const headers = {};
      if (cookie) headers.Cookie = cookie;
      if (data !== undefined && !(data instanceof FormData)) headers['Content-Type'] = 'application/json';
      const response = await fetch('http://127.0.0.1:' + port + path, {
        method, headers, body: data instanceof FormData ? data : JSON.stringify(data),
      });
      assert.equal(response.status, status, path);
      return response;
    }
    const login = async (username, password) => (await request('/api/login', { data: { username, password } })).headers.get('set-cookie').split(';')[0];
    const root = await login(rootUser, rootPassword);
    const admin = await login(adminUser, adminPassword);
    await request('/api/users', { cookie: admin, data: { name: 'حسابدار', username: clerkUser, password: adminPassword }, status: 201 });
    const clerk = await login(clerkUser, adminPassword);
    await request('/api/shops', { cookie: root, data: { shopName: 'مغازه دوم', name: 'مدیر دوم', username: otherUser, password: adminPassword }, status: 201 });
    const other = await login(otherUser, adminPassword);
    const add = async (name, accountingCode, cookie = admin) => (await (await request('/api/contacts', { cookie, data: { name, accountingCode }, status: 201 })).json());
    const remove = id => request('/api/contacts/' + id, { cookie: admin, method: 'DELETE', data: {} });
    const list = async (cookie = admin) => (await (await request('/api/contacts', { cookie })).json());
    const pairs = contacts => Object.fromEntries(contacts.map(({ name, accountingCode }) => [name, accountingCode]));
    async function exportFile() {
      const { path } = await (await request('/api/shop-backup/export', { cookie: admin, data: { password: filePassword }, status: 201 })).json();
      return Buffer.from(await (await request(path)).arrayBuffer());
    }
    async function restore(file, cookie = admin, status = 200) {
      const upload = new FormData();
      upload.set('backup', new Blob([file]), 'backup.checkbot');
      upload.set('password', filePassword);
      upload.set('confirm', 'yes');
      return (await request('/api/shop-backup/restore', { cookie, data: upload, status })).json();
    }

    const a = await add('علی کیانی', '۰۰۱۲');
    const b = await add('مریم', '2');
    const c = await add('رضا', '3');
    await add('ناصر', '');
    await remove((await add('حذف شده', '77')).id);
    await add('مخاطب مغازه دوم', '0012', other);
    const file = await exportFile();
    const snapshot = await decodeFullBackup(file, filePassword);
    assert.deepEqual(snapshot.transfers, []);
    assert.deepEqual(pairs(snapshot.contacts), { 'علی کیانی': '0012', 'مریم': '2', 'رضا': '3', 'ناصر': '' });
    await request('/api/shop-backup/export', { cookie: clerk, data: { password: filePassword }, status: 403 });
    await restore(file, clerk, 403);
    await restore(file, other, 400);

    await remove(a.id);
    await remove(c.id);
    await request('/api/contacts/' + b.id, { cookie: admin, method: 'PATCH', data: { name: 'مریم', accountingCode: '222' } });
    await add('نام تازه', '3');
    await add('مخاطب تازه', '99');
    assert.deepEqual((await restore(file)).contacts, { added: 1, existing: 1, skipped: 2 });
    assert.deepEqual((await restore(file)).contacts, { added: 0, existing: 2, skipped: 2 });
    const expected = { 'علی کیانی': '0012', 'مریم': '222', 'ناصر': '', 'نام تازه': '3', 'مخاطب تازه': '99' };
    assert.deepEqual(pairs(await list()), expected);
    assert.deepEqual(pairs(await list(other)), { 'مخاطب مغازه دوم': '0012' });
    const transfer = await (await request('/api/transfers', { cookie: admin, data: { amount: '100', sender: 'علی', recipient: 'مریم' }, status: 201 })).json();
    await request('/api/transfers/' + transfer.id + '/receipts', { cookie: admin, data: { amount: '40' }, status: 201 });
    const ledger = await decodeFullBackup(await exportFile(), filePassword);
    await request('/api/transfers/' + transfer.id, { cookie: admin, method: 'DELETE', data: {} });
    // Invalid contacts must be rejected before any ledger changes.
    const invalid = structuredClone(ledger);
    invalid.contacts.push({ name: 'علي كياني', accountingCode: '123' });
    await restore(await encodeFullBackup(invalid, filePassword), admin, 400);
    assert.deepEqual(await (await request('/api/transfers', { cookie: admin })).json(), []);
    assert.deepEqual(pairs(await list()), expected);
    delete ledger.contacts;
    const legacy = await restore(await encodeFullBackup(ledger, filePassword));
    assert.equal(legacy.transfers.restored, 1);
    assert.equal(legacy.contacts, undefined);
    const restored = await (await request('/api/transfers', { cookie: admin })).json();
    assert.equal(restored[0].receipts.length, 1);
    assert.deepEqual(pairs(await list()), expected);
  } finally {
    server.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
});
