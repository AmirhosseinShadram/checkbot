import { createHash } from 'node:crypto';
import { contactKey, normalizeDigits } from './public/contact-name.js';

const tables = ['transfers', 'receipts'];

export function configureBackup(db) {
  for (const table of tables) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name);
    if (!columns.includes('backup_key')) db.exec(`ALTER TABLE ${table} ADD COLUMN backup_key TEXT`);
    if (!columns.includes('imported_author')) db.exec(`ALTER TABLE ${table} ADD COLUMN imported_author TEXT`);
    db.exec(`
      UPDATE ${table} SET backup_key = lower(hex(randomblob(16))) WHERE backup_key IS NULL;
      DROP INDEX IF EXISTS ${table}_backup_key;
      CREATE UNIQUE INDEX IF NOT EXISTS ${table}_shop_backup_key ON ${table}(shop_id, backup_key);
      CREATE TRIGGER IF NOT EXISTS ${table}_set_backup_key AFTER INSERT ON ${table}
      WHEN new.backup_key IS NULL BEGIN
        UPDATE ${table} SET backup_key = lower(hex(randomblob(16))) WHERE id = new.id;
      END;
    `);
  }
  const columns = db.prepare('PRAGMA table_info(backup_aliases)').all();
  const legacy = columns.length && !columns.some(column => column.name === 'shop_id');
  if (legacy) db.exec('ALTER TABLE backup_aliases RENAME TO legacy_backup_aliases');
  db.exec(`
    CREATE TABLE IF NOT EXISTS backup_aliases (
      shop_id INTEGER NOT NULL REFERENCES shops(id),
      kind TEXT NOT NULL, source_key TEXT NOT NULL, record_id INTEGER NOT NULL,
      PRIMARY KEY (shop_id, kind, source_key)
    );
  `);
  if (legacy) db.exec(`
    INSERT INTO backup_aliases SELECT 1, kind, source_key, record_id FROM legacy_backup_aliases;
    DROP TABLE legacy_backup_aliases;
  `);
}

// Keep existing checkpoints and add an endpoint for any registered run
// that predates the checkpoint feature or was shortened by an edit/delete.
export function ensureRegistrationCheckpoints(db, shop = null, transferId = null) {
  const scope = [];
  const params = [];
  if (shop !== null) { scope.push('shop_id = ?'); params.push(shop); }
  if (transferId !== null) { scope.push('transfer_id = ?'); params.push(transferId); }
  db.prepare(`WITH ordered AS (
    SELECT id, system_registered,
      LEAD(system_registered, 1, 0) OVER (PARTITION BY shop_id, transfer_id ORDER BY created, id) AS next_registered
    FROM receipts WHERE deleted_at IS NULL ${scope.length ? 'AND ' + scope.join(' AND ') : ''}
  )
  UPDATE receipts SET registration_checkpoint = 1
  WHERE id IN (SELECT id FROM ordered WHERE system_registered = 1 AND next_registered = 0)
    AND registration_checkpoint = 0`).run(...params);
}

function invalid(message = 'اطلاعات فایل بک‌آپ ناقص یا نامعتبر است.') {
  throw Object.assign(new Error(message), { status: 400 });
}

function text(value, limit, required = false) {
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) invalid();
  return value;
}

function record(value, legacy) {
  if (!value || !Number.isSafeInteger(value.id) || value.id < 1) invalid();
  const { id, key, amount, created, author } = value;
  if (!legacy && (typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key))) invalid();
  if (typeof amount !== 'string' || !/^\d{1,27}$/.test(amount) || BigInt(amount) <= 0n) invalid();
  if (typeof created !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(created)
      || !Number.isFinite(Date.parse(created)) || new Date(created).toISOString() !== created) invalid();
  return { id, key: legacy ? null : key, amount: String(BigInt(amount)), created, author: text(author, 100) };
}

