import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const password = 'example-password-123';
const created = '2026-12-13T10:00:00.000Z';

function seedSingleShop(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
        password TEXT NOT NULL, role TEXT CHECK(role IN ('admin', 'accountant')), deleted_at TEXT
      );
      CREATE UNIQUE INDEX one_admin ON users(role) WHERE role = 'admin';
      CREATE TABLE transfers (
        id INTEGER PRIMARY KEY, amount TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL,
        baabroo INTEGER NOT NULL, user_id INTEGER REFERENCES users(id), created TEXT NOT NULL
      );
      CREATE TABLE backup_aliases (
        kind TEXT NOT NULL, source_key TEXT NOT NULL, record_id INTEGER NOT NULL, PRIMARY KEY (kind, source_key)
      );
      INSERT INTO backup_aliases VALUES ('transfers', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 42);
    `);
    const digest = scryptSync(password, 'test-salt', 64).toString('hex');
    db.prepare("INSERT INTO users VALUES (7, 'legacyadmin', 'مدیر قبلی', ?, 'admin', NULL)").run('test-salt:' + digest);
    db.prepare("INSERT INTO transfers VALUES (42, '1000000000', 'طرف قدیمی', 'گیرنده قدیمی', 0, 7, ?)").run(created);
  } finally {
    db.close();
  }
}

test('legacy shop migration and tenant boundaries across roles and record IDs', { timeout: 20000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'checkbot-shops-'));
  const dbPath = join(folder, 'shops.sqlite');
  let server;
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  async function start() {
    server = spawn(process.execPath, ['server.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', CHECKBOT_DB: dbPath,
        CHECKBOT_ADMIN_PASSWORD: '', CHECKBOT_SUPERADMIN_USER: 'platform',
        CHECKBOT_SUPERADMIN_PASSWORD: password, CHECKBOT_SECURE_COOKIE: '0' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const port = await Promise.race([
      once(server.stdout, 'data').then(([output]) => String(output).match(/127\.0\.0\.1:(\d+)/)?.[1]),
      once(server, 'exit').then(([code]) => { throw new Error('Server exited with code ' + code); }),
    ]);
    assert.ok(port);
    return 'http://127.0.0.1:' + port;
  }
  let base;
  async function api(path, cookie, { data, method = data === undefined ? 'GET' : 'POST', status = 200 } = {}) {
    const headers = {};
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + '/api/' + path, { method, headers, body: JSON.stringify(data) });
    assert.equal(response.status, status, method + ' ' + path);
    return { body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const login = username => api('login', null, { data: { username, password } });
  try {
    seedSingleShop(dbPath);
    base = await start();
    const owner = await login('platform');
    const legacy = await login('legacyadmin');
    assert.equal(owner.body.role, 'superadmin');
    assert.equal(legacy.body.shop_name, 'مغازهٔ اولیه');
    assert.deepEqual((await api('transfers', legacy.cookie)).body.map(item => item.id), [42]);
    assert.equal((await api('shops', owner.cookie)).body[0].admin_username, 'legacyadmin');
    await api('transfers', owner.cookie, { status: 403 });
    await api('shops', legacy.cookie, { data: {}, status: 403 });

    for (const [username, shopName] of [['adminone', 'مغازه یک'], ['admintwo', 'مغازه دو']]) {
      await api('shops', owner.cookie, { data: { username, shopName, password, name: username, role: 'superadmin' }, status: 201 });
    }
    await api('shops', owner.cookie, { data: { username: 'adminone', shopName: 'تکراری', password, name: 'نمونه' }, status: 409 });
    assert.equal((await api('shops', owner.cookie)).body.length, 3);
    const one = (await login('adminone')).cookie;
    const two = (await login('admintwo')).cookie;
    await api('users', one, { data: { username: 'clerkone', password, name: 'حسابدار یک' }, status: 201 });
    await api('users', two, { data: { username: 'clerktwo', password, name: 'حسابدار دو', role: 'admin' }, status: 201 });
    const clerk = await login('clerkone');
    const foreign = await login('clerktwo');
    assert.equal(foreign.body.role, 'accountant');
    const mutate = (method, status = 404, data = {}) => ({ method, status, data });
    assert.deepEqual((await api('users', one)).body.map(item => item.username), ['adminone', 'clerkone']);
    await api('users', clerk.cookie, { status: 403 });
    await api('users/' + foreign.body.id, one, mutate('DELETE'));
    await api('users/' + foreign.body.id, one, mutate('PATCH', 404, { username: 'someone', name: 'نمونه' }));
    await api('users/' + foreign.body.id + '/password', one, mutate('POST', 404, { password }));

    const { body: transfer } = await api('transfers', clerk.cookie, {
      data: { amount: '10', sender: 'فروشنده', recipient: 'گیرنده خصوصی' }, status: 201,
    });
    const { body: receipt } = await api('transfers/' + transfer.id + '/receipts', one, { data: { amount: '6' }, status: 201 });
    assert.deepEqual((await api('transfers', two)).body, []);
    assert.deepEqual((await api('contacts', two)).body, []);
    assert.equal((await api('transfers', one)).body[0].receipts[0].id, receipt.id);
    await api('transfers/' + transfer.id, two, mutate('DELETE'));
    await api('transfers/' + transfer.id, foreign.cookie, mutate('PATCH'));
    await api('transfers/' + transfer.id + '/receipts', two, { data: { amount: '6' }, status: 404 });
    await api('receipts/' + receipt.id, two, mutate('DELETE'));
    await api('receipts/' + receipt.id, two, mutate('PATCH'));
    await api('reactions', two, { data: { target: 'transfer', id: transfer.id, emoji: 'heart', active: true }, status: 404 });
    const contact = (await api('contacts', one)).body[0];
    await api('contacts/' + contact.id, two, mutate('PATCH', 404, { name: 'نام دیگر' }));
    await api('contacts/' + contact.id, two, mutate('DELETE'));
    await api('contacts', two, { data: { name: contact.name }, status: 201 });

    const { body: message } = await api('chat/messages', one, {
      data: { clientId: '00000000-0000-4000-8000-000000000001', message: 'پیام خصوصی' }, status: 201,
    });
    assert.equal((await api('chat/unread', two)).body.unread, 0);
    assert.equal((await api('chat/unread', clerk.cookie)).body.unread, 1);
    assert.deepEqual((await api('chat?before=' + (message.id + 1), two)).body.messages, []);
    await api('chat/read', two, { data: { through: message.id }, status: 404 });

    const backup = { version: 1, transfers: [{ id: 42, key: 'a'.repeat(32), amount: '1000000000', created,
      sender: 'نمونه بک‌آپ', description: '', recipient: 'نمونه گیرنده', author: '', baabroo: 0, heartClosed: 0,
      receipts: [{ id: receipt.id, key: 'b'.repeat(32), amount: '1000000000', created, author: '', note: '', trackingCode: '' }] }] };
    const restore = async cookie => (await api('backup/import', cookie, { data: backup })).body;
    assert.equal((await restore(legacy.cookie)).transfers.existing, 1);
    assert.equal((await restore(one)).transfers.added, 1);
    assert.equal((await restore(two)).receipts.added, 1);
    assert.equal((await restore(two)).transfers.existing, 1);
    assert.equal((await api('transfers', two)).body.length, 1);
    assert.equal((await api('transfers', one)).body.length, 2);

    await stop();
    base = await start();
    assert.equal((await api('shops', owner.cookie)).body.length, 3);
    assert.equal((await api('transfers', legacy.cookie)).body[0].id, 42);
    assert.equal((await api('transfers', two)).body.length, 1);
  } finally {
    await stop();
    await rm(folder, { recursive: true, force: true });
  }
});
