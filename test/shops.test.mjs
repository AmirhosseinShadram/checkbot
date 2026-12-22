import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, scryptSync } from 'node:crypto';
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
    const { body: legacyTransfers } = await api('transfers', legacy.cookie);
    assert.deepEqual(legacyTransfers.map(item => item.id), [42]);
    assert.equal(legacyTransfers[0].description, '');
    assert.equal(legacyTransfers[0].system_registered, 0);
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
      data: { amount: '10', sender: 'فروشنده', recipient: 'گیرنده خصوصی', description: 'اسم حساب مغازه یک' }, status: 201,
    });
    const { body: receipt } = await api('transfers/' + transfer.id + '/receipts', one, { data: { amount: '6' }, status: 201 });
    assert.deepEqual((await api('transfers', two)).body, []);
    assert.deepEqual((await api('contacts', two)).body, []);
    assert.equal((await api('transfers', one)).body[0].receipts[0].id, receipt.id);
    assert.deepEqual((await api('transfers/' + transfer.id, one)).body, (await api('transfers', one)).body[0]);
    await api('transfers/' + transfer.id, two, { status: 404 });
    await api('transfers/' + transfer.id, foreign.cookie, { status: 404 });

    await api('transfers/' + transfer.id, two, mutate('DELETE'));
    await api('transfers/' + transfer.id, foreign.cookie, mutate('PATCH'));
    await api('transfers/' + transfer.id + '/receipts', two, { data: { amount: '6' }, status: 404 });
    await api('receipts/' + receipt.id, two, mutate('DELETE'));
    await api('transfers/' + transfer.id + '/receipts/delete', two, { data: { receiptIds: [receipt.id] }, status: 404 });
    await api('receipts/' + receipt.id, two, mutate('PATCH'));
    await api('reactions', two, { data: { target: 'transfer', id: transfer.id, emoji: 'heart', active: true }, status: 404 });
    await api('reactions', two, { data: { target: 'transfer', id: transfer.id, emoji: 'fire', active: true }, status: 404 });
    await api('transfers/' + transfer.id + '/system-registration', two, mutate('PATCH', 404, { registered: true }));
    // Only deletions and balance exceptions are visible, not routine changes.
    assert.deepEqual((await api('recent-changes', clerk.cookie)).body, []);
    const fire = active => api('reactions', clerk.cookie, { data: { target: 'transfer', id: transfer.id, emoji: 'fire', active } });
    await fire(true); await fire(true); await fire(false);
    const { body: extra } = await api('transfers/' + transfer.id + '/receipts', one, { data: { amount: '4' }, status: 201 });
    await fire(true); await fire(false); // exactly paid; no shortage warning.
    const extraPath = 'receipts/' + extra.id;
    await api(extraPath, one, mutate('PATCH', 200, { amount: '6.000000001' }));
    await api(extraPath, one, mutate('PATCH', 200, { trackingCode: 'فقط توضیح' }));
    await api(extraPath, one, mutate('PATCH', 200, { amount: '5' }));
    const transferPath = 'transfers/' + transfer.id;
    await api(transferPath, one, mutate('PATCH', 200, { amount: '9', sender: 'فروشنده', recipient: 'گیرنده خصوصی' }));
    await api(transferPath, one, mutate('PATCH', 200, { amount: '10', sender: 'فروشنده', recipient: 'گیرنده خصوصی' }));
    await fire(true); await fire(false); // overpaid; no shortage warning.
    const { body: extra2 } = await api(transferPath + '/receipts', one, { data: { amount: '3' }, status: 201 });
    await api('receipts/' + extra2.id, one, mutate('DELETE', 200));
    await api(extraPath, one, mutate('DELETE', 200));
    const { body: changes } = await api('recent-changes', clerk.cookie);
    assert.deepEqual(changes.map(item => [item.action, item.amount]), [
      ['receipt-deleted', '5000000000'], ['receipt-deleted', '3000000000'], ['overpayment', '4000000000'],
      ['overpayment', '2000000000'], ['overpayment', '2000000001'], ['fire-shortage', '4000000000'],
    ]);
    assert.ok(changes.every(item => item.transfer_id === transfer.id && item.available === 1 && Number.isFinite(Date.parse(item.created))));
    assert.equal(changes.at(-1).actor, 'حسابدار یک');
    assert.match(changes.at(-1).subject, /گیرنده خصوصی/);
    // More than 100 newer ordinary audit rows must not bury an older alert.
    const auditDb = new DatabaseSync(dbPath);
    try {
      auditDb.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<105)
        INSERT INTO recent_changes (shop_id, actor, action, transfer_id, subject, amount, detail, created)
        SELECT t.shop_id, 'test', 'transfer-edited', t.id, 'test', t.amount, '', t.created
        FROM transfers t CROSS JOIN n WHERE t.id = ?`).run(transfer.id);
    } finally { auditDb.close(); }
    assert.deepEqual((await api('recent-changes', clerk.cookie)).body, changes);
    assert.deepEqual((await api('recent-changes', two)).body, []);
    await api('recent-changes', owner.cookie, { status: 403 });


    assert.deepEqual((await api('contacts', one)).body, []);
    const { body: contact } = await api('contacts', one, {
      data: { name: 'فروشنده', accountingCode: '370' }, status: 201,
    });
    await api('contacts/' + contact.id, two, mutate('PATCH', 404, { name: 'نام دیگر' }));
    await api('contacts/' + contact.id, two, mutate('DELETE'));
    await api('contacts', two, { data: { name: 'فروشنده', accountingCode: '370' }, status: 201 });

    const { body: message } = await api('chat/messages', one, {
      data: { clientId: '00000000-0000-4000-8000-000000000001', message: 'پیام خصوصی' }, status: 201,
    });
    assert.equal((await api('chat/unread', two)).body.unread, 0);
    assert.equal((await api('chat/unread', clerk.cookie)).body.unread, 1);
    assert.deepEqual((await api('chat?before=' + (message.id + 1), two)).body.messages, []);
    await api('chat/read', two, { data: { through: message.id }, status: 404 });

    // The presence heartbeat works outside chat, excludes other shops and
    // counts a person only once even with two active sessions.
    await api('chat', owner.cookie, { status: 403 });
    await api('chat/unread', foreign.cookie);
    await api('chat/unread', one);
    const duplicate = await login('clerkone');
    await api('chat/unread', duplicate.cookie);
    const visibleToOne = (await api('chat', one)).body.online;
    assert.deepEqual(visibleToOne.map(person => person.name).sort(), ['adminone', 'حسابدار یک'].sort());
    assert.equal(visibleToOne.filter(person => person.id === clerk.body.id).length, 1);
    assert.deepEqual((await api('chat', two)).body.online.map(person => person.name).sort(), ['admintwo', 'حسابدار دو'].sort());
    await api('logout', duplicate.cookie, { data: {} });
    assert.ok((await api('chat', one)).body.online.some(person => person.id === clerk.body.id));
    const presenceDb = new DatabaseSync(dbPath);
    try {
      const token = createHash('sha256').update(clerk.cookie.split('=')[1]).digest('hex');
      presenceDb.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?').run(Date.now() - 21000, token);
    } finally { presenceDb.close(); }
    assert.deepEqual((await api('chat', one)).body.online.map(person => person.name), ['adminone']);
    await api('chat/unread', clerk.cookie);
    assert.ok((await api('chat', one)).body.online.some(person => person.id === clerk.body.id));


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

    const [, shopOne, shopTwo] = (await api('shops', owner.cookie)).body;
    const adminCollection = 'shops/' + shopOne.id + '/admin';
    const adminPath = adminCollection + '/' + shopOne.admin_id;
    const adminEdit = { username: 'adminone', name: 'نام ویرایش‌شده' };
    await api(adminPath, one, mutate('PATCH', 403, adminEdit));
    await api(adminPath, foreign.cookie, mutate('DELETE', 403));
    await api(adminCollection, one, { data: { ...adminEdit, password }, status: 403 });
    await api(adminCollection, owner.cookie, { data: { ...adminEdit, password }, status: 409 });
    await api(adminCollection + '/' + clerk.body.id, owner.cookie, mutate('DELETE'));
    await api('shops/' + shopTwo.id + '/admin/' + shopOne.admin_id, owner.cookie, mutate('DELETE'));
    await api(adminPath, owner.cookie, mutate('PATCH', 409, { ...adminEdit, username: 'admintwo' }));
    await api(adminPath, owner.cookie, mutate('PATCH', 400, { ...adminEdit, password: 'short' }));
    await api(adminPath, owner.cookie, mutate('PATCH', 200, adminEdit));
    assert.equal((await api('me', one)).body.name, adminEdit.name);
    await api(adminPath, owner.cookie, mutate('PATCH', 200, { ...adminEdit, username: 'newadminone' }));
    await api('me', one, { status: 401 });
    await api('login', null, { data: { username: 'adminone', password }, status: 401 });
    const renamed = await login('newadminone');
    const newPassword = 'new-admin-password-123';
    await api(adminPath, owner.cookie, mutate('PATCH', 200, {
      ...adminEdit, username: 'newadminone', password: newPassword,
    }));
    await api('me', renamed.cookie, { status: 401 });
    await api('login', null, { data: { username: 'newadminone', password }, status: 401 });
    const changedCredentials = await api('login', null, { data: { username: 'newadminone', password: newPassword } });
    assert.equal(changedCredentials.body.id, shopOne.admin_id);
    const secondSession = await api('login', null, { data: { username: 'newadminone', password: newPassword } });
    await api(adminPath, owner.cookie, mutate('DELETE', 200));
    await api(adminPath, owner.cookie, mutate('DELETE'));
    await api('me', changedCredentials.cookie, { status: 401 });
    await api('me', secondSession.cookie, { status: 401 });
    await api('login', null, { data: { username: 'newadminone', password: newPassword }, status: 401 });
    assert.equal((await api('shops', owner.cookie)).body.find(item => item.id === shopOne.id).admin_id, null);
    assert.equal((await api('me', two)).body.id, shopTwo.admin_id);
    assert.equal((await api('transfers', clerk.cookie)).body.find(item => item.id === transfer.id).receipts[0].id, receipt.id);
    assert.equal((await api('chat', clerk.cookie)).body.messages[0].id, message.id);
    const replacement = { username: 'replacement', name: 'ادمین جایگزین', password, role: 'superadmin' };
    const { body: assigned } = await api(adminCollection, owner.cookie, { data: replacement, status: 201 });
    await api(adminPath, owner.cookie, mutate('PATCH', 404, adminEdit));
    await api(adminPath, owner.cookie, mutate('DELETE'));
    const replacementLogin = await login(replacement.username);
    assert.equal(replacementLogin.body.id, assigned.id);
    assert.equal(replacementLogin.body.shop_name, shopOne.name);
    assert.equal(replacementLogin.body.role, 'admin');
    assert.equal((await api('transfers', replacementLogin.cookie)).body.length, 2);

    const accountants = 'shops/' + shopOne.id + '/accountants';
    const clerkPath = accountants + '/' + clerk.body.id;
    const clerkUpdate = { name: 'حسابدار ویرایش‌شده', username: 'newclerkone', password: newPassword };
    assert.deepEqual((await api(accountants, owner.cookie)).body, [
      { id: clerk.body.id, name: 'حسابدار یک', username: 'clerkone' },
    ]);
    await api(accountants, replacementLogin.cookie, { status: 403 });
    await api('shops/999999/accountants', owner.cookie, { status: 404 });
    await api(accountants + '/' + assigned.id, owner.cookie, mutate('DELETE'));
    await api(accountants + '/' + foreign.body.id, owner.cookie, mutate('PATCH', 404, clerkUpdate));
    await api(clerkPath, foreign.cookie, mutate('DELETE', 403));
    await api(clerkPath, owner.cookie, mutate('PATCH', 200, clerkUpdate));
    await api('me', clerk.cookie, { status: 401 });
    const newClerk = await api('login', null, { data: { username: clerkUpdate.username, password: newPassword } });
    assert.equal(newClerk.body.role, 'accountant');
    assert.equal(newClerk.body.name, clerkUpdate.name);
    await api(clerkPath, owner.cookie, mutate('DELETE', 200));
    await api('me', newClerk.cookie, { status: 401 });
    await api('login', null, { data: { username: clerkUpdate.username, password: newPassword }, status: 401 });
    assert.deepEqual((await api(accountants, owner.cookie)).body, []);
    assert.deepEqual((await api('shops/' + shopTwo.id + '/accountants', owner.cookie)).body.map(item => item.id), [foreign.body.id]);
    assert.equal((await api('me', foreign.cookie)).body.id, foreign.body.id);
    assert.equal((await api('transfers', replacementLogin.cookie)).body.find(item => item.id === transfer.id).receipts[0].id, receipt.id);

    await stop();
    base = await start();
    assert.equal((await api('shops', owner.cookie)).body.length, 3);
    assert.equal((await api('transfers', legacy.cookie)).body[0].id, 42);
    assert.equal((await api('transfers', two)).body.length, 1);
    assert.equal((await api('transfers', replacementLogin.cookie)).body.length, 2);
    await api('me', changedCredentials.cookie, { status: 401 });
  } finally {
    await stop();
    await rm(folder, { recursive: true, force: true });
  }
});