export function validateBackup(data, { allowEmptyTransfers = false } = {}) {
  if (![0, 1].includes(data.version) || !Array.isArray(data.transfers) || (!data.transfers.length && !allowEmptyTransfers)) invalid();
  const legacy = data.version === 0;
  const seen = new Set();
  function unique(kind, item) {
    const key = kind + ':' + (item.key ?? item.id);
    if (seen.has(key)) invalid('یک شناسهٔ تکراری در فایل بک‌آپ وجود دارد.');
    seen.add(key);
  }
  return data.transfers.map(source => {
    const transfer = record(source, legacy);
    unique('transfer', transfer);
    if (!Array.isArray(source.receipts) || ![0, 1].includes(source.baabroo) || ![0, 1].includes(source.heartClosed)) invalid();
    const systemRegistered = source.systemRegistered === undefined ? 0 : source.systemRegistered;
    if (![0, 1].includes(systemRegistered) || (systemRegistered && !source.receipts.length)) invalid();
    return {
      ...transfer,
      sender: text(source.sender, 100, true),
      recipient: text(source.recipient, 100, true),
      description: text(source.description, 250),
      baabroo: source.baabroo,
      heartClosed: source.heartClosed, systemRegistered,
      receipts: source.receipts.map(sourceReceipt => {
        const receipt = record(sourceReceipt, legacy);
        unique('receipt', receipt);
        const receiptRegistration = sourceReceipt.systemRegistered ?? systemRegistered;
        const checkpoint = sourceReceipt.registrationCheckpoint ?? 0;
        if (![0, 1].includes(receiptRegistration) || (systemRegistered && !receiptRegistration)
            || ![0, 1].includes(checkpoint) || (checkpoint && !receiptRegistration)) invalid();
        return { ...receipt, trackingCode: text(sourceReceipt.trackingCode, 100), note: text(sourceReceipt.note, 500),
          systemRegistered: receiptRegistration, registrationCheckpoint: checkpoint };
      }),
    };
  });
}

function sourceKey(record, details) {
  return record.key ?? 'legacy:' + createHash('sha256')
    .update(JSON.stringify([record.id, record.created, record.amount, ...details])).digest('hex');
}

function sameTime(source, saved) {
  return source.key ? source.created === saved.created : source.created.slice(0, 16) === saved.created.slice(0, 16);
}

