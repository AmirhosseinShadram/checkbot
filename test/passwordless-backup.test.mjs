import { mkdtemp, rm, readFile, stat, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackupKey, encodeFullBackup, decodeFullBackup } from '../full-backup.mjs';

test('backup encryption uses a persistent private key, never creates a replacement during restore', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'checkbot-key-'));
  try {
    const db = join(dir, 'test.sqlite');
    const path = db + '.backup-key';
    assert.throws(() => loadBackupKey(db), { status: 400 });
    await assert.rejects(stat(path), { code: 'ENOENT' });
    const key = loadBackupKey(db, { create: true });
    assert.equal(key.length, 32);
    assert.deepEqual(loadBackupKey(db, { create: true }), key);
    assert.deepEqual(loadBackupKey(db), key);
    const snapshot = { version: 1, data: 'نمونه محرمانه' };
    const file = await encodeFullBackup(snapshot, key);
    assert.equal(file.subarray(0, 9).toString(), 'CHECKBOT2');
    assert.notDeepEqual(file, await encodeFullBackup(snapshot, key));
    assert.deepEqual(await decodeFullBackup(file, loadBackupKey(db)), snapshot);
    await assert.rejects(decodeFullBackup(file, randomBytes(32)), { status: 400 });
    file[file.length - 1] ^= 1;
    await assert.rejects(decodeFullBackup(file, key), { status: 400 });
    if (process.platform !== 'win32') {
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      await chmod(path, 0o644);
      assert.throws(() => loadBackupKey(db, { create: true }), { status: 503 });
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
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
