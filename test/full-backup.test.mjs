import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeFullBackup, encodeFullBackup } from '../full-backup.mjs';

test('only the superadmin can export and restore a complete encrypted snapshot atomically', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'checkbot-full-backup-test-'));
  const adminPassword = 'test-shop-password';
  const superPassword = 'test-super-password';
  const filePassword = 'test-file-password';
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
    async function request(path, { cookie, data, status = 200 } = {}) {
      const headers = {};
      if (cookie) headers.Cookie = cookie;
      if (data !== undefined && !(data instanceof FormData)) headers['Content-Type'] = 'application/json';
      const response = await fetch(base + path, {
        method: data === undefined ? 'GET' : 'POST',
        headers, body: data instanceof FormData ? data : JSON.stringify(data),
      });
      assert.equal(response.status, status);
      return response;
    }
    async function login(username, password) {
      const response = await request('/api/login', { data: { username, password } });
      return response.headers.get('set-cookie').split(';')[0];
    }
    async function restore(file, { cookie, password = filePassword, confirm = 'yes', status = 200 }) {
      const upload = new FormData();
      upload.set('backup', new Blob([file]), 'backup.checkbot');
      upload.set('password', password);
      upload.set('confirm', confirm);
      return request('/api/system-backup/restore', { cookie, data: upload, status });
    }

    const root = await login('superadmin', superPassword);
    const admin = await login('admin', adminPassword);
    const downloadRequest = { password: filePassword };
    await request('/api/system-backup/export', { data: downloadRequest, status: 401 });
    await request('/api/system-backup/export', { cookie: admin, data: downloadRequest, status: 403 });
    const transfer = await (await request('/api/transfers', {
      cookie: admin, data: { amount: '100', sender: 'علی', recipient: 'رضا', description: 'آزمایش' }, status: 201,
    })).json();
    await request('/api/transfers/' + transfer.id + '/receipts', {
      cookie: admin, data: { amount: '40', trackingCode: '00042' }, status: 201,
    });
    await request('/api/contacts', { cookie: admin, data: { name: 'مخاطب اصلی', accountingCode: '0370' }, status: 201 });
    await request('/api/chat/messages', {
      cookie: admin, data: { clientId: '00000000-0000-4000-8000-000000000001', message: 'پیام اصلی' }, status: 201,
    });

    const { path, filename } = await (await request('/api/system-backup/export', {
      cookie: root, data: downloadRequest, status: 201,
    })).json();
    assert.match(filename, /^checkbot-full-.+\.checkbot$/);
    const attachment = await request(path);
    assert.equal(attachment.headers.get('content-disposition'), `attachment; filename="${filename}"`);
    const file = Buffer.from(await attachment.arrayBuffer());
    const snapshot = await decodeFullBackup(file, filePassword);
    assert.equal(snapshot.tables.sessions, undefined);
    assert.equal(snapshot.tables.receipts[0].tracking_code, '00042');
    assert.equal(snapshot.tables.contacts[0].name, 'مخاطب اصلی');
    assert.equal(snapshot.tables.chat_messages[0].message, 'پیام اصلی');

    await request('/api/contacts', { cookie: admin, data: { name: 'مخاطب تازه' }, status: 201 });
    await restore(file, { cookie: admin, status: 403 });
    await restore(file, { cookie: root, confirm: 'no', status: 400 });
    await restore(file, { cookie: root, password: 'wrong-test-password', status: 400 });
    const corrupt = Buffer.from(file);
    corrupt[corrupt.length - 1] ^= 1;
    await restore(corrupt, { cookie: root, status: 400 });
    snapshot.tables.receipts[0].transfer_id = 9000;
    const broken = await encodeFullBackup(snapshot, filePassword);
    await restore(broken, { cookie: root, status: 400 });
    assert.equal((await (await request('/api/contacts', { cookie: admin })).json()).length, 2);

    const restored = await restore(file, { cookie: root });
    assert.match(restored.headers.get('set-cookie'), /Max-Age=0/);
    await request('/api/me', { cookie: root, status: 401 });
    await request('/api/me', { cookie: admin, status: 401 });
    await request(path, { status: 404 });
    const signedIn = await login('admin', adminPassword);
    const contacts = await (await request('/api/contacts', { cookie: signedIn })).json();
    assert.deepEqual(contacts.map(contact => contact.name), ['مخاطب اصلی']);
    const transfers = await (await request('/api/transfers', { cookie: signedIn })).json();
    assert.equal(transfers[0].receipts[0].tracking_code, '00042');
    await login('superadmin', superPassword);
  } finally {
    server.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
});
