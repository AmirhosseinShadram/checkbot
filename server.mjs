import { createServer } from 'node:http';
import { randomBytes, scrypt, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { isIP } from 'node:net';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contactKey, normalizeDigits } from './public/contact-name.js';
import { dailyReceipts } from './public/daily-receipts.js';
import { configureBackup, ensureRegistrationCheckpoints, restoreBackup, validateBackup } from './backup-store.mjs';
import { decodeFullBackup, encodeFullBackup, fullBackupFileLimit, readFullBackup, replaceWithFullBackup } from './full-backup.mjs';
import { migrateShops } from './shop-schema.mjs';
import { configureTrash, markTrash, listTrash, restoreTrash } from './trash-store.mjs';

const database = process.env.CHECKBOT_DB || 'data/checkbot.sqlite';
mkdirSync(dirname(database), { recursive: true });
const db = new DatabaseSync(database);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin', 'accountant')), deleted_at TEXT
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL,
    cookie_refreshed_at INTEGER NOT NULL DEFAULT 0,
    last_seen INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS transfers (
    id INTEGER PRIMARY KEY, amount TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL,
    baabroo INTEGER NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), created TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '', deleted_at TEXT,
    heart_closed INTEGER NOT NULL DEFAULT 0 CHECK(heart_closed IN (0, 1)),
    system_registered INTEGER NOT NULL DEFAULT 0 CHECK(system_registered IN (0, 1))
  );
  CREATE TABLE IF NOT EXISTS receipts (
    id INTEGER PRIMARY KEY, transfer_id INTEGER NOT NULL REFERENCES transfers(id), amount TEXT NOT NULL,
    note TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), created TEXT NOT NULL,
    deleted_at TEXT, tracking_code TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS receipts_by_transfer ON receipts(transfer_id);
  CREATE TABLE IF NOT EXISTS message_reactions (
    user_id INTEGER NOT NULL REFERENCES users(id),
    target TEXT NOT NULL CHECK(target IN ('transfer', 'receipt')),
    message_id INTEGER NOT NULL,
    emoji TEXT NOT NULL CHECK(emoji IN ('fire', 'heart')),
    PRIMARY KEY (user_id, target, message_id, emoji)
  );
  CREATE TABLE IF NOT EXISTS contacts (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL, deleted_at TEXT
  );
  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    client_id TEXT NOT NULL,
    message TEXT NOT NULL,
    created TEXT NOT NULL,
    UNIQUE(user_id, client_id)
  );
  CREATE TABLE IF NOT EXISTS chat_reads (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    last_read_id INTEGER NOT NULL REFERENCES chat_messages(id)
  );
