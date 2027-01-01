import { ensureRegistrationCheckpoints } from './backup-store.mjs';
import { createCipheriv, createDecipheriv, randomBytes, hkdfSync } from 'node:crypto';
import { promisify } from 'node:util';
import { readFileSync, statSync, mkdtempSync, writeFileSync, linkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gzip, gunzip } from 'node:zlib';

const compress = promisify(gzip);
const decompress = promisify(gunzip);
const header = Buffer.from('CHECKBOT2');
const saltLength = 16;
const ivLength = 12;
const tagLength = 16;
const fileOverhead = header.length + saltLength + ivLength + tagLength;
const expandedLimit = 64 * 1024 * 1024;
export const fullBackupFileLimit = 30 * 1024 * 1024;

// Parent tables precede child tables. Authentication sessions are deliberately omitted.
const tableNames = [
  'shops', 'users', 'transfers', 'receipts', 'contacts', 'message_reactions',
  'chat_messages', 'chat_reads', 'backup_aliases', 'transfer_followups', 'recent_changes', 'daily_checklist',
];

function failure(status, message) {
  return Object.assign(new Error(message), { status });
}

function invalidBackup() {
  return failure(400, 'فایل پشتیبان نامعتبر است یا با این نسخهٔ چک‌بات سازگار نیست.');
}

