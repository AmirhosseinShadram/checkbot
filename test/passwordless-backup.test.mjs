import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeFullBackup, decodeFullBackup } from '../full-backup.mjs';

test('portable backups need no key and check for accidental damage and old formats', async () => {
  const snapshot = { version: 1, data: 'نمونه محرمانه' };
  const file = await encodeFullBackup(snapshot);
  assert.equal(file.subarray(0, 9).toString(), 'CHECKBOT3');
  assert.deepEqual(JSON.parse(gunzipSync(file.subarray(41)).toString()), snapshot);
  assert.deepEqual(await decodeFullBackup(file), snapshot);
  await assert.rejects(decodeFullBackup(file.subarray(0, 20)), { status: 400 });
  for (const prefix of ['CHECKBOT1', 'CHECKBOT2']) {
    const oldFile = Buffer.from(file);
    oldFile.write(prefix);
    await assert.rejects(decodeFullBackup(oldFile), { status: 400 });
  }
  file[file.length - 1] ^= 1;
  await assert.rejects(decodeFullBackup(file), { status: 400 });
});

test('backup forms and guide do not request any password; download starts automatically', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const guide = await readFile(new URL('../public/section-guide.js', import.meta.url), 'utf8');
  const exportForm = html.match(/<form id="system-backup-export-form">[\s\S]*?<\/form>/)[0];
  const restoreForm = html.match(/<form id="system-backup-restore-form">[\s\S]*?<\/form>/)[0];
  assert.doesNotMatch(exportForm + restoreForm, /name="password"/);
  assert.match(exportForm, /type="submit"/);
  assert.match(restoreForm, /name="confirm"/);
  assert.match(app, /fullBackupLink\.click\(\)/);
  assert.doesNotMatch(guide, /system-backup-export-form input\[name="password"\]/);
});


test('full backup restores former superadmin credentials on an independent fresh server without any key', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'checkbot-portable-'));
  const random = () => randomBytes(18).toString('hex');
  const original = { username: random(), password: random() };
  const temporary = { username: random(), password: random() };
  const shop = { username: random(), password: random() };
  const servers = [];
  async function start(name, root, withShop = false) {
    const db = join(dir, name + '.sqlite');
    const server = spawn(process.execPath, ['server.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', CHECKBOT_DB: db, CHECKBOT_SECURE_COOKIE: '0',
        CHECKBOT_SUPERADMIN_USER: root.username, CHECKBOT_SUPERADMIN_PASSWORD: root.password,
        CHECKBOT_ADMIN_USER: shop.username, CHECKBOT_ADMIN_PASSWORD: withShop ? shop.password : '' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const exited = once(server, 'exit');
    servers.push({ server, exited });
    const port = await Promise.race([
      once(server.stdout, 'data').then(([output]) => String(output).match(/127\.0\.0\.1:(\d+)/)?.[1]),
      exited.then(([code]) => { throw new Error('Server exited: ' + code); }),
    ]);
    assert.ok(port);
    async function request(path, { cookie, data, status = 200 } = {}) {
      const headers = {};
      if (cookie) headers.Cookie = cookie;
      if (data !== undefined && !(data instanceof FormData)) headers['Content-Type'] = 'application/json';
      const response = await fetch('http://127.0.0.1:' + port + path, {
        method: data === undefined ? 'GET' : 'POST', headers,
        body: data instanceof FormData ? data : JSON.stringify(data),
      });
      assert.equal(response.status, status, path);
      return response;
    }
    async function login(credentials, status = 200) {
      const response = await request('/api/login', { data: credentials, status });
      return response.headers.get('set-cookie')?.split(';')[0];
    }
    return { request, login, db, server, exited };
  }
  try {
    const source = await start('original', original, true);
    const root = await source.login(original);
    const admin = await source.login(shop);
    await source.request('/api/contacts', { cookie: admin, data: { name: 'نمونه', accountingCode: '123' }, status: 201 });
    const { path } = await (await source.request('/api/system-backup/export', { cookie: root, data: {}, status: 201 })).json();
    const response = await source.request(path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const file = Buffer.from(await response.arrayBuffer());
    const snapshot = await decodeFullBackup(file);
    const account = snapshot.tables.users.find(user => user.username === original.username);
    assert.notEqual(account.password, original.password);
    assert.match(account.password, /^[a-f0-9]{32}:[a-f0-9]{128}$/);
    assert.equal(snapshot.tables.sessions, undefined);
    await assert.rejects(stat(source.db + '.backup-key'), { code: 'ENOENT' });
    source.server.kill();
    await source.exited;
    const target = await start('replacement', temporary);
    const tempSession = await target.login(temporary);
    const upload = new FormData();
    upload.set('backup', new Blob([file]), 'backup.checkbot');
    upload.set('confirm', 'yes');
    await target.request('/api/system-backup/restore', { cookie: tempSession, data: upload });
    await target.request('/api/me', { cookie: tempSession, status: 401 });
    await target.login(temporary, 401);
    const restoredRoot = await target.login(original);
    assert.equal((await (await target.request('/api/me', { cookie: restoredRoot })).json()).role, 'superadmin');
    const restoredAdmin = await target.login(shop);
    const contacts = await (await target.request('/api/contacts', { cookie: restoredAdmin })).json();
    assert.deepEqual(contacts.map(c => [c.name, c.accountingCode]), [['نمونه', '123']]);
    await assert.rejects(stat(target.db + '.backup-key'), { code: 'ENOENT' });
  } finally {
    for (const { server, exited } of servers) { server.kill(); await exited; }
    await rm(dir, { recursive: true, force: true });
  }
});