`);
const get = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
try {
  if (!all('PRAGMA table_info(users)').some(column => column.name === 'deleted_at')) {
    db.exec('ALTER TABLE users ADD COLUMN deleted_at TEXT');
  }
  if (!all('PRAGMA table_info(sessions)').some(column => column.name === 'cookie_refreshed_at')) {
    db.exec('ALTER TABLE sessions ADD COLUMN cookie_refreshed_at INTEGER NOT NULL DEFAULT 0');
  }
  if (!all('PRAGMA table_info(sessions)').some(column => column.name === 'last_seen')) {
    db.exec('ALTER TABLE sessions ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0');
  }
  db.exec('CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions(user_id)');
  const transferColumns = all('PRAGMA table_info(transfers)').map(column => column.name);
  if (!transferColumns.includes('description')) {
    db.exec("ALTER TABLE transfers ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  }
  if (!transferColumns.includes('deleted_at')) {
    db.exec('ALTER TABLE transfers ADD COLUMN deleted_at TEXT');
  }
  if (!transferColumns.includes('heart_closed')) {
    db.exec(`
      ALTER TABLE transfers ADD COLUMN heart_closed INTEGER NOT NULL DEFAULT 0 CHECK(heart_closed IN (0, 1));
      UPDATE transfers SET heart_closed = 1 WHERE id IN (
        SELECT message_id FROM message_reactions WHERE target = 'transfer' AND emoji = 'heart'
      );
    `);
  }
  if (!transferColumns.includes('system_registered')) {
    db.exec('ALTER TABLE transfers ADD COLUMN system_registered INTEGER NOT NULL DEFAULT 0 CHECK(system_registered IN (0, 1))');
  }
  const receiptColumns = all('PRAGMA table_info(receipts)').map(column => column.name);
  if (!receiptColumns.includes('deleted_at')) {
    db.exec('ALTER TABLE receipts ADD COLUMN deleted_at TEXT');
  }
  if (!receiptColumns.includes('tracking_code')) {
    db.exec("ALTER TABLE receipts ADD COLUMN tracking_code TEXT NOT NULL DEFAULT ''");
  }
  migrateShops(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS recent_changes (
      id INTEGER PRIMARY KEY,
      shop_id INTEGER NOT NULL REFERENCES shops(id),
      actor TEXT NOT NULL, action TEXT NOT NULL, transfer_id INTEGER NOT NULL,
      subject TEXT NOT NULL, amount TEXT, detail TEXT NOT NULL, created TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS daily_checklist (
      shop_id INTEGER NOT NULL REFERENCES shops(id),
      day TEXT NOT NULL,
      recipient_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, completed_by TEXT,
      PRIMARY KEY (shop_id, day, recipient_key)
    );
    CREATE INDEX IF NOT EXISTS active_receipts_by_shop_date
      ON receipts(shop_id, created) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS active_transfers_by_shop_date
      ON transfers(shop_id, created) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS recent_changes_by_shop ON recent_changes(shop_id, id DESC);
    CREATE INDEX IF NOT EXISTS recent_changes_alerts_by_shop ON recent_changes(shop_id, id DESC)
      WHERE action IN ('transfer-deleted', 'receipt-deleted', 'receipts-deleted', 'overpayment', 'fire-shortage');
  `);

  // Existing ticks keep their state; the actor was not recorded before this release.
  if (!all('PRAGMA table_info(daily_checklist)').some(column => column.name === 'completed_by')) {
    db.exec('ALTER TABLE daily_checklist ADD COLUMN completed_by TEXT');
  }

  if (!receiptColumns.includes('system_registered')) {
    db.exec(`
      ALTER TABLE receipts ADD COLUMN system_registered INTEGER NOT NULL DEFAULT 0 CHECK(system_registered IN (0, 1));
      UPDATE receipts SET system_registered = 1
      WHERE deleted_at IS NULL AND EXISTS (
        SELECT 1 FROM transfers t WHERE t.id = receipts.transfer_id AND t.shop_id = receipts.shop_id AND t.system_registered = 1
      );
    `);
  }
  if (!receiptColumns.includes('registration_checkpoint')) {
    db.exec('ALTER TABLE receipts ADD COLUMN registration_checkpoint INTEGER NOT NULL DEFAULT 0 CHECK(registration_checkpoint IN (0, 1))');
    ensureRegistrationCheckpoints(db);
  }
  configureBackup(db);
  configureTrash(db);
  const createFollowups = `
    CREATE TABLE IF NOT EXISTS transfer_followups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transfer_id INTEGER NOT NULL UNIQUE REFERENCES transfers(id),
      note TEXT NOT NULL CHECK(length(note) <= 500),
      result TEXT CHECK(result IS NULL OR length(trim(result)) BETWEEN 1 AND 500),
      pending INTEGER NOT NULL DEFAULT 1 CHECK(pending IN (0, 1)),
      added_at TEXT
    );
  `;
  db.exec(createFollowups);
  const followupColumns = all('PRAGMA table_info(transfer_followups)').map(column => column.name);
  if (!followupColumns.includes('pending')) {
    db.exec(`
      ALTER TABLE transfer_followups ADD COLUMN pending INTEGER NOT NULL DEFAULT 1
        CHECK(pending IN (0, 1));
      UPDATE transfer_followups SET pending = 0 WHERE result IS NOT NULL;
    `);
  }
  if (!followupColumns.includes('added_at')) {
    db.exec('ALTER TABLE transfer_followups ADD COLUMN added_at TEXT');
  }
  // Older databases required a written result before a follow-up could be completed.
  // Keep the text and completion status independent, preserving existing records and IDs.
  if (get("SELECT sql FROM sqlite_master WHERE name = 'transfer_followups'").sql.includes('pending = 1 OR result IS NOT NULL')) {
    const sequence = get("SELECT seq FROM sqlite_sequence WHERE name = 'transfer_followups'")?.seq;
    db.exec('ALTER TABLE transfer_followups RENAME TO transfer_followups_old');
    db.exec(createFollowups);
    db.exec(`
      INSERT INTO transfer_followups (id, transfer_id, note, result, pending, added_at)
      SELECT id, transfer_id, note, result, pending, added_at FROM transfer_followups_old;
      DROP TABLE transfer_followups_old;
    `);
    if (sequence !== undefined) {
      run("DELETE FROM sqlite_sequence WHERE name = 'transfer_followups'");
      run("INSERT INTO sqlite_sequence (name, seq) VALUES ('transfer_followups', ?)", sequence);
    }
  }
  if (!all('PRAGMA table_info(contacts)').some(column => column.name === 'accounting_code')) {
    db.exec("ALTER TABLE contacts ADD COLUMN accounting_code TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS active_accounting_code_per_shop
    ON contacts(shop_id, accounting_code) WHERE deleted_at IS NULL AND accounting_code <> '';
  `);
  // Skip the old contact backfill when opening this database with earlier releases.
  if (get('PRAGMA user_version').user_version < 1) db.exec('PRAGMA user_version = 1');
  if (get('PRAGMA foreign_key_check')) throw new Error('Database migration failed foreign key checks');
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}
db.exec('PRAGMA foreign_keys = ON');
const hash = value => createHash('sha256').update(value).digest('hex');
const digestAsync = promisify(scrypt);
const gzipAsync = promisify(gzip);
const trustedPublicOrigin = process.env.CHECKBOT_PUBLIC_ORIGIN ? new URL(process.env.CHECKBOT_PUBLIC_ORIGIN).origin : null;
const now = () => new Date().toISOString();
// Browsers limit persistent cookies even when the server session has no deadline.
const cookieLifetime = 400 * 24 * 60 * 60;
const cookieRefreshInterval = 24 * 60 * 60 * 1000;
const persistentSession = 0;
const secure = process.env.CHECKBOT_SECURE_COOKIE === '1' ? '; Secure' : '';
function sessionCookie(response, token, lifetime = cookieLifetime) {
  response.setHeader('Set-Cookie', `checkbot=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${lifetime}${secure}`);
}
const development = process.argv.includes('--dev');
const revision = development ? randomBytes(12).toString('hex') : '';
const workspacePages = new Set(['/shops', '/users', '/contacts', '/settings', '/settings/appearance', '/settings/system-backup', '/settings/app-order', '/reports', '/list', '/section-5', '/section-5/day', '/chat', '/changes', '/backup', '/follow-ups', '/trash']);
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/chat.js', ['chat.js', 'text/javascript']],
  ['/solar-calendar.js', ['solar-calendar.js', 'text/javascript']],
  ['/backup.js', ['backup.js', 'text/javascript']],
  ['/theme.js', ['theme.js', 'text/javascript']],
  ['/contact-name.js', ['contact-name.js', 'text/javascript']],
  ['/transfer-validation.js', ['transfer-validation.js', 'text/javascript']],
  ['/daily-receipts.js', ['daily-receipts.js', 'text/javascript']],
  ['/smart-keyboard.js', ['smart-keyboard.js', 'text/javascript']],
  ['/section-guide.js', ['section-guide.js', 'text/javascript']],
  ['/startup-splash.js', ['startup-splash.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/service-worker.js', ['service-worker.js', 'text/javascript']],
  ['/icons/checkbot-180.png', ['icons/checkbot-180.png', 'image/png']],
  ['/icons/checkbot-192.png', ['icons/checkbot-192.png', 'image/png']],
  ['/icons/checkbot-512.png', ['icons/checkbot-512.png', 'image/png']],
  ['/icons/pishgam-sepid.webp', ['icons/pishgam-sepid.webp', 'image/webp']],
  ['/icons/checkbot-slogan.webp', ['icons/checkbot-slogan.webp', 'image/webp']],
  ['/startup/750x1334.png', ['startup/750x1334.png', 'image/png']],
  ['/startup/828x1792.png', ['startup/828x1792.png', 'image/png']],
  ['/startup/1125x2436.png', ['startup/1125x2436.png', 'image/png']],
  ['/startup/1080x2340.png', ['startup/1080x2340.png', 'image/png']],
  ['/startup/1170x2532.png', ['startup/1170x2532.png', 'image/png']],
  ['/startup/1179x2556.png', ['startup/1179x2556.png', 'image/png']],
  ['/startup/1206x2622.png', ['startup/1206x2622.png', 'image/png']],
  ['/startup/1242x2688.png', ['startup/1242x2688.png', 'image/png']],
  ['/startup/1284x2778.png', ['startup/1284x2778.png', 'image/png']],
  ['/startup/1290x2796.png', ['startup/1290x2796.png', 'image/png']],
  ['/startup/1320x2868.png', ['startup/1320x2868.png', 'image/png']],
  ['/startup/1260x2736.png', ['startup/1260x2736.png', 'image/png']],
  ['/fonts/Shabnam.woff2', ['fonts/Shabnam.woff2', 'font/woff2']],
  ['/fonts/Shabnam-Bold.woff2', ['fonts/Shabnam-Bold.woff2', 'font/woff2']],
  ['/fonts/Shabnam-LICENSE.txt', ['fonts/Shabnam-LICENSE.txt', 'text/plain']],
].map(([url, [file, type]]) => [url, [readFileSync(new URL(`./public/${file}`, import.meta.url)), type]]));
if (development) {
  const [html, type] = assets.get('/');
  assets.set('/', [html.toString().replace('</head>', `<meta name="checkbot-revision" content="${revision}">\n</head>`), type]);
}
const assetTags = new Map([...assets].map(([path, [contents]]) => [path, '"' + hash(contents) + '"']));

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function field(value, label, max = 100) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    fail(400, `${label} را وارد کنید (حداکثر ${max} نویسه).`);
  }
  return value.trim();
}

function password(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128) {
    fail(400, 'رمز عبور باید ۱۲ تا ۱۲۸ نویسه داشته باشد.');
  }
  return value;
}

function digest(value, salt) {
  return scryptSync(value, salt, 64);
}

function accountUsername(value) {
  const username = field(value, 'نام کاربری', 40).toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    fail(400, 'نام کاربری باید ۳ تا ۴۰ حرف انگلیسی، عدد یا نشانهٔ . _ - داشته باشد.');
  }
  return username;
}

function encodePassword(value) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${digest(password(value), salt).toString('hex')}`;
}

function createUser(data, role, shop = null) {
  try {
    return run('INSERT INTO users(username, name, password, role, shop_id) VALUES (?, ?, ?, ?, ?)',
      accountUsername(data.username), field(data.name, 'نام نمایشی'), encodePassword(data.password), role, shop).lastInsertRowid;
  } catch (error) {
    if (error.errcode === 2067) fail(409, 'این نام کاربری یا نقش ادمین قبلاً ثبت شده است.');
    throw error;
  }
}

function editAccountant(shop, id, data) {
  try {
    const result = run(`
      UPDATE users SET username = ?, name = ? WHERE id = ? AND shop_id = ? AND role = 'accountant' AND deleted_at IS NULL
    `, accountUsername(data.username), field(data.name, 'نام نمایشی'), id, shop);
    if (!result.changes) fail(404, 'حسابدار پیدا نشد.');
    return { id };
  } catch (error) {
    if (error.errcode === 2067) fail(409, 'این نام کاربری قبلاً ثبت شده است.');
    throw error;
  }
}

function revokeShopUserSessions(shop, id, role, { password: newPassword } = {}) {
  const removing = newPassword === undefined;
  const value = removing ? now() : encodePassword(newPassword);
  return transaction(() => {
    const result = removing
      ? run('UPDATE users SET deleted_at = ? WHERE id = ? AND shop_id = ? AND role = ? AND deleted_at IS NULL', value, id, shop, role)
      : run('UPDATE users SET password = ? WHERE id = ? AND shop_id = ? AND role = ? AND deleted_at IS NULL', value, id, shop, role);
    if (!result.changes) fail(404, role === 'admin' ? 'ادمین مغازه پیدا نشد.' : 'حسابدار پیدا نشد.');
    run('DELETE FROM sessions WHERE user_id = ?', id);
    return { id };
  });
}

function editShopUser(shop, id, role, data) {
  const username = accountUsername(data.username);
  const name = field(data.name, 'نام نمایشی');
  const nextPassword = data.password === undefined ? null : encodePassword(data.password);
  try {
    return transaction(() => {
      const current = get(`
        SELECT username FROM users WHERE id = ? AND shop_id = ? AND role = ? AND deleted_at IS NULL
      `, id, shop, role);
      if (!current) fail(404, role === 'admin' ? 'ادمین مغازه پیدا نشد.' : 'حسابدار پیدا نشد.');
      run('UPDATE users SET username = ?, name = ?, password = COALESCE(?, password) WHERE id = ?',
        username, name, nextPassword, id);
      if (nextPassword !== null || username !== current.username) run('DELETE FROM sessions WHERE user_id = ?', id);
      return { id };
    });
  } catch (error) {
    if (error.errcode === 2067) fail(409, 'این نام کاربری قبلاً ثبت شده است.');
    throw error;
  }
}

function amount(value) {
  const normalized = normalizeDigits(field(value, 'مبلغ', 40)).replace('٫', '.');
  if (!/^\d{1,18}(?:\.\d{1,9})?$/.test(normalized)) {
    fail(400, 'مبلغ را با رقم و حداکثر یک نقطه وارد کنید؛ مثلاً ۱۲۵.۵۰۰');
  }
  const [whole, fraction = ''] = normalized.split('.');
  const scaledAmount = BigInt(whole + fraction.padEnd(9, '0'));
  if (scaledAmount <= 0n) fail(400, 'مبلغ باید بیشتر از صفر باشد.');
  return String(scaledAmount);
}

function trackingCode(value) {
  return typeof value === 'string' && !value.trim() ? '' : field(value, 'توضیحات فیش', 100);
}

async function readBody(request, limit) {
  if (Number(request.headers['content-length']) > limit) fail(413, 'درخواست بیش از حد بزرگ است.');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) fail(413, 'درخواست بیش از حد بزرگ است.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function body(request, limit = 8192) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    fail(415, 'نوع درخواست پشتیبانی نمی‌شود.');
  }
  const bytes = await readBody(request, limit);
  let data;
  try { data = JSON.parse(bytes.toString('utf8')); } catch { fail(400, 'درخواست نامعتبر است.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'درخواست نامعتبر است.');
  return data;
}

const temporaryBackups = new Map();
const backupFileLimit = 30 * 1024 * 1024;
const backupStorageLimit = 64 * 1024 * 1024;
const backupLinkLifetime = 2 * 60 * 1000;
let backupStorageUsed = 0;
let backupUploads = 0;
let fullBackupBusy = false;
const legacyImportShops = new Set();

function discardExpiredBackups(now = Date.now()) {
  for (const [token, backup] of temporaryBackups) {
    if (backup.expires > now) continue;
    backupStorageUsed -= backup.file.length;
    temporaryBackups.delete(token);
  }
}
setInterval(discardExpiredBackups, backupLinkLifetime).unref();

function storeBackupDownload(file, filename, session) {
  const now = Date.now();
  discardExpiredBackups(now);
  if (temporaryBackups.size >= 128 || backupStorageUsed + file.length > backupStorageLimit) {
    fail(503, 'چند بک‌آپ در حال آماده‌شدن است. دوباره تلاش کنید.');
  }
  const token = randomBytes(24).toString('hex');
  temporaryBackups.set(token, { file, filename, session, expires: now + backupLinkLifetime });
  backupStorageUsed += file.length;
  return { path: '/downloads/backup/' + token };
}

async function prepareBackupDownload(request, session) {
  const filename = request.headers['x-backup-filename'];
  if (request.headers['content-type']?.split(';')[0] !== 'text/html') {
    fail(415, 'نوع فایل بک‌آپ پشتیبانی نمی‌شود.');
  }
  if (!/^checkbot-(?:report-|backup-(?:today-)?)\d{4}-\d{2}-\d{2}\.html$/.test(filename)) {
    fail(400, 'نام فایل بک‌آپ نامعتبر است.');
  }
  if (Number(request.headers['content-length']) > backupFileLimit) fail(413, 'حجم فایل بک‌آپ از ۳۰ مگابایت بیشتر است.');
  if (backupUploads >= 2) fail(503, 'چند بک‌آپ در حال آماده‌شدن است. دوباره تلاش کنید.');
  backupUploads++;
  try {
    const file = await readBody(request, backupFileLimit);
    requireSession(session);
    if (!file.length) fail(400, 'فایل بک‌آپ خالی است.');
    return storeBackupDownload(file, filename, session);
  } finally {
    backupUploads--;
  }
}

function serveBackup(request, response, token) {
  discardExpiredBackups();
  const backup = temporaryBackups.get(token);
  if (!backup) fail(404, 'لینک دانلود بک‌آپ پیدا نشد یا منقضی شده است.');
  requireSession(backup.session);
  response.setHeader('Content-Type', 'application/octet-stream');
  response.setHeader('Content-Length', backup.file.length);
  response.setHeader('Content-Disposition', `attachment; filename="${backup.filename}"`);
  response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  response.setHeader('Access-Control-Allow-Origin', 'https://web.telegram.org');
  response.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.end(request.method === 'HEAD' ? undefined : backup.file);
}

transaction(() => {
  if (process.env.CHECKBOT_SUPERADMIN_PASSWORD && !get("SELECT id FROM users WHERE role = 'superadmin'")) {
    createUser({
      username: process.env.CHECKBOT_SUPERADMIN_USER || 'superadmin',
      name: 'سوپرادمین',
      password: process.env.CHECKBOT_SUPERADMIN_PASSWORD,
    }, 'superadmin');
  }
  if (process.env.CHECKBOT_ADMIN_PASSWORD && !get("SELECT id FROM users WHERE role = 'admin'")) {
    const shop = run("INSERT INTO shops(name) VALUES ('مغازهٔ اولیه')").lastInsertRowid;
    createUser({
      username: process.env.CHECKBOT_ADMIN_USER || 'admin',
      name: 'مدیر سامانه',
      password: process.env.CHECKBOT_ADMIN_PASSWORD,
    }, 'admin', shop);
  }
});

// Bounded per-account/IP and aggregate request budgets. Anonymous traffic
// cannot make an unbounded queue of expensive password verifications.
const loginAttempts = new Map();
const requestBudgets = new Map();
const budgetLimit = 20000;
let activeLoginChecks = 0;
let activeHttpRequests = 0;
function consumeBudget(map, key, limit, interval, response, cost = 1) {
  const time = Date.now();
  let bucket = map.get(key);
  if (!bucket || bucket.expires <= time) {
    if (map.size >= budgetLimit && !map.has(key)) {
      response.setHeader('Retry-After', '5');
      fail(429, 'تعداد درخواست‌ها زیاد است. کمی بعد دوباره تلاش کنید.');
    }
    bucket = { count: 0, expires: time + interval };
    map.set(key, bucket);
  }
  if (bucket.count + cost > limit) {
    response.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.expires - time) / 1000))));
    fail(429, 'تعداد درخواست‌ها زیاد است. کمی بعد دوباره تلاش کنید.');
  }
  bucket.count += cost;
}
setInterval(() => {
  const time = Date.now();
  for (const map of [loginAttempts, requestBudgets]) for (const [key, bucket] of map) {
    if (bucket.expires <= time) map.delete(key);
  }
}, 15000).unref();