export function restoreBackup(db, transfers, { id: userId, shop_id: shop }) {
  const alias = db.prepare('SELECT record_id FROM backup_aliases WHERE shop_id = ? AND kind = ? AND source_key = ?');
  const remember = db.prepare('INSERT INTO backup_aliases VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const stores = Object.fromEntries(tables.map(table => [table, {
    byId: db.prepare(`SELECT * FROM ${table} WHERE shop_id = ? AND id = ?`),
    byKey: db.prepare(`SELECT * FROM ${table} WHERE shop_id = ? AND backup_key = ?`),
    restore: db.prepare(`UPDATE ${table} SET deleted_at = NULL, deleted_by = NULL, deletion_id = NULL WHERE shop_id = ? AND id = ?`),
  }]));
  const insertTransfer = db.prepare(`
    INSERT INTO transfers(shop_id, amount, sender, recipient, baabroo, user_id, created, description, heart_closed, backup_key, imported_author)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertReceipt = db.prepare(`
    INSERT INTO receipts(shop_id, transfer_id, amount, note, user_id, created, tracking_code, backup_key, imported_author, system_registered, registration_checkpoint)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const counts = { transfers: { added: 0, restored: 0, existing: 0 }, receipts: { added: 0, restored: 0, existing: 0 } };

  function knownRecord(table, source, key) {
    const mapped = alias.get(shop, table, key);
    return mapped ? stores[table].byId.get(shop, mapped.record_id) : (source.key && stores[table].byKey.get(shop, source.key));
  }

  function findOrImport(table, source, key, sameRecord, insert) {
    const store = stores[table];
    const existing = knownRecord(table, source, key);
    const candidate = existing || store.byId.get(shop, source.id);
    const saved = existing || (candidate && sameRecord(candidate) ? candidate : null);
    if (!saved) {
      const id = insert();
      remember.run(shop, table, key, id);
      counts[table].added++;
      return id;
    }
    if (saved.deleted_at) {
      store.restore.run(shop, saved.id);
      counts[table].restored++;
    } else {
      counts[table].existing++;
    }
    remember.run(shop, table, key, saved.id);
    return saved.id;
  }

  const setRegistration = db.prepare('UPDATE transfers SET system_registered = ? WHERE shop_id = ? AND id = ?');
  const clearReceiptRegistration = db.prepare('UPDATE receipts SET system_registered = 0, registration_checkpoint = 0 WHERE shop_id = ? AND id = ?');
  for (const transfer of transfers) {
    const addedTransfers = counts.transfers.added;
    const changedReceipts = counts.receipts.added + counts.receipts.restored;
    const parties = [transfer.sender, transfer.recipient, transfer.description].map(contactKey);
    const key = sourceKey(transfer, parties);
    const id = findOrImport('transfers', transfer, key, saved =>
      sameTime(transfer, saved) && saved.amount === transfer.amount &&
      [saved.sender, saved.recipient, saved.description].every((value, index) => contactKey(value) === parties[index]),
    () => insertTransfer.run(shop, transfer.amount, transfer.sender, transfer.recipient, transfer.baabroo, userId,
      transfer.created, transfer.description, transfer.heartClosed, transfer.key, transfer.author || null).lastInsertRowid);

    const isNewTransfer = counts.transfers.added > addedTransfers;
    for (const receipt of transfer.receipts) {
      const restoredBefore = counts.receipts.restored;
      const receiptKey = sourceKey(receipt, [key, receipt.trackingCode, receipt.note]);
      const known = knownRecord('receipts', receipt, receiptKey);
      if (known && known.transfer_id !== id) invalid('یک فیش در فایل به حوالهٔ دیگری وابسته است.');
      const receiptId = findOrImport('receipts', receipt, receiptKey, saved => saved.transfer_id === id &&
        sameTime(receipt, saved) && saved.amount === receipt.amount && saved.tracking_code === receipt.trackingCode
        && saved.note === receipt.note,
      () => insertReceipt.run(shop, id, receipt.amount, receipt.note, userId, receipt.created,
        receipt.trackingCode, receipt.key, receipt.author || null, isNewTransfer ? receipt.systemRegistered : 0, isNewTransfer ? receipt.registrationCheckpoint : 0).lastInsertRowid);
      if (!isNewTransfer && counts.receipts.restored > restoredBefore) clearReceiptRegistration.run(shop, receiptId);
    }
    if (counts.transfers.added > addedTransfers) {
      setRegistration.run(transfer.systemRegistered, shop, id);
    } else if (counts.receipts.added + counts.receipts.restored > changedReceipts) {
      setRegistration.run(0, shop, id);
    }
    ensureRegistrationCheckpoints(db, shop, id);
  }
  return counts;
}

// Contacts are optional in old encrypted shop backups. Never trust a source
// shop ID, database ID or normalized key from a file; derive keys here.
export function validateShopContacts(data) {
  if (!Object.hasOwn(data, 'contacts')) return null;
  if (!Array.isArray(data.contacts)) invalid();
  const names = new Set(), codes = new Set();
  return data.contacts.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) invalid();
    const name = text(item.name, 100, true).trim();
    const key = contactKey(name);
    const code = normalizeDigits(text(item.accountingCode, 30).trim());
    if (!key || !/^\d{0,30}$/.test(code) || names.has(key) || (code && codes.has(code))) {
      invalid('نام یا کد حسابداری تکراری یا نامعتبر در مخاطبین فایل پشتیبان وجود دارد.');
    }
    names.add(key);
    if (code) codes.add(code);
    return { name, key, code };
  });
}

// Called within the same transaction as the ledger restore. Name and
// accounting-code conflicts are left untouched, including a changed code.
export function restoreShopContacts(db, contacts, shop) {
  const byName = db.prepare('SELECT accounting_code FROM contacts WHERE shop_id = ? AND name_key = ? AND deleted_at IS NULL');
  const byCode = db.prepare('SELECT id FROM contacts WHERE shop_id = ? AND accounting_code = ? AND deleted_at IS NULL');
  const insert = db.prepare('INSERT INTO contacts(shop_id, name, name_key, accounting_code) VALUES (?, ?, ?, ?)');
  const counts = { added: 0, existing: 0, skipped: 0 };
  for (const { name, key, code } of contacts) {
    const current = byName.get(shop, key);
    if (current) {
      counts[current.accounting_code === code ? 'existing' : 'skipped']++;
    } else if (code && byCode.get(shop, code)) {
      counts.skipped++;
    } else {
      insert.run(shop, name, key, code);
      counts.added++;
    }
  }
  return counts;
}
