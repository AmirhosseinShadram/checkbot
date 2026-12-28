import { ensureRegistrationCheckpoints } from './backup-store.mjs';
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';

const deriveKey = promisify(scrypt);
const compress = promisify(gzip);
const decompress = promisify(gunzip);
const header = Buffer.from('CHECKBOT1');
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

export function readFullBackup(db) {
  return {
    version: 1,
    tables: Object.fromEntries(tableNames.map(table => [table, db.prepare(`SELECT * FROM ${table}`).all()])),
  };
}

export async function encodeFullBackup(snapshot, password) {
  const json = Buffer.from(JSON.stringify(snapshot));
  if (json.length > expandedLimit) throw failure(413, 'حجم اطلاعات برای ساخت فایل پشتیبان این صفحه بیش از حد است.');
  const compressed = await compress(json);
  if (compressed.length + fileOverhead > fullBackupFileLimit) {
    throw failure(413, 'حجم فایل پشتیبان از ۳۰ مگابایت بیشتر است.');
  }
  const salt = randomBytes(saltLength);
  const iv = randomBytes(ivLength);
  const key = await deriveKey(password, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  return Buffer.concat([header, salt, iv, cipher.getAuthTag(), ciphertext]);
}

export async function decodeFullBackup(file, password) {
  if (file.length <= fileOverhead || !file.subarray(0, header.length).equals(header)) throw invalidBackup();
  const saltEnd = header.length + saltLength;
  const ivEnd = saltEnd + ivLength;
  const key = await deriveKey(password, file.subarray(header.length, saltEnd), 32);
  const decipher = createDecipheriv('aes-256-gcm', key, file.subarray(saltEnd, ivEnd));
  decipher.setAAD(header);
  decipher.setAuthTag(file.subarray(ivEnd, fileOverhead));
  let compressed;
  try {
    compressed = Buffer.concat([decipher.update(file.subarray(fileOverhead)), decipher.final()]);
  } catch {
    throw failure(400, 'رمز فایل اشتباه است یا فایل آسیب دیده است.');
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