function clientAddress(request) {
  const peer = request.socket.remoteAddress || 'unknown';
  // Never trust a client-supplied forwarding header. The optional loopback
  // proxy must overwrite X-Real-IP, not append an untrusted client value.
  if (process.env.CHECKBOT_TRUST_LOOPBACK_PROXY === '1' && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer)) {
    const forwarded = request.headers['x-real-ip'];
    if (typeof forwarded === 'string' && isIP(forwarded)) return forwarded;
  }
  return peer;
}

function checkMutationOrigin(request) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
  const site = request.headers['sec-fetch-site'];
  if (site === 'cross-site' || site === 'same-site') fail(403, 'مبدأ درخواست مجاز نیست.');
  const origin = request.headers.origin;
  if (!origin) return; // authenticated CLI clients and old same-origin browsers
  let parsed;
  try { parsed = new URL(origin); } catch { fail(403, 'مبدأ درخواست مجاز نیست.'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) fail(403, 'مبدأ درخواست مجاز نیست.');
  if (trustedPublicOrigin) {
    if (parsed.origin !== trustedPublicOrigin) fail(403, 'مبدأ درخواست مجاز نیست.');
  } else if (site !== 'same-origin' && parsed.host.toLowerCase() !== String(request.headers.host ?? '').toLowerCase()) {
    fail(403, 'مبدأ درخواست مجاز نیست.');
  }
}

async function login(data, ip, response) {
  const time = Date.now();
  const username = typeof data.username === 'string' ? data.username.trim().toLowerCase().slice(0, 40) : '';
  const validUsername = typeof data.username === 'string' && data.username.trim().length <= 40 && /^[a-z0-9._-]{3,40}$/.test(username);
  const account = validUsername ? username : ':invalid';
  const pair = 'pair:' + ip + ':' + account;
  // A noisy account should not block unrelated accounts behind the same NAT.
  consumeBudget(loginAttempts, pair, 10, 60000, response);
  consumeBudget(loginAttempts, 'ip:' + ip, 120, 60000, response);
  consumeBudget(loginAttempts, 'account:' + account, 60, 60000, response);
  if (activeLoginChecks >= 4) {
    response.setHeader('Retry-After', '2');
    fail(429, 'ورودهای هم‌زمان زیاد است. چند ثانیه بعد تلاش کنید.');
  }
  const user = validUsername ? get(`
    SELECT u.*, shops.name AS shop_name FROM users u LEFT JOIN shops ON shops.id = u.shop_id
    WHERE u.username = ? AND u.deleted_at IS NULL
  `, username) : null;
  const [salt, expected] = (user?.password || `missing:${'0'.repeat(128)}`).split(':');
  const value = typeof data.password === 'string' && data.password.length <= 128 ? data.password : '';
  let actual;
  activeLoginChecks++;
  try { actual = await digestAsync(value, salt, 64); }
  finally { activeLoginChecks--; }
  if (!timingSafeEqual(actual, Buffer.from(expected, 'hex')) || !user) fail(401, 'نام کاربری یا رمز عبور درست نیست.');
  loginAttempts.delete(pair);
  loginAttempts.delete('account:' + account);
  const token = randomBytes(32).toString('hex');
  // Do not revive expired legacy sessions or delete persistent ones.
  run('DELETE FROM sessions WHERE expires <> ? AND expires <= ?', persistentSession, time);
  const session = run(`
    INSERT INTO sessions(token, user_id, expires, cookie_refreshed_at)
    SELECT ?, id, ?, ? FROM users WHERE id = ? AND username = ? AND password = ? AND deleted_at IS NULL
  `, hash(token), persistentSession, time, user.id, username, user.password);
  if (!session.changes) fail(401, 'نام کاربری یا رمز عبور درست نیست.');
  sessionCookie(response, token);
  return { id: user.id, role: user.role, name: user.name, shop_name: user.shop_name };
}

function saveContact(shop, data, id) {
  const name = field(data.name, 'نام مخاطب');
  const key = contactKey(name);
  if (!key) fail(400, 'نام مخاطب را وارد کنید.');
  let code = null;
  if (data.accountingCode !== undefined) {
    if (typeof data.accountingCode !== 'string') fail(400, 'کد حسابداری را فقط با رقم وارد کنید.');
    code = normalizeDigits(data.accountingCode.trim());
    if (!/^\d{0,30}$/.test(code)) fail(400, 'کد حسابداری حداکثر ۳۰ رقم است.');
  }
  try {
    if (id === undefined) {
      return { id: run('INSERT INTO contacts(shop_id, name, name_key, accounting_code) VALUES (?, ?, ?, ?)',
        shop, name, key, code ?? '').lastInsertRowid };
    }
    const result = run(`
      UPDATE contacts SET name = ?, name_key = ?, accounting_code = COALESCE(?, accounting_code)
      WHERE id = ? AND shop_id = ? AND deleted_at IS NULL
    `, name, key, code, id, shop);
    if (!result.changes) fail(404, 'مخاطب پیدا نشد.');
    return { id };
  } catch (error) {
    if (error.errcode === 2067) {
      if (error.message.includes('contacts.accounting_code')) fail(409, 'این کد حسابداری قبلاً برای مخاطب دیگری ثبت شده است.');
      fail(409, 'مخاطبی با این نام وجود دارد.');
    }
    throw error;
  }
}

function transferFields(data, previous) {
  const value = data.amount === undefined && previous ? previous.amount : amount(data.amount);
  const sender = field(data.sender, 'طرف اول');
  const recipient = field(data.recipient, 'طرف دوم');
  const visibleText = /[^\s\p{Cf}]/u;
  if (!contactKey(sender) || !contactKey(recipient) || !visibleText.test(recipient)) fail(400, 'نام طرف حواله را وارد کنید.');
  const account = (data.description === undefined ? previous?.description : data.description) ?? '';
  const description = typeof account === 'string' && !visibleText.test(account)
    ? recipient
    : field(account, 'اسم حساب', 250);
  return [value, sender, description, recipient];
}

function transaction(write) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function unreadChat({ id, shop_id }) {
  return get(`
    SELECT COUNT(*) AS count FROM chat_messages
    WHERE shop_id = ? AND id > COALESCE((SELECT last_read_id FROM chat_reads WHERE user_id = ?), 0) AND user_id <> ?
  `, shop_id, id, id).count;
}

const presenceTimeout = 20 * 1000;
const presenceWriteInterval = 5 * 1000;

function touchPresence(session, user) {
  const time = Date.now();
  if (user.last_seen > time - presenceWriteInterval) return;
  // Reuse the chat polling requests; limit database writes per session.
  run('UPDATE sessions SET last_seen = ? WHERE token = ? AND last_seen <= ?',
    time, session, time - presenceWriteInterval);
}

function onlineShopUsers(shop) {
  const time = Date.now();
  return all(`
    SELECT u.id, u.name FROM users u
    WHERE u.shop_id = ? AND u.deleted_at IS NULL
      AND EXISTS (
        SELECT 1 FROM sessions s WHERE s.user_id = u.id
          AND s.last_seen > ? AND (s.expires = ? OR s.expires > ?)
      )
    ORDER BY u.name COLLATE NOCASE, u.id
  `, shop, time - presenceTimeout, persistentSession, time);
}

function chatMessages(requestUrl, user) {
  const query = new URL(requestUrl, 'http://localhost').searchParams;
  const before = query.get('before');
  const after = query.get('after');
  for (const cursor of [before, after]) {
    if (cursor !== null && !/^\d{1,15}$/.test(cursor)) fail(400, 'شناسهٔ پیام نامعتبر است.');
  }
  if (before !== null && after !== null) fail(400, 'شناسهٔ پیام نامعتبر است.');
  const conditions = after !== null ? 'AND m.id > ?' : (before !== null ? 'AND m.id < ?' : '');
  const args = after !== null || before !== null ? [Number(after ?? before)] : [];
  const messages = all(`
    SELECT m.id, m.user_id, m.message, m.created, u.name AS author
    FROM chat_messages m JOIN users u ON m.user_id = u.id
    WHERE m.shop_id = ? ${conditions} ORDER BY m.id ${after !== null ? 'ASC' : 'DESC'} LIMIT 51
  `, user.shop_id, ...args);
  const more = messages.length > 50;
  if (more) messages.pop();
  if (after === null) messages.reverse();
  return { messages, more, unread: unreadChat(user), online: onlineShopUsers(user.shop_id) };
}

function sendChatMessage({ id, shop_id }, data) {
  const message = field(data.message, 'متن پیام', 2000);
  if (typeof data.clientId !== 'string' || !/^[0-9a-f-]{36}$/i.test(data.clientId)) {
    fail(400, 'شناسهٔ ارسال پیام نامعتبر است.');
  }
  run(`
    INSERT INTO chat_messages(shop_id, user_id, client_id, message, created) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, client_id) DO NOTHING
  `, shop_id, id, data.clientId, message, now());
  return { id: get('SELECT id FROM chat_messages WHERE shop_id = ? AND user_id = ? AND client_id = ?', shop_id, id, data.clientId).id };
}

function markChatRead(user, through) {
  if (!Number.isSafeInteger(through) || through < 1) fail(400, 'شناسهٔ پیام نامعتبر است.');
  const result = run(`
    INSERT INTO chat_reads(user_id, last_read_id)
    SELECT ?, id FROM chat_messages WHERE id = ? AND shop_id = ?
    ON CONFLICT(user_id) DO UPDATE SET last_read_id = MAX(chat_reads.last_read_id, excluded.last_read_id)
  `, user.id, through, user.shop_id);
  if (!result.changes) fail(404, 'پیام پیدا نشد.');
  return { unread: unreadChat(user) };
}

