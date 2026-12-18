import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';

test('persistent sessions survive restarts, renew cookies, upgrade valid legacy sessions, and respect logout', { timeout: 15000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'checkbot-session-'));
  const path = join(folder, 'session.sqlite');
  let server;
  let base;
  const credentials = { username: 'admin', password: 'session-test-password-123' };
  const cookieAge = 400 * 24 * 60 * 60;
  const hash = token => createHash('sha256').update(token).digest('hex');
  const tokenHash = cookie => hash(cookie.split('=')[1]);
  function withDb(fn) {
    const db = new DatabaseSync(path);
    try { return fn(db); } finally { db.close(); }
  }
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  async function start() {
    server = spawn(process.execPath, ['server.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', CHECKBOT_DB: path,
        CHECKBOT_ADMIN_USER: credentials.username, CHECKBOT_ADMIN_PASSWORD: credentials.password,
        CHECKBOT_SECURE_COOKIE: '1' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const port = await Promise.race([
      once(server.stdout, 'data').then(([output]) => String(output).match(/127\.0\.0\.1:(\d+)/)?.[1]),
      once(server, 'exit').then(([code]) => { throw new Error('Server exited: ' + code); }),
    ]);
    assert.ok(port);
    base = 'http://127.0.0.1:' + port;
  }
  async function request(endpoint, { cookie, data, status = 200 } = {}) {
    const response = await fetch(base + '/api/' + endpoint, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: JSON.stringify(data),
    });
    assert.equal(response.status, status);
    const setCookie = response.headers.get('set-cookie');
    return { result: await response.json(), setCookie, cookie: setCookie?.split(';')[0] };
  }
  function checkCookie(response, cookie = response.cookie) {
    assert.equal(response.cookie, cookie);
    assert.match(response.setCookie, new RegExp('Max-Age=' + cookieAge + '(?:;|$)'));
    assert.match(response.setCookie, /HttpOnly; SameSite=Strict/);
    assert.match(response.setCookie, /; Secure$/);
  }
  try {
    await start();
    const first = await request('login', { data: credentials });
    checkCookie(first);
    const userId = first.result.id;
    assert.equal(withDb(db => db.prepare('SELECT expires FROM sessions WHERE token = ?').get(tokenHash(first.cookie)).expires), 0);
    // A second browser or mini-app can have its own session without removing the first.
    const second = await request('login', { data: credentials });
    checkCookie(second);
    assert.notEqual(first.cookie, second.cookie);
    await request('me', { cookie: first.cookie });
    await stop();

    const validOld = randomBytes(32).toString('hex');
    const expiredOld = randomBytes(32).toString('hex');
    withDb(db => {
      // Re-create the prior schema to verify upgrading an existing deployment.
      db.exec('ALTER TABLE sessions DROP COLUMN cookie_refreshed_at; ALTER TABLE sessions DROP COLUMN last_seen');
      const insert = db.prepare('INSERT INTO sessions VALUES (?, ?, ?)');
      insert.run(hash(validOld), userId, Date.now() + 60 * 60 * 1000);
      insert.run(hash(expiredOld), userId, Date.now() - 1);
    });
    await start();
    const resumed = await request('me', { cookie: first.cookie });
    checkCookie(resumed, first.cookie);
    assert.equal(resumed.result.id, userId);
    const upgraded = await request('me', { cookie: 'checkbot=' + validOld });
    checkCookie(upgraded, 'checkbot=' + validOld);
    assert.equal(withDb(db => db.prepare('SELECT expires FROM sessions WHERE token = ?').get(hash(validOld)).expires), 0);
    assert.equal((await request('me', { cookie: 'checkbot=' + expiredOld, status: 401 })).setCookie, null);

    // Activity renews the browser cookie periodically, even without reopening.
    withDb(db => db.prepare('UPDATE sessions SET cookie_refreshed_at = ? WHERE token = ?')
      .run(Date.now() - 48 * 60 * 60 * 1000, tokenHash(first.cookie)));
    checkCookie(await request('transfers', { cookie: first.cookie }), first.cookie);
    assert.equal((await request('transfers', { cookie: first.cookie })).setCookie, null);
    const logout = await request('logout', { cookie: first.cookie, data: {} });
    assert.match(logout.setCookie, /checkbot=;.*Max-Age=0/);
    assert.equal((await request('me', { cookie: first.cookie, status: 401 })).setCookie, null);
    await request('me', { cookie: second.cookie });
    await request('me', { cookie: 'checkbot=' + validOld });
    await request('login', { data: credentials });
    assert.equal(withDb(db => db.prepare('SELECT count(*) AS count FROM sessions WHERE token = ?').get(hash(expiredOld)).count), 0);
    await request('me', { cookie: second.cookie });
  } finally {
    await stop();
    await rm(folder, { recursive: true, force: true });
  }
});
