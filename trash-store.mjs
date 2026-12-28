import { createHash, randomBytes } from 'node:crypto';
import { ensureRegistrationCheckpoints } from './backup-store.mjs';

const retention = 30 * 24 * 60 * 60 * 1000;
const pageSize = 50;
const tables = { transfer: 'transfers', receipt: 'receipts' };
const failure = (status, message) => { throw Object.assign(new Error(message), { status }); };
const cutoff = time => new Date(time - retention).toISOString();

export function configureTrash(db) {
  for (const table of Object.values(tables)) {
    const columns = db.prepare('PRAGMA table_info(' + table + ')').all().map(column => column.name);
    if (!columns.includes('deleted_by')) db.exec('ALTER TABLE ' + table + ' ADD COLUMN deleted_by TEXT');
    if (!columns.includes('deletion_id')) db.exec('ALTER TABLE ' + table + ' ADD COLUMN deletion_id TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS ' + table + '_trash_by_shop ON ' + table
      + '(shop_id, deleted_at DESC, id DESC) WHERE deleted_at IS NOT NULL');
  }
}

// Called in the existing delete transaction. The original rows and their IDs
// remain intact, including receipts hidden only because their parent was deleted.
export function markTrash(db, kind, id, user, deletedAt) {
  const table = tables[kind];
  db.prepare('UPDATE ' + table + ' SET deleted_at = ?, deleted_by = ?, deletion_id = ? WHERE id = ? AND shop_id = ? AND deleted_at IS NULL')
    .run(deletedAt, user.name, randomBytes(16).toString('hex'), id, user.shop_id);
}

// Legacy rows may not have an actor or a deletion ID; their stable backup key
// and deletion timestamp supply an optimistic concurrency token instead.
const token = row => row.deletion_id ?? createHash('sha256').update(JSON.stringify([
  row.kind, row.id, row.backup_key, row.deleted_at,
])).digest('hex');

export function listTrash(db, shop, page, time = Date.now()) {
  if (!Number.isSafeInteger(page) || page < 0 || page > 10000) failure(400, 'شماره صفحه نامعتبر است.');
  const start = cutoff(time), end = new Date(time).toISOString();
  const rows = db.prepare(`
    SELECT 'transfer' AS kind, t.id, t.id AS transfer_id, t.sender, t.recipient, t.description,
      t.amount, t.created, t.deleted_at, t.deleted_by, t.deletion_id, t.backup_key,
      NULL AS note, NULL AS tracking_code, 0 AS parent_deleted,
      (SELECT count(*) FROM receipts r WHERE r.transfer_id = t.id AND r.shop_id = t.shop_id AND r.deleted_at IS NULL) AS receipt_count
    FROM transfers t WHERE t.shop_id = ? AND t.deleted_at > ? AND t.deleted_at <= ?
    UNION ALL
    SELECT 'receipt', r.id, t.id, t.sender, t.recipient, t.description,
      r.amount, r.created, r.deleted_at, r.deleted_by, r.deletion_id, r.backup_key,
      r.note, r.tracking_code, t.deleted_at IS NOT NULL, NULL
    FROM receipts r JOIN transfers t ON t.id = r.transfer_id AND t.shop_id = r.shop_id
    WHERE r.shop_id = ? AND r.deleted_at > ? AND r.deleted_at <= ?
    ORDER BY deleted_at DESC, kind DESC, id DESC LIMIT ? OFFSET ?
  `).all(shop, start, end, shop, start, end, pageSize + 1, page * pageSize);
  return { page, more: rows.length > pageSize, items: rows.slice(0, pageSize).map(row => {
    const { deletion_id, backup_key, ...item } = row;
    return { ...item, token: token(row), expires_at: new Date(Date.parse(row.deleted_at) + retention).toISOString() };
  }) };
}

export function restoreTrash(db, shop, data, time = Date.now()) {
  if (!data || typeof data.kind !== 'string' || !Object.hasOwn(tables, data.kind) || !Number.isSafeInteger(data.id) || data.id < 1
      || typeof data.token !== 'string' || !/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/.test(data.token)) {
    failure(400, 'درخواست بازیابی نامعتبر است.');
  }
  const table = tables[data.kind];
  const row = db.prepare('SELECT * FROM ' + table + ' WHERE id = ? AND shop_id = ? AND deleted_at > ? AND deleted_at <= ?')
    .get(data.id, shop, cutoff(time), new Date(time).toISOString());
  if (!row) failure(404, 'مورد قابل بازیابی پیدا نشد یا مهلت بازیابی به پایان رسیده است.');
  if (token({ ...row, kind: data.kind }) !== data.token) failure(409, 'این مورد تغییر کرده است. لیست را دوباره بارگذاری کنید.');
  if (data.kind === 'transfer') {
    db.prepare('UPDATE transfers SET deleted_at = NULL, deleted_by = NULL, deletion_id = NULL WHERE id = ? AND shop_id = ?').run(row.id, shop);
    return { transfer: row, amount: row.amount, kind: data.kind };
  }
  const transfer = db.prepare('SELECT * FROM transfers WHERE id = ? AND shop_id = ? AND deleted_at IS NULL').get(row.transfer_id, shop);
  if (!transfer) failure(409, 'ابتدا حواله مربوط به این فیش را بازیابی کنید.');
  // A restored receipt is not automatically marked posted to accounting.
  // The restored amount also changes all later registration boundaries.
  db.prepare('UPDATE receipts SET deleted_at = NULL, deleted_by = NULL, deletion_id = NULL WHERE id = ? AND shop_id = ?').run(row.id, shop);
  db.prepare(`UPDATE receipts SET system_registered = 0, registration_checkpoint = 0
    WHERE shop_id = ? AND transfer_id = ? AND deleted_at IS NULL
      AND (created > ? OR (created = ? AND id >= ?))`).run(shop, transfer.id, row.created, row.created, row.id);
  db.prepare('UPDATE transfers SET system_registered = 0 WHERE id = ? AND shop_id = ?').run(transfer.id, shop);
  ensureRegistrationCheckpoints(db, shop, transfer.id);
  return { transfer, amount: row.amount, kind: data.kind };
}