function transferRows(user, onlyFollowed = false, transferId = null) {
  const specific = transferId === null ? "" : "AND t.id = ?";
  const params = transferId === null ? [user.shop_id] : [user.shop_id, transferId];
  const followed = onlyFollowed ? 'AND EXISTS (SELECT 1 FROM transfer_followups f WHERE f.transfer_id = t.id)' : '';
  const transfers = all(`
    SELECT t.*, COALESCE(t.imported_author, u.name) AS author, COALESCE(f.pending, 0) AS followup_pending
    FROM transfers t JOIN users u ON t.user_id = u.id
    LEFT JOIN transfer_followups f ON f.transfer_id = t.id
    WHERE t.shop_id = ? AND t.deleted_at IS NULL ${followed} ${specific} ORDER BY t.id DESC
  `, ...params);
  const byId = new Map(transfers.map(transfer => {
    delete transfer.deleted_by;
    delete transfer.deletion_id;
    transfer.receipts = [];
    transfer.canEdit = true;
    transfer.reactions = transfer.heart_closed ? ['fire'] : [];
    return [transfer.id, transfer];
  }));
  for (const receipt of all(`
    SELECT r.*, COALESCE(r.imported_author, u.name) AS author FROM receipts r JOIN users u ON r.user_id = u.id
    JOIN transfers t ON r.transfer_id = t.id
    WHERE r.shop_id = ? AND t.shop_id = r.shop_id AND r.deleted_at IS NULL AND t.deleted_at IS NULL ${followed} ${specific} ORDER BY r.id
  `, ...params)) {
    delete receipt.deleted_by;
    delete receipt.deletion_id;
    receipt.canEdit = true;
    byId.get(receipt.transfer_id)?.receipts.push(receipt);
  }
  return transfers;
}

// All ledger readers in the same shop get the same snapshot. Cache only
// bounded, short-lived serialized data, never cookies or user sessions.
const ledgerCache = new Map();
const ledgerCacheLimit = 24 * 1024 * 1024;
const ledgerCacheCount = 8;
let ledgerCacheBytes = 0;
let ledgerDataVersion = null;
function invalidateLedger(shop) {
  if (shop === undefined) { ledgerCache.clear(); ledgerCacheBytes = 0; return; }
  const cached = ledgerCache.get(shop);
  if (cached) { ledgerCacheBytes -= cached.json.length; ledgerCache.delete(shop); }
}
function ledgerSnapshot(user) {
  // A separate maintenance/test connection can write to SQLite too.
  const version = get('PRAGMA data_version').data_version;
  if (ledgerDataVersion !== version) { invalidateLedger(); ledgerDataVersion = version; }
  const shop = user.shop_id;
  const cached = ledgerCache.get(shop);
  if (cached && cached.until > Date.now()) return cached;
  invalidateLedger(shop);
  const json = Buffer.from(JSON.stringify(transferRows(user)));
  const snapshot = { json, until: Date.now() + 3000, compressed: null };
  if (json.length <= ledgerCacheLimit / 2) {
    while (ledgerCache.size && (ledgerCache.size >= ledgerCacheCount || ledgerCacheBytes + json.length > ledgerCacheLimit)) {
      invalidateLedger(ledgerCache.keys().next().value);
    }
    ledgerCache.set(shop, snapshot);
    ledgerCacheBytes += json.length;
  }
  return snapshot;
}
setInterval(() => {
  for (const [shop, cached] of ledgerCache) if (cached.until <= Date.now()) invalidateLedger(shop);
}, 5000).unref();

function acceptsGzip(request) {
  return String(request.headers['accept-encoding'] ?? '').split(',').some(entry => {
    const [encoding, ...parameters] = entry.trim().toLowerCase().split(';');
    return encoding.trim() === 'gzip' && !parameters.some(value => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(value));
  });
}
async function sendLedgerSnapshot(request, response, snapshot) {
  response.setHeader('Vary', 'Accept-Encoding');
  if (snapshot.json.length >= 2048 && snapshot.json.length <= ledgerCacheLimit && acceptsGzip(request)) {
    // All concurrent readers of one unchanged ledger share one compression.
    snapshot.compressed ??= gzipAsync(snapshot.json, { level: 4 }).catch(() => null);
    const compressed = await snapshot.compressed;
    const current = requireSession(request.liveSession); // access may be revoked during compression
    if (current.shop_id !== request.liveUser.shop_id) fail(403, 'دسترسی به مغازه تغییر کرده است.');
    if (compressed && !response.destroyed) {
      response.setHeader('Content-Encoding', 'gzip');
      response.end(compressed);
      return;
    }
  }
  if (!response.destroyed) response.end(snapshot.json);
}

const checklistDayFormat = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: 'Asia/Tehran' });
function checklistDay(value) {
  const today = checklistDayFormat.format(new Date());
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
      || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value
      || value > today) fail(400, 'تاریخ چک‌لیست نامعتبر است.');
  return value;
}

function checklistTransfers(shop, day) {
  // A broad UTC window includes all Tehran receipts for the selected day,
  // even historical daylight-saving offsets. dailyReceipts applies the exact day.
  const midnight = Date.parse(day);
  const lower = new Date(midnight - 86400000).toISOString();
  const upper = new Date(midnight + 86400000).toISOString();
  const transfers = new Map();
  for (const row of all(`
    SELECT t.id, t.sender, t.recipient, t.description, t.amount,
      r.id AS receipt_id, r.created AS receipt_created, r.amount AS receipt_amount
    FROM receipts r JOIN transfers t ON t.id = r.transfer_id AND t.shop_id = r.shop_id
    WHERE r.shop_id = ? AND r.deleted_at IS NULL AND t.deleted_at IS NULL AND r.created < ?
      AND r.transfer_id IN (SELECT transfer_id FROM receipts WHERE shop_id = ?
        AND deleted_at IS NULL AND created >= ? AND created < ?)
    ORDER BY t.id DESC, r.id`, shop, upper, shop, lower, upper)) {
    if (!transfers.has(row.id)) transfers.set(row.id, {
      id: row.id, sender: row.sender, recipient: row.recipient, description: row.description,
      amount: row.amount, receipts: [],
    });
    transfers.get(row.id).receipts.push({ id: row.receipt_id, created: row.receipt_created, amount: row.receipt_amount });
  }
  return [...transfers.values()];
}

function dailyChecklist(user, day, change = null) {
  const shop = user.shop_id;
  // Preserve the receipt-based totals and existing fingerprints, and add
  // recipients of transfers created on this Tehran day even without receipts.
  return transaction(() => {
    const groups = dailyReceipts(checklistTransfers(shop, day), [{ field: 'recipient', query: '', exact: false }], day);
    const entries = groups.filter(group => contactKey(normalizeDigits(group.names.recipient))).map(group => ({
      name: group.names.recipient,
      key: contactKey(normalizeDigits(group.names.recipient)),
      fingerprint: hash(JSON.stringify(group.rows.map(({ transfer, receipt, excess }) => [
        transfer.id, contactKey(transfer.sender), transfer.description, receipt.id, receipt.created,
        receipt.amount, String(excess),
      ]))),
      completed: false, completedBy: null,
    }));
    const byKey = new Map(entries.map(entry => [entry.key, entry]));
    const midnight = Date.parse(day);
    const lower = new Date(midnight - 86400000).toISOString();
    const upper = new Date(midnight + 86400000).toISOString();
    const emptyRecipients = new Map();
    for (const transfer of all(`
      SELECT id, sender, recipient, description, amount, created FROM transfers
      WHERE shop_id = ? AND deleted_at IS NULL AND created >= ? AND created < ?
      ORDER BY id DESC`, shop, lower, upper)) {
      if (checklistDayFormat.format(new Date(transfer.created)) !== day) continue;
      const key = contactKey(normalizeDigits(transfer.recipient));
      if (!key || byKey.has(key)) continue;
      if (!emptyRecipients.has(key)) emptyRecipients.set(key, { name: transfer.recipient, records: [] });
      emptyRecipients.get(key).records.push([transfer.id, contactKey(transfer.sender), transfer.description, transfer.amount, transfer.created]);
    }
    for (const [key, { name, records }] of emptyRecipients) {
      // A zero-receipt tick is invalidated as soon as the first receipt is
      // recorded. Receipt-backed ticks keep their existing fingerprint format.
      const entry = { name, key, fingerprint: hash(JSON.stringify(['no-receipts', records])), completed: false, completedBy: null };
      entries.push(entry);
      byKey.set(key, entry);
    }
    const saved = all('SELECT recipient_key, fingerprint, completed_by FROM daily_checklist WHERE shop_id = ? AND day = ?', shop, day);
    for (const row of saved) {
      const entry = byKey.get(row.recipient_key);
      if (entry?.fingerprint === row.fingerprint) {
        entry.completed = true;
        entry.completedBy = row.completed_by;
      }
      else run('DELETE FROM daily_checklist WHERE shop_id = ? AND day = ? AND recipient_key = ?', shop, day, row.recipient_key);
    }
    if (change) {
      const entry = byKey.get(change.key);
      if (!entry || entry.fingerprint !== change.fingerprint) fail(409, 'جمع این شخص تغییر کرده است؛ جمع جدید را بررسی کنید.');
      if (change.completed) {
        // A duplicate/stale click must not overwrite the actual first actor.
        if (!entry.completed) {
          run('INSERT INTO daily_checklist(shop_id, day, recipient_key, fingerprint, completed_by) VALUES (?, ?, ?, ?, ?)',
            shop, day, entry.key, entry.fingerprint, user.name);
          entry.completed = true;
          entry.completedBy = user.name;
        }
      } else {
        run('DELETE FROM daily_checklist WHERE shop_id = ? AND day = ? AND recipient_key = ?', shop, day, entry.key);
        entry.completed = false;
        entry.completedBy = null;
      }
    }
    return entries.sort((a, b) => Number(a.completed) - Number(b.completed) || a.name.localeCompare(b.name, 'fa-IR'));
  });
}

function followupRows(user) {
  return transaction(() => {
    const transfers = new Map(transferRows(user, true).map(transfer => [transfer.id, transfer]));
    return all(`
      SELECT f.* FROM transfer_followups f JOIN transfers t ON t.id = f.transfer_id
      WHERE t.shop_id = ? AND t.deleted_at IS NULL ORDER BY f.id
    `, user.shop_id).map(({ id, transfer_id, note, result, added_at }) => ({
      id, note, result, added_at, transfer: transfers.get(transfer_id),
    }));
  });
}

function followupNote(value) {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return '';
  return field(value, 'توضیح پیگیری', 500);
}

function mutateFollowup(shop, id, method, data) {
  return transaction(() => {
    if (method === 'POST') {
      if (!Number.isSafeInteger(data.transferId) || data.transferId < 1) fail(400, 'شناسهٔ حواله نامعتبر است.');
      const transfer = get('SELECT id FROM transfers WHERE id = ? AND shop_id = ? AND deleted_at IS NULL', data.transferId, shop);
      if (!transfer) fail(404, 'حواله پیدا نشد.');
      const note = followupNote(data.note);
      const existing = get('SELECT id FROM transfer_followups WHERE transfer_id = ?', transfer.id);
      if (existing) return { ...existing, existing: true };
      const { lastInsertRowid } = run('INSERT INTO transfer_followups (transfer_id, note, added_at) VALUES (?, ?, ?)',
        transfer.id, note, now());
      return { id: lastInsertRowid };
    }
    const entry = get(`
      SELECT f.* FROM transfer_followups f JOIN transfers t ON t.id = f.transfer_id
      WHERE f.id = ? AND t.shop_id = ? AND t.deleted_at IS NULL
    `, id, shop);
    if (!entry) fail(404, 'پیگیری پیدا نشد.');
    if (method === 'DELETE') {
      run('DELETE FROM transfer_followups WHERE id = ?', id);
    } else {
      const note = data.note === undefined ? entry.note : followupNote(data.note);
      if (data.reopen !== undefined && (data.reopen !== true || data.result !== undefined)) {
        fail(400, 'وضعیت پیگیری نامعتبر است.');
      }
      const completing = data.result !== undefined;
      const result = completing ? (followupNote(data.result) || null) : entry.result;
      const pending = data.reopen ? 1 : completing ? 0 : entry.pending;
      run('UPDATE transfer_followups SET note = ?, result = ?, pending = ? WHERE id = ?', note, result, pending, id);
    }
    return { id };
  });
}