// The server key is separate from the database and never included in a backup.
export function loadBackupKey(database, { create = false } = {}) {
  const path = database + '.backup-key';
  function read() {
    const stats = statSync(path);
    if (!stats.isFile() || stats.size !== 32 || (process.platform !== 'win32' && (stats.mode & 0o077))) {
      throw failure(503, 'کلید پشتیبان نامعتبر است یا مجوز فایل آن امن نیست. با مدیر سرور تماس بگیرید.');
    }
    const key = readFileSync(path);
    if (key.length !== 32) throw failure(503, 'کلید پشتیبان نامعتبر است.');
    return key;
  }
  try { return read(); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!create) throw failure(400, 'کلید پشتیبان این سرور پیدا نشد. با مدیر سرور تماس بگیرید.');
  }
  // Publish a complete private key atomically; never replace an existing key.
  const directory = mkdtempSync(path + '.tmp-');
  try {
    const temporary = join(directory, 'key');
    writeFileSync(temporary, randomBytes(32), { mode: 0o600, flag: 'wx', flush: true });
    try { linkSync(temporary, path); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    return read();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function deriveKey(serverKey, salt) {
  if (!Buffer.isBuffer(serverKey) || serverKey.length !== 32) throw failure(503, 'کلید پشتیبان نامعتبر است.');
  return Buffer.from(hkdfSync('sha256', serverKey, salt, header, 32));
}

export function readFullBackup(db) {
  return {
    version: 1,
    tables: Object.fromEntries(tableNames.map(table => [table, db.prepare(`SELECT * FROM ${table}`).all()])),
  };
}

export async function encodeFullBackup(snapshot, serverKey) {
  const json = Buffer.from(JSON.stringify(snapshot));
  if (json.length > expandedLimit) throw failure(413, 'حجم اطلاعات برای ساخت فایل پشتیبان این صفحه بیش از حد است.');
  const compressed = await compress(json);
  if (compressed.length + fileOverhead > fullBackupFileLimit) {
    throw failure(413, 'حجم فایل پشتیبان از ۳۰ مگابایت بیشتر است.');
  }
  const salt = randomBytes(saltLength);
  const iv = randomBytes(ivLength);
  const key = deriveKey(serverKey, salt);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  return Buffer.concat([header, salt, iv, cipher.getAuthTag(), ciphertext]);
}

export async function decodeFullBackup(file, serverKey) {
  if (file.subarray(0, header.length).equals(Buffer.from('CHECKBOT1'))) {
    throw failure(400, 'این فایل متعلق به نسخهٔ قدیمیِ بک‌آپ با رمز دستی است و در این نسخه قابل بازیابی نیست.');
  }
  if (file.length <= fileOverhead || !file.subarray(0, header.length).equals(header)) throw invalidBackup();
  const saltEnd = header.length + saltLength;
  const ivEnd = saltEnd + ivLength;
  const key = deriveKey(serverKey, file.subarray(header.length, saltEnd));
  const decipher = createDecipheriv('aes-256-gcm', key, file.subarray(saltEnd, ivEnd));
  decipher.setAAD(header);
  decipher.setAuthTag(file.subarray(ivEnd, fileOverhead));
  let compressed;
  try {
    compressed = Buffer.concat([decipher.update(file.subarray(fileOverhead)), decipher.final()]);
  } catch {
    throw failure(400, 'فایل آسیب دیده است یا با کلید پشتیبان این سرور سازگار نیست.');
  }
  try {
    return JSON.parse((await decompress(compressed, { maxOutputLength: expandedLimit })).toString('utf8'));
  } catch {
    throw invalidBackup();
  }
}

function matchesColumn(value, column) {
  if (value === null) return !column.notnull && !column.pk;
  if (column.type === 'INTEGER') return Number.isSafeInteger(value);
  return column.type === 'TEXT' && typeof value === 'string';
}

export function replaceWithFullBackup(db, snapshot) {
  if (snapshot?.version !== 1 || !snapshot.tables
      || Object.keys(snapshot.tables).some(table => !tableNames.includes(table))) {
    throw invalidBackup();
  }
  const savedTransfers = Array.isArray(snapshot.tables.transfers) ? snapshot.tables.transfers : [];
  const previousRegistration = new Map(savedTransfers.filter(row => row && typeof row === 'object')
    .map(row => [row.id, row.system_registered === 1]));
  const plan = tableNames.map(table => {
    // Earlier backups omit newer optional tables.
    const savedRows = ['transfer_followups', 'recent_changes', 'daily_checklist'].includes(table) && !Object.hasOwn(snapshot.tables, table) ? [] : snapshot.tables[table];
    let rows = table === 'transfer_followups' && Array.isArray(savedRows) ? savedRows.map(row => {
      if (!row || Array.isArray(row) || typeof row !== 'object') return row;
      return { added_at: null, pending: row.result === null ? 1 : 0, ...row };
    }) : savedRows;
    if (table === 'daily_checklist' && Array.isArray(rows)) rows = rows.map(row =>
      row && typeof row === 'object' && !Array.isArray(row) ? { completed_by: null, ...row } : row);
    if (table === 'transfers' && Array.isArray(rows)) rows = rows.map(row =>
      row && typeof row === 'object' && !Array.isArray(row) ? { system_registered: 0, deleted_by: null, deletion_id: null, ...row } : row);
    if (table === 'receipts' && Array.isArray(rows)) rows = rows.map(row =>
      row && typeof row === 'object' && !Array.isArray(row)
        ? { system_registered: Number(!row.deleted_at && previousRegistration.get(row.transfer_id) === true),
          registration_checkpoint: 0, deleted_by: null, deletion_id: null, ...row } : row).map(row => {
        if (row && typeof row === 'object' && !Array.isArray(row)) {
          if (![0, 1].includes(row.registration_checkpoint)) throw invalidBackup();
          if (!row.system_registered || row.deleted_at) row.registration_checkpoint = 0;
        }
        return row;
      });
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!Array.isArray(rows) || !columns.length) throw invalidBackup();
    for (const row of rows) {
      if (!row || Array.isArray(row) || typeof row !== 'object' || Object.keys(row).length !== columns.length
          || !columns.every(column => Object.hasOwn(row, column.name) && matchesColumn(row[column.name], column))) {
        throw invalidBackup();
      }
    }
    return { table, columns: columns.map(column => column.name), rows };
  });
  const superadmin = snapshot.tables.users.find(user => user.role === 'superadmin' && user.deleted_at === null);
  if (!superadmin || !/^[a-z0-9._-]{3,40}$/.test(superadmin.username)
      || !/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(superadmin.password)) {
    throw failure(400, 'حساب فعال مدیر کل در این فایل پیدا نشد.');
  }
  db.exec('PRAGMA defer_foreign_keys = ON; DELETE FROM sessions');
  for (const table of tableNames.toReversed()) db.exec(`DELETE FROM ${table}`);
  try {
    for (const { table, columns, rows } of plan) {
      const placeholders = columns.map(() => '?').join(', ');
      const insert = db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`);
      for (const row of rows) insert.run(...columns.map(column => row[column]));
    }
    ensureRegistrationCheckpoints(db);
    if (db.prepare('PRAGMA foreign_key_check').get()) throw invalidBackup();
  } catch (error) {
    if (error.status || (error.errcode & 255) !== 19) throw error;
    throw invalidBackup();
  }
}