// Audit rows are written inside the same transaction as the mutation.
function recordChange(user, action, transfer, amount = null, detail = '') {
  const subject = transfer.sender + ' به ' + transfer.recipient
    + (transfer.description ? ' (' + transfer.description + ')' : '');
  run(`INSERT INTO recent_changes (shop_id, actor, action, transfer_id, subject, amount, detail, created)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, user.shop_id, user.name, action, transfer.id, subject, amount, detail, now());
}

// Amounts are integer strings and can exceed SQLite's signed 64-bit SUM.
function receiptPaidTotal(shop, transferId) {
  return all('SELECT amount FROM receipts WHERE shop_id = ? AND transfer_id = ? AND deleted_at IS NULL', shop, transferId)
    .reduce((total, receipt) => total + BigInt(receipt.amount), 0n);
}

// Notify only when the excess is new or increases; store its exact total at
// the time of the mutation, even if later edits or deletions change the balance.
function recordOverpaymentIncrease(user, transfer, beforeDifference, afterDifference, detail) {
  if (afterDifference > 0n && afterDifference > beforeDifference) {
    recordChange(user, 'overpayment', transfer, String(afterDifference), detail);
  }
}

function saveReaction(user, { target, id, emoji, active }) {
  if (target !== 'transfer' || !Number.isSafeInteger(id) || id < 1
      || !['fire', 'heart'].includes(emoji) || typeof active !== 'boolean') {
    fail(400, 'واکنش نامعتبر است.');
  }
  return transaction(() => {
    const message = get('SELECT * FROM transfers WHERE id = ? AND shop_id = ? AND deleted_at IS NULL', id, user.shop_id);
    if (!message) fail(404, 'پیام پیدا نشد.');
    if (Boolean(message.heart_closed) !== active) {
      run('UPDATE transfers SET heart_closed = ? WHERE id = ? AND shop_id = ? AND deleted_at IS NULL', Number(active), id, user.shop_id);
      recordChange(user, active ? 'fire-on' : 'fire-off', message, message.amount);
      if (active) {
        const shortage = BigInt(message.amount) - receiptPaidTotal(user.shop_id, id);
        if (shortage > 0n) recordChange(user, 'fire-shortage', message, String(shortage));
      }
    }
    return { active };
  });
}

function requireSession(token) {
  const user = token && get(`
    SELECT u.id, u.name, u.role, u.shop_id, shops.name AS shop_name,
      s.expires AS session_expires, s.cookie_refreshed_at, s.last_seen
    FROM sessions s JOIN users u ON s.user_id = u.id LEFT JOIN shops ON shops.id = u.shop_id
    WHERE s.token = ? AND (s.expires = ? OR s.expires > ?) AND u.deleted_at IS NULL
  `, token, persistentSession, Date.now());
  if (!user) fail(401, 'ابتدا وارد حساب خود شوید.');
  return user;
}

// Only already-authenticated sessions are eligible for renewal. Old, still-valid
// sessions are upgraded when their client next uses the app, never after expiry.
function refreshSessionCookie(session, token, response, force = false) {
  const time = Date.now();
  const updated = run(`
    UPDATE sessions SET expires = ?, cookie_refreshed_at = ?
    WHERE token = ? AND (expires = ? OR expires > ?)
      AND (expires <> ? OR cookie_refreshed_at <= ? OR ?)
  `, persistentSession, time, session, persistentSession, time,
    persistentSession, time - cookieRefreshInterval, Number(force));
  if (updated.changes) sessionCookie(response, token);
}

function requireBackupAccess(session, full) {
  const user = requireSession(session);
  if (user.role !== (full ? 'superadmin' : 'admin')) {
    fail(403, full ? 'پشتیبان‌گیری کامل فقط در دسترس مدیر کل است.' : 'پشتیبان‌گیری مغازه فقط در دسترس ادمین همان مغازه است.');
  }
  return user;
}

function shopBackupSnapshot(user) {
  const rows = transferRows(user);
  if (!rows.length) fail(400, 'هنوز حواله‌ای برای بک‌آپ این مغازه ثبت نشده است.');
  const record = row => ({ id: row.id, key: row.backup_key, amount: row.amount, created: row.created, author: row.author });
  return {
    version: 1,
    scope: 'shop-ledger',
    shopId: user.shop_id,
    transfers: rows.map(transfer => ({
      ...record(transfer), sender: transfer.sender, recipient: transfer.recipient,
      description: transfer.description, baabroo: transfer.baabroo, heartClosed: transfer.heart_closed, systemRegistered: transfer.system_registered,
      receipts: transfer.receipts.map(receipt => ({
        ...record(receipt), note: receipt.note, trackingCode: receipt.tracking_code, systemRegistered: receipt.system_registered, registrationCheckpoint: receipt.registration_checkpoint,
      })),
    })),
  };
}

async function handleBackupFile(request, response, session, { full, restoring }) {
  requireBackupAccess(session, full);
  if (fullBackupBusy) fail(409, 'یک عملیات پشتیبان‌گیری در حال انجام است. دوباره تلاش کنید.');
  fullBackupBusy = true;
  try {
    if (!restoring) {
      const { password: secret } = await body(request);
      password(secret);
      const user = requireBackupAccess(session, full);
      const snapshot = transaction(() => full ? readFullBackup(db) : shopBackupSnapshot(user));
      const file = await encodeFullBackup(snapshot, secret);
      requireBackupAccess(session, full);
      const filename = `checkbot-${full ? 'full' : 'shop'}-${now().slice(0, 19).replaceAll(':', '-')}.checkbot`;
      response.statusCode = 201;
      return { ...storeBackupDownload(file, filename, session), filename };
    }

    const type = request.headers['content-type'];
    if (!type?.startsWith('multipart/form-data;')) fail(415, 'فایل پشتیبان را از فرم بازیابی انتخاب کنید.');
    const bytes = await readBody(request, fullBackupFileLimit + 65536);
    let upload;
    try { upload = await new Response(bytes, { headers: { 'Content-Type': type } }).formData(); }
    catch { fail(400, 'فایل پشتیبان خوانده نشد.'); }
    if (full && upload.get('confirm') !== 'yes') fail(400, 'جایگزینی اطلاعات فعلی را تأیید کنید.');
    const file = upload.get('backup');
    const secret = password(upload.get('password'));
    if (!(file instanceof File) || !file.size) fail(400, 'فایل پشتیبان را انتخاب کنید.');
    if (file.size > fullBackupFileLimit) fail(413, 'حجم فایل پشتیبان از ۳۰ مگابایت بیشتر است.');
    requireBackupAccess(session, full);
    const snapshot = await decodeFullBackup(Buffer.from(await file.arrayBuffer()), secret);
    const user = requireBackupAccess(session, full);
    if (!full) {
      if (snapshot?.scope !== 'shop-ledger' || snapshot.shopId !== user.shop_id) {
        fail(400, 'این فایل، بک‌آپ حواله‌های همین مغازه نیست.');
      }
      const records = validateBackup(snapshot);
      return transaction(() => restoreBackup(db, records, user));
    }
    transaction(() => replaceWithFullBackup(db, snapshot));
    temporaryBackups.clear();
    backupStorageUsed = 0;
    loginAttempts.clear();
    requestBudgets.clear();
    sessionCookie(response, '', 0);
    return {};
  } finally {
    fullBackupBusy = false;
  }
}

// One authenticated, bounded stream per client; events are emitted only after
// successful writes. A reconnect always requests a fresh view, not a replay.
const liveStreams = new Map();
const liveChecklistCache = new Map();
const liveStreamLimit = 2000;
let liveStreamCount = 0;

function invalidateLiveChecklist(shop) {
  if (shop === undefined) liveChecklistCache.clear();
  else for (const key of liveChecklistCache.keys()) if (key.startsWith(shop + ':')) liveChecklistCache.delete(key);
}

function cachedChecklist(user, day) {
  if (!liveStreams.get(user.shop_id)?.size) return dailyChecklist(user, day);
  const key = user.shop_id + ':' + day;
  const cached = liveChecklistCache.get(key);
  if (cached && cached.until > Date.now()) return cached.entries;
  const entries = dailyChecklist(user, day);
  if (liveChecklistCache.size >= 256) liveChecklistCache.delete(liveChecklistCache.keys().next().value);
  liveChecklistCache.set(key, { entries, until: Date.now() + 1000 });
  return entries;
}

function endLiveStream(client, revoked = false) {
  if (client.response.destroyed || client.response.writableEnded) return;
  if (revoked) client.response.write('event: revoked\ndata: {}\n\n');
  client.response.end();
}

function liveAuthorized(client) {
  try {
    const current = requireSession(client.session);
    if (current.shop_id === client.shop) return true;
  } catch (issue) { if (issue.status !== 401) console.error(issue); }
  endLiveStream(client, true);
  return false;
}

function writeLive(client, frame) {
  if (client.response.destroyed || client.response.writableEnded) return;
  if (client.response.writableLength + Buffer.byteLength(frame) > 1024 * 1024) {
    client.response.destroy(); // Slow consumers reconnect and refresh.
    return;
  }
  client.response.write(frame);
}

function openLiveStream(response, user, session) {
  if (user.shop_id === null) fail(403, 'دسترسی به مغازه لازم است.');
  const shop = user.shop_id;
  const clients = liveStreams.get(shop) || new Set();
  if (liveStreamCount >= liveStreamLimit || [...clients].filter(client => client.session === session).length >= 8) {
    fail(503, 'تعداد اتصال‌ها زیاد است. دوباره تلاش کنید.');
  }
  const client = { shop, session, response };
  liveStreams.set(shop, clients);
  clients.add(client);
  liveStreamCount++;
  response.on('close', () => {
    if (clients.delete(client)) liveStreamCount--;
    if (!clients.size && liveStreams.get(shop) === clients) liveStreams.delete(shop);
  });
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders();
  writeLive(client, 'retry: 5000\nevent: ready\ndata: {}\n\n');
}

function broadcastLive(shop, event) {
  const clients = liveStreams.get(shop);
  if (!clients?.size) return;
  const frame = 'data: ' + JSON.stringify(event) + '\n\n';
  for (const client of clients) if (liveAuthorized(client)) writeLive(client, frame);
}

setInterval(() => {
  for (const clients of liveStreams.values()) for (const client of clients) {
    if (liveAuthorized(client)) writeLive(client, ': ping\n\n');
  }
}, 25000).unref();

function publishLiveMutation(request, path, result) {
  if (!['POST', 'PATCH', 'DELETE'].includes(request.method) || !request.liveUser) return;
  const user = request.liveUser;
  const shop = user.shop_id;
  if (path === '/api/system-backup/restore') {
    invalidateLedger();
    invalidateLiveChecklist();
    for (const clients of liveStreams.values()) for (const client of clients) endLiveStream(client, true);
    return;
  }
  if (path === '/api/logout') {
    for (const client of liveStreams.get(shop) || []) if (client.session === request.liveSession) endLiveStream(client, true);
    return;
  }
  const managed = path.match(/^\/api\/shops\/(\d+)\/(?:admin|accountants)(?:\/\d+)?$/);
  if (managed) { invalidateLedger(Number(managed[1])); broadcastLive(Number(managed[1]), { kind: 'users' }); return; }
  if (shop === null) return;
  if (path === '/api/daily-checklist') {
    invalidateLiveChecklist(shop);
    const day = request.liveData?.day;
    const entry = result.find(item => item.key === request.liveData?.key);
    if (entry) broadcastLive(shop, { kind: 'checklist', day, entry });
    return;
  }
  if (/^\/api\/contacts(?:\/\d+)?$/.test(path)) {
    broadcastLive(shop, { kind: 'contacts' }); return;
  }
  if (/^\/api\/users(?:\/\d+(?:\/password)?)?$/.test(path)) {
    invalidateLedger(shop); broadcastLive(shop, { kind: 'users' }); return;
  }
  if (['/api/backup/import', '/api/shop-backup/restore'].includes(path)) {
    invalidateLedger(shop); invalidateLiveChecklist(shop); broadcastLive(shop, { kind: 'reset' }); return;
  }
  const transferPath = path.match(/^\/api\/transfers\/(\d+)(?:\/system-registration|\/receipts(?:\/delete)?)?$/);
  const receiptsPath = path.match(/^\/api\/receipts\/(\d+)$/);
  const followupPath = /^\/api\/follow-ups(?:\/\d+)?$/.test(path);
  const transferId = path === '/api/transfers' ? result?.id
    : transferPath ? Number(transferPath[1])
    : receiptsPath ? request.liveTransferId
    : path === '/api/trash/restore' ? result?.transferId
    : path === '/api/reactions' ? request.liveData?.id
    : followupPath ? (request.liveData?.transferId || request.liveTransferId) : null;
  if (!transferId) return;
  invalidateLedger(shop);
  invalidateLiveChecklist(shop);
  // Opt-in only: return the same committed snapshot that is sent to other clients.
  // Older clients keep the original response shape; a failed snapshot falls back to GET.
  const includeSnapshot = request.method === 'POST' && (path === '/api/transfers'
    || /^\/api\/transfers\/\d+\/receipts$/.test(path))
    && new URL(request.url, 'http://localhost').searchParams.get('snapshot') === '1';
  if (!includeSnapshot && !liveStreams.get(shop)?.size) return;
  const transfer = transferRows(user, false, transferId)[0] || null;
  if (includeSnapshot && transfer) result.transfer = transfer;
  broadcastLive(shop, { kind: 'transfer', id: transferId, transfer });
}

async function route(request, response, path) {
  const method = request.method;
  if (method === 'POST' && path === '/api/login') return login(await body(request), clientAddress(request), response);
  const token = request.headers.cookie?.match(/(?:^|;\s*)checkbot=([a-f0-9]{64})(?:;|$)/)?.[1];
  const session = token && hash(token);
  const user = requireSession(session);
  const write = !['GET', 'HEAD'].includes(method);
  if (path !== '/api/logout') {
    consumeBudget(requestBudgets, (write ? 'write:' : 'read:') + user.id, write ? 360 : 900, 60000, response);
  }
  request.liveUser = user;
  request.liveSession = session;
  const opening = method === 'GET' && path === '/api/me';
  const shouldRenew = opening || user.session_expires !== persistentSession
    || user.cookie_refreshed_at <= Date.now() - cookieRefreshInterval;
  if (shouldRenew && !(method === 'POST' && (path === '/api/logout' || path === '/api/system-backup/restore'))) {
    refreshSessionCookie(session, token, response, opening);
  }
  async function authorizedBody(limit) {
    const data = await body(request, limit);
    // Session access can be revoked while the request body is still arriving.
    requireSession(session);
    request.liveData = data;
    return data;
  }
  if (method === 'GET' && path === '/api/events') {
    openLiveStream(response, user, session);
    return;
  }
  if (method === 'GET' && path === '/api/me') {
    const { id, role, name, shop_name } = user;
    return { id, role, name, shop_name };
  }
  if (method === 'POST' && path === '/api/logout') {
    await authorizedBody();
    run('DELETE FROM sessions WHERE token = ?', session);
    sessionCookie(response, '', 0);
    return {};
  }
  const backupFileAction = path.match(/^\/api\/(system|shop)-backup\/(export|restore)$/);
  if (method === 'POST' && backupFileAction) {
    return handleBackupFile(request, response, session, {
      full: backupFileAction[1] === 'system',
      restoring: backupFileAction[2] === 'restore',
    });
  }
  if (path === '/api/shops') {
    if (user.role !== 'superadmin') fail(403, 'مدیریت مغازه‌ها فقط در دسترس سوپرادمین است.');
    if (method === 'GET') return all(`
      SELECT s.id, s.name, u.id AS admin_id, u.name AS admin_name, u.username AS admin_username
      FROM shops s LEFT JOIN users u ON u.shop_id = s.id AND u.role = 'admin' AND u.deleted_at IS NULL
      ORDER BY s.id
    `);
    if (method === 'POST') {
      const data = await authorizedBody();
      const id = transaction(() => {
        const shop = run('INSERT INTO shops(name) VALUES (?)', field(data.shopName, 'نام مغازه')).lastInsertRowid;
        createUser(data, 'admin', shop);
        return shop;
      });
      response.statusCode = 201;
      return { id };
    }
    fail(404, 'این مسیر پیدا نشد.');
  }
  const shopAccess = path.match(/^\/api\/shops\/(\d{1,15})\/(admin|accountants)(?:\/(\d{1,15}))?$/);
  if (shopAccess) {
    if (user.role !== 'superadmin') fail(403, 'مدیریت دسترسی مغازه‌ها فقط در دسترس سوپرادمین است.');
    const [, shopId, collection, accountId] = shopAccess;
    const shop = Number(shopId);
    const role = collection === 'admin' ? 'admin' : 'accountant';
    if (!accountId && role === 'admin' && method === 'POST') {
      const data = await authorizedBody();
      const id = transaction(() => {
        if (!get('SELECT id FROM shops WHERE id = ?', shop)) fail(404, 'مغازه پیدا نشد.');
        if (get("SELECT id FROM users WHERE shop_id = ? AND role = 'admin' AND deleted_at IS NULL", shop)) {
          fail(409, 'این مغازه از قبل ادمین فعال دارد.');
        }
        return createUser(data, 'admin', shop);
      });
      response.statusCode = 201;
      return { id };
    }
    if (!accountId && role === 'accountant' && method === 'GET') {
      if (!get('SELECT id FROM shops WHERE id = ?', shop)) fail(404, 'مغازه پیدا نشد.');
      return all(`
        SELECT id, name, username FROM users WHERE shop_id = ? AND role = 'accountant' AND deleted_at IS NULL ORDER BY id
      `, shop);
    }
    if (accountId && method === 'PATCH') return editShopUser(shop, Number(accountId), role, await authorizedBody());
    if (accountId && method === 'DELETE') {
      await authorizedBody();
      return revokeShopUserSessions(shop, Number(accountId), role);
    }
    fail(404, 'این مسیر پیدا نشد.');
  }
  if (user.shop_id === null) fail(403, 'دسترسی به دفتر مغازه فقط برای اعضای همان مغازه است.');
  const shop = user.shop_id;
  if (['PATCH', 'DELETE'].includes(method)) {
    const receipt = path.match(/^\/api\/receipts\/(\d+)$/);
    const followup = path.match(/^\/api\/follow-ups\/(\d+)$/);
    if (receipt) request.liveTransferId = get('SELECT transfer_id FROM receipts WHERE id = ? AND shop_id = ?', Number(receipt[1]), shop)?.transfer_id;
    if (followup) request.liveTransferId = get('SELECT f.transfer_id FROM transfer_followups f JOIN transfers t ON t.id = f.transfer_id WHERE f.id = ? AND t.shop_id = ?', Number(followup[1]), shop)?.transfer_id;
  }
  if (path === '/api/trash' || path === '/api/trash/restore') {
    if (user.role !== 'admin') fail(403, 'سطل زباله فقط در دسترس ادمین مغازه است.');
    if (path === '/api/trash' && method === 'GET') {
      const page = new URL(request.url, 'http://localhost').searchParams.get('page') ?? '0';
      if (!/^\d{1,5}$/.test(page)) fail(400, 'شماره صفحه نامعتبر است.');
      return listTrash(db, shop, Number(page));
    }
    if (path === '/api/trash/restore' && method === 'POST') {
      const data = await authorizedBody();
      const current = requireSession(session);
      if (current.role !== 'admin' || current.shop_id !== shop) fail(403, 'دسترسی به بازیابی مجاز نیست.');
      return transaction(() => {
        const { transfer, amount, kind } = restoreTrash(db, shop, data);
        recordChange(current, kind === 'transfer' ? 'transfer-restored' : 'receipt-restored', transfer, amount);
        if (kind === 'receipt') {
          const after = receiptPaidTotal(shop, transfer.id) - BigInt(transfer.amount);
          recordOverpaymentIncrease(current, transfer, after - BigInt(amount), after, 'پس از بازیابی فیش');
        }
        return { transferId: transfer.id };
      });
    }
    fail(404, 'این مسیر پیدا نشد.');
  }
  if (path === '/api/daily-checklist') {
    if (method === 'GET') return cachedChecklist(user, checklistDay(new URL(request.url, 'http://localhost').searchParams.get('day')));
    if (method === 'POST') {
      const data = await authorizedBody();
      if (!data || typeof data.key !== 'string' || !data.key || data.key.length > 250
          || typeof data.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(data.fingerprint)
          || typeof data.completed !== 'boolean') fail(400, 'وضعیت چک‌لیست نامعتبر است.');
      return dailyChecklist(user, checklistDay(data.day), data);
    }
  }
  if (method === 'GET' && path === '/api/recent-changes') {
    return all(`SELECT c.id, c.actor, c.action, c.transfer_id, c.subject, c.amount, c.detail, c.created,
      EXISTS(SELECT 1 FROM transfers t WHERE t.id = c.transfer_id AND t.shop_id = c.shop_id AND t.deleted_at IS NULL) AS available
      FROM recent_changes c WHERE c.shop_id = ?
        AND c.action IN ('transfer-deleted', 'receipt-deleted', 'receipts-deleted', 'overpayment', 'fire-shortage')
      ORDER BY c.id DESC LIMIT 100`, shop);
  }
  if (path === '/api/follow-ups') {
    if (method === 'GET') return followupRows(user);
    if (method === 'POST') return mutateFollowup(shop, null, method, await authorizedBody());
  }
  const followupPath = path.match(/^\/api\/follow-ups\/(\d{1,15})$/);
  if (followupPath && ['PATCH', 'DELETE'].includes(method)) {
    return mutateFollowup(shop, Number(followupPath[1]), method, await authorizedBody());
  }
  if (method === 'POST' && path === '/api/backup/download') {
    const download = await prepareBackupDownload(request, session);
    response.statusCode = 201;
    return download;
  }
  if (method === 'POST' && path === '/api/backup/import') {
    if (user.role !== 'admin') fail(403, 'وارد کردن بک‌آپ فقط در دسترس ادمین مغازه است.');
    if (legacyImportShops.has(shop) || legacyImportShops.size >= 2) {
      response.setHeader('Retry-After', '5');
      fail(503, 'بازیابی دیگری در حال انجام است؛ کمی بعد دوباره تلاش کنید.');
    }
    legacyImportShops.add(shop);
    try {
      const records = validateBackup(await authorizedBody(12 * 1024 * 1024));
      return transaction(() => restoreBackup(db, records, user));
    } finally { legacyImportShops.delete(shop); }
  }
  if (method === 'GET' && path === '/api/chat') {
    touchPresence(session, user);
    return chatMessages(request.url, user);
  }
  if (method === 'GET' && path === '/api/chat/unread') {
    touchPresence(session, user);
    return { unread: unreadChat(user) };
  }
  if (method === 'POST' && path === '/api/chat/messages') {
    const message = sendChatMessage(user, await authorizedBody());
    response.statusCode = 201;
    return message;
  }
  if (method === 'POST' && path === '/api/chat/read') return markChatRead(user, (await authorizedBody()).through);
  if (method === 'POST' && path === '/api/reactions') return saveReaction(user, await authorizedBody());
  if (path === '/api/contacts') {
    if (method === 'GET') {
      return all('SELECT id, name, accounting_code AS accountingCode FROM contacts WHERE shop_id = ? AND deleted_at IS NULL ORDER BY id', shop);
    }
    if (method === 'POST') {
      const contact = saveContact(shop, await authorizedBody());
      response.statusCode = 201;
      return contact;
    }
  }
  const contactPath = path.match(/^\/api\/contacts\/(\d{1,15})$/);
  if (contactPath && ['PATCH', 'DELETE'].includes(method)) {
    const id = Number(contactPath[1]);
    const data = await authorizedBody();
    if (method === 'PATCH') return saveContact(shop, data, id);
    const result = run('UPDATE contacts SET deleted_at = ? WHERE id = ? AND shop_id = ? AND deleted_at IS NULL', now(), id, shop);
    if (!result.changes) fail(404, 'مخاطب پیدا نشد.');
    return { id };
  }
  if (path === '/api/users') {
    if (user.role !== 'admin') fail(403, 'مدیریت کاربران فقط در دسترس ادمین است.');
    if (method === 'GET') return all('SELECT id, name, username, role FROM users WHERE shop_id = ? AND deleted_at IS NULL ORDER BY id', shop);
    if (method === 'POST') {
      createUser(await authorizedBody(), 'accountant', shop);
      response.statusCode = 201;
      return {};
    }
  }
  const userPath = path.match(/^\/api\/users\/(\d{1,15})(\/password)?$/);
  if (userPath) {
    if (user.role !== 'admin') fail(403, 'مدیریت کاربران فقط در دسترس ادمین است.');
    const id = Number(userPath[1]);
    if (userPath[2] && method === 'POST') {
      const data = await authorizedBody();
      return revokeShopUserSessions(shop, id, 'accountant', { password: password(data.password) });
    }
    if (!userPath[2] && method === 'PATCH') return editAccountant(shop, id, await authorizedBody());
    if (!userPath[2] && method === 'DELETE') {
      await authorizedBody();
      return revokeShopUserSessions(shop, id, 'accountant');
    }
  }
  if (path === '/api/transfers') {
    if (method === 'GET') { request.ledgerResponse = ledgerSnapshot(user); return null; }
    if (method === 'POST') {
      const data = await authorizedBody();
      const [value, sender, description, recipient] = transferFields(data);
      const id = transaction(() => {
        const { lastInsertRowid } = run(`
          INSERT INTO transfers(shop_id, amount, sender, description, recipient, baabroo, user_id, created)
          VALUES (?, ?, ?, ?, ?, 0, ?, ?)
        `, shop, value, sender, description, recipient, user.id, now());
        recordChange(user, 'transfer-created', { id: lastInsertRowid, sender, recipient, description }, value);
        return lastInsertRowid;
      });
      response.statusCode = 201;
      return { id };
    }
  }
  const registrationPath = path.match(/^\/api\/transfers\/(\d{1,15})\/system-registration$/);
  if (method === 'PATCH' && registrationPath) {
    const { registered, receiptIds, throughReceiptId, moveCheckpointId, removeCheckpointId } = await authorizedBody(128 * 1024);
    if (typeof registered !== 'boolean') fail(400, 'وضعیت ثبت در سیستم نامعتبر است.');
    return transaction(() => {
      const id = Number(registrationPath[1]);
      const transfer = get('SELECT * FROM transfers WHERE id = ? AND shop_id = ? AND deleted_at IS NULL', id, shop);
      if (!transfer) fail(404, 'حواله پیدا نشد.');
      const active = all('SELECT id, created, system_registered, registration_checkpoint FROM receipts WHERE transfer_id = ? AND shop_id = ? AND deleted_at IS NULL ORDER BY id', id, shop);
      if (registered && !active.length) fail(400, 'ابتدا حداقل یک فیش ثبت کنید.');
      if (receiptIds !== undefined) {
        if (!Array.isArray(receiptIds) || receiptIds.some(value => !Number.isSafeInteger(value) || value < 1)) {
          fail(400, 'فهرست فیش‌ها نامعتبر است.');
        }
        const ordered = receiptIds.toSorted((a, b) => a - b);
        if (ordered.length !== active.length || active.some((row, i) => row.id !== ordered[i])) {
          fail(409, 'فهرست فیش‌ها تغییر کرده است. ابتدا حواله را دوباره باز کنید.');
        }
      }
      const registrationResult = registered => {
        const updated = transferRows(user, false, id)[0];
        // Compare with a snapshot captured before updates below.
        const changed = updated.receipts.some(row => originalStatus.get(row.id) !== row.system_registered + ':' + row.registration_checkpoint);
        if (changed) {
          const decreased = updated.receipts.some(row => originalStatus.get(row.id)?.startsWith('1:') && !row.system_registered);
          const countBefore = [...originalStatus.values()].filter(status => status.endsWith(':1')).length;
          const countAfter = updated.receipts.filter(row => row.registration_checkpoint).length;
          const action = removeCheckpointId !== undefined || (moveCheckpointId !== undefined && countAfter < countBefore) ? 'registration-removed'
            : moveCheckpointId !== undefined ? 'registration-moved' : decreased || (!registered && !throughReceiptId) ? 'registration-cleared' : 'registration-set';
          recordChange(user, action, transfer, transfer.amount);
        }
        return { registered, transfer: updated };
      };
      const originalStatus = new Map(active.map(row => [row.id, row.system_registered + ':' + row.registration_checkpoint]));
      const chronological = active.toSorted((a, b) => a.created.localeCompare(b.created) || a.id - b.id);
      if (removeCheckpointId !== undefined) {
        if (registered || !receiptIds || !Number.isSafeInteger(removeCheckpointId) || removeCheckpointId < 1
            || moveCheckpointId !== undefined || throughReceiptId !== undefined) fail(400, 'نشان ثبت نامعتبر است.');
        const index = chronological.findIndex(row => row.id === removeCheckpointId && row.registration_checkpoint && row.system_registered);
        if (index < 0) fail(409, 'نشان ثبت تغییر کرده است. حواله را دوباره باز کنید.');
        if (chronological[index + 1]?.system_registered) {
          // A later marker in this registered run still confirms these receipts.
          run('UPDATE receipts SET registration_checkpoint = 0 WHERE id = ? AND shop_id = ?', removeCheckpointId, shop);
        } else {
          // Undo only the stage ending at this marker, not independent later runs.
          let first = index;
          while (first > 0 && chronological[first - 1].system_registered && !chronological[first - 1].registration_checkpoint) first--;
          const start = chronological[first], end = chronological[index];
          run(`UPDATE receipts SET system_registered = 0, registration_checkpoint = 0
            WHERE transfer_id = ? AND shop_id = ? AND deleted_at IS NULL
              AND (created > ? OR (created = ? AND id >= ?))
              AND (created < ? OR (created = ? AND id <= ?))`,
            id, shop, start.created, start.created, start.id, end.created, end.created, end.id);
          for (let i = first; i <= index; i++) chronological[i].system_registered = 0;
        }
        ensureRegistrationCheckpoints(db, shop, id);
        const complete = chronological.length > 0 && chronological.every(row => row.system_registered);
        run('UPDATE transfers SET system_registered = ? WHERE id = ? AND shop_id = ?', Number(complete), id, shop);
        return registrationResult(complete);
      }
      if (throughReceiptId !== undefined && throughReceiptId !== null
          && (!registered || !Number.isSafeInteger(throughReceiptId) || !receiptIds)) fail(400, 'محل ثبت در سیستم نامعتبر است.');
      if (throughReceiptId === null && registered) fail(400, 'محل ثبت در سیستم نامعتبر است.');
      const position = registered ? (throughReceiptId === undefined ? chronological.length
        : chronological.findIndex(row => row.id === throughReceiptId) + 1) : 0;
      if (registered && position === 0) fail(400, 'محل ثبت در سیستم نامعتبر است.');
      const boundary = chronological[position - 1];
      if (moveCheckpointId !== undefined) {
        if (!receiptIds || !Number.isSafeInteger(moveCheckpointId)) fail(400, 'نشان ثبت نامعتبر است.');
        const from = chronological.findIndex(row => row.id === moveCheckpointId && row.registration_checkpoint) + 1;
        if (!from) fail(409, 'نشان ثبت تغییر کرده است. حواله را دوباره باز کنید.');
        const checkpoints = chronological.flatMap((row, index) => row.registration_checkpoint ? [index + 1] : []);
        const previous = checkpoints.filter(point => point < from).at(-1) ?? 0;
        const next = checkpoints.find(point => point > from);
        if (next !== undefined) {
          if (position <= previous || position >= next || !boundary?.system_registered) {
            fail(400, 'نشان را بین دو نشان مجاور جابه‌جا کنید.');
          }
          // Historical checkpoints can move without undoing later confirmed receipts.
          run('UPDATE receipts SET registration_checkpoint = 0 WHERE id = ? AND shop_id = ?', moveCheckpointId, shop);
          run('UPDATE receipts SET registration_checkpoint = 1 WHERE id = ? AND shop_id = ?', boundary.id, shop);
          ensureRegistrationCheckpoints(db, shop, id);
          return registrationResult(Boolean(transfer.system_registered));
        }
        if (position < previous) fail(400, 'نشان را از نشان قبلی عقب‌تر نبرید.');
        run('UPDATE receipts SET registration_checkpoint = 0 WHERE id = ? AND shop_id = ?', moveCheckpointId, shop);
      }
      if (boundary) {
        run(`UPDATE receipts SET system_registered = CASE
          WHEN created < ? OR (created = ? AND id <= ?) THEN 1 ELSE 0 END,
          registration_checkpoint = CASE WHEN created < ? OR (created = ? AND id <= ?) THEN registration_checkpoint ELSE 0 END
          WHERE transfer_id = ? AND shop_id = ? AND deleted_at IS NULL`,
          boundary.created, boundary.created, boundary.id, boundary.created, boundary.created, boundary.id, id, shop);
        run('UPDATE receipts SET registration_checkpoint = 1 WHERE id = ? AND shop_id = ?', boundary.id, shop);
      } else {
        run('UPDATE receipts SET system_registered = 0, registration_checkpoint = 0 WHERE transfer_id = ? AND shop_id = ? AND deleted_at IS NULL', id, shop);
      }
      const complete = position > 0 && position === chronological.length;
      run('UPDATE transfers SET system_registered = ? WHERE id = ? AND shop_id = ?', Number(complete), id, shop);
      return registrationResult(complete);
    });
  }
  const transferPath = path.match(/^\/api\/transfers\/(\d{1,15})$/);
  if (transferPath && method === 'GET') {
    const [transfer] = transferRows(user, false, Number(transferPath[1]));
    if (!transfer) fail(404, 'حواله پیدا نشد.');
    return transfer;
  }
  if (transferPath && ['PATCH', 'DELETE'].includes(method)) {
    const data = await authorizedBody();
    return transaction(() => {
      const id = Number(transferPath[1]);
      const transfer = get('SELECT * FROM transfers WHERE id = ? AND shop_id = ? AND deleted_at IS NULL', id, shop);
      if (!transfer) fail(404, 'حواله پیدا نشد.');
      if (method === 'DELETE') {
        markTrash(db, 'transfer', id, user, now());
        recordChange(user, 'transfer-deleted', transfer, transfer.amount);
      } else {
        const [value, sender, description, recipient] = transferFields(data, transfer);
        if (value === transfer.amount && sender === transfer.sender && description === transfer.description
            && recipient === transfer.recipient) return { id };
        run('UPDATE transfers SET amount = ?, sender = ?, description = ?, recipient = ? WHERE id = ? AND shop_id = ?',
          value, sender, description, recipient, id, shop);
        const updated = { id, sender, description, recipient, amount: value };
        recordChange(user, 'transfer-edited', updated, value);
        if (value !== transfer.amount) {
          const paid = receiptPaidTotal(shop, id);
          recordOverpaymentIncrease(user, updated, paid - BigInt(transfer.amount), paid - BigInt(value), 'پس از ویرایش مبلغ حواله');
        }
      }
      return { id };
    });
  }
  // Delete a snapshot of selected receipts as a single transaction. All IDs
  // must still belong to this transfer and shop; never partially delete a batch.
  const batchReceiptPath = path.match(/^\/api\/transfers\/(\d{1,15})\/receipts\/delete$/);
  if (method === 'POST' && batchReceiptPath) {
    const { receiptIds } = await authorizedBody(128 * 1024);
    if (!Array.isArray(receiptIds) || !receiptIds.length || receiptIds.length > 5000
        || receiptIds.some(id => !Number.isSafeInteger(id) || id < 1)
        || new Set(receiptIds).size !== receiptIds.length) {
      fail(400, 'فهرست فیش‌های انتخاب‌شده نامعتبر است.');
    }
    return transaction(() => {
      const transferId = Number(batchReceiptPath[1]);
      const transfer = get('SELECT * FROM transfers WHERE id = ? AND shop_id = ? AND deleted_at IS NULL', transferId, shop);
      if (!transfer) {
        fail(404, 'حواله پیدا نشد.');
      }
      const selectedIds = new Set(receiptIds);
      const receipts = all(`SELECT id, amount, created, system_registered FROM receipts
        WHERE transfer_id = ? AND shop_id = ? AND deleted_at IS NULL ORDER BY created, id`, transferId, shop)
        .filter(receipt => selectedIds.has(receipt.id));
      if (receipts.length !== selectedIds.size) fail(409, 'فهرست فیش‌ها تغییر کرده است. حواله را دوباره باز کنید.');
      const deletedAt = now();
      for (const receipt of receipts) markTrash(db, 'receipt', receipt.id, user, deletedAt);
      const earliestRegistered = receipts.find(receipt => receipt.system_registered);
      if (earliestRegistered) {
        run(`UPDATE receipts SET system_registered = 0, registration_checkpoint = 0 WHERE transfer_id = ? AND shop_id = ?
          AND (created > ? OR (created = ? AND id >= ?))`,
          transferId, shop, earliestRegistered.created, earliestRegistered.created, earliestRegistered.id);
      }
      ensureRegistrationCheckpoints(db, shop, transferId);
      run('UPDATE transfers SET system_registered = 0 WHERE id = ? AND shop_id = ?', transferId, shop);
      recordChange(user, 'receipts-deleted', transfer, String(receipts.reduce((sum, receipt) => sum + BigInt(receipt.amount), 0n)), receipts.length + ' فیش');
      return { deleted: receipts.length };
    });
  }
  const receiptPath = path.match(/^\/api\/receipts\/(\d{1,15})$/);
  if (receiptPath && ['PATCH', 'DELETE'].includes(method)) {
    const data = await authorizedBody();
    return transaction(() => {
      const id = Number(receiptPath[1]);
      const receipt = get('SELECT * FROM receipts WHERE id = ? AND shop_id = ? AND deleted_at IS NULL', id, shop);
      const transfer = receipt && get('SELECT * FROM transfers WHERE id = ? AND shop_id = ? AND deleted_at IS NULL', receipt.transfer_id, shop);
      if (!transfer) fail(404, 'فیش پیدا نشد.');
      if (method === 'DELETE') {
        markTrash(db, 'receipt', id, user, now());
        recordChange(user, 'receipt-deleted', transfer, receipt.amount);
      } else {
        const value = data.amount === undefined ? receipt.amount : amount(data.amount);
        const code = data.trackingCode === undefined ? receipt.tracking_code : trackingCode(data.trackingCode);
        if (value === receipt.amount && code === receipt.tracking_code) return { id };
        run('UPDATE receipts SET amount = ?, tracking_code = ? WHERE id = ? AND shop_id = ?', value, code, id, shop);
        recordChange(user, 'receipt-edited', transfer, value);
        if (value !== receipt.amount) {
          const after = receiptPaidTotal(shop, transfer.id) - BigInt(transfer.amount);
          recordOverpaymentIncrease(user, transfer, after - BigInt(value) + BigInt(receipt.amount), after, 'پس از ویرایش مبلغ فیش');
        }
      }
      if (receipt.system_registered) {
        run(`UPDATE receipts SET system_registered = 0, registration_checkpoint = 0 WHERE transfer_id = ? AND shop_id = ?
          AND (created > ? OR (created = ? AND id >= ?))`,
          transfer.id, shop, receipt.created, receipt.created, receipt.id);
      }
      ensureRegistrationCheckpoints(db, shop, transfer.id);
      run('UPDATE transfers SET system_registered = 0 WHERE id = ? AND shop_id = ?', transfer.id, shop);
      return { id };
    });
  }
  const target = path.match(/^\/api\/transfers\/(\d{1,15})\/receipts$/);
  if (method === 'POST' && target) {
    const data = await authorizedBody();
    const note = typeof data.note === 'string' ? data.note.trim() : '';
    if (note.length > 500) fail(400, 'توضیح فیش حداکثر ۵۰۰ نویسه است.');
    const value = amount(data.amount);
    const code = trackingCode(data.trackingCode ?? '');
    const id = transaction(() => {
      const transfer = get('SELECT * FROM transfers WHERE id = ? AND shop_id = ? AND deleted_at IS NULL', Number(target[1]), shop);
      if (!transfer) fail(404, 'حواله پیدا نشد.');
      const timestamp = now();
      const result = run(`
        INSERT INTO receipts(shop_id, transfer_id, amount, note, tracking_code, user_id, created)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `, shop, transfer.id, value, note, code, user.id, timestamp);
      run('UPDATE transfers SET system_registered = 0 WHERE id = ? AND shop_id = ?', transfer.id, shop);
      recordChange(user, 'receipt-created', transfer, value);
      const after = receiptPaidTotal(shop, transfer.id) - BigInt(transfer.amount);
      recordOverpaymentIncrease(user, transfer, after - BigInt(value), after, 'پس از ثبت فیش');
      return result.lastInsertRowid;
    });
    response.statusCode = 201;
    return { id };
  }
  fail(404, 'این مسیر پیدا نشد.');
}

const httpServer = createServer({ headersTimeout: 20000, requestTimeout: 180000, connectionsCheckingInterval: 5000 }, async (request, response) => {
  response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'same-origin');
  if (secure) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
  const path = request.url.split('?')[0];
  let counted = false;
  try {
    if (activeHttpRequests >= 256) {
      response.setHeader('Retry-After', '2');
      fail(503, 'سرور مشغول است؛ چند ثانیه بعد تلاش کنید.');
    }
    activeHttpRequests++;
    counted = true;
    checkMutationOrigin(request);
    const backupPath = path.match(/^\/downloads\/backup\/([a-f0-9]{48})$/);
    if (backupPath && ['GET', 'HEAD'].includes(request.method)) {
      serveBackup(request, response, backupPath[1]);
      return;
    }
    if (request.method === 'GET' && ['/section-4', '/activity'].includes(path)) {
      response.writeHead(302, { Location: '/settings' }).end();
      return;
    }
    if (development && request.method === 'GET' && path === '/__revision') {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      response.end(revision);
      return;
    }
    const assetPath = workspacePages.has(path) ? '/' : path;
    const asset = request.method === 'GET' && assets.get(assetPath);
    if (asset) {
      if (!development && assetPath !== '/' && assetPath !== '/service-worker.js') {
        const tag = assetTags.get(assetPath);
        response.setHeader('Cache-Control', 'public, no-cache');
        response.setHeader('ETag', tag);
        if (String(request.headers['if-none-match'] ?? '').split(',').some(value => value.trim() === tag || value.trim() === '*')) {
          response.writeHead(304).end();
          return;
        }
      }
      const [contents, type] = asset;
      const isText = type.startsWith('text/') || type === 'application/manifest+json';
      response.setHeader('Content-Type', isText ? `${type}; charset=utf-8` : type);
      response.end(contents);
      return;
    }
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    const result = await route(request, response, path);
    if (path === '/api/events' && response.headersSent) return;
    if (request.ledgerResponse) { await sendLedgerSnapshot(request, response, request.ledgerResponse); return; }
    // A delivery failure must never turn a committed write into an API error.
    try { publishLiveMutation(request, path, result); }
    catch (issue) {
      console.error('Live synchronization failed:', issue);
      invalidateLedger();
      invalidateLiveChecklist();
      for (const clients of liveStreams.values()) for (const client of clients) client.response.destroy();
    }
    response.end(JSON.stringify(result));
  } catch (error) {
    if (!error.status) console.error(error);
    response.statusCode = error.status || 500;
    if (!response.destroyed && !response.headersSent) response.end(JSON.stringify({ error: error.status ? error.message : 'خطایی در سرور رخ داد.' }));
  } finally {
    if (counted) activeHttpRequests--;
  }
});
httpServer.maxConnections = 2500;
httpServer.setTimeout(180000);
httpServer.listen(Number(process.env.PORT || 3000), development ? '127.0.0.1' : process.env.HOST || '127.0.0.1', function () {
  console.log(`Checkbot listening on ${this.address().address}:${this.address().port}`);
});
