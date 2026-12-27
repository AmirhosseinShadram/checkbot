export function migrateShops(db) {
  const hasShop = table => db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === 'shop_id');
  db.exec(`
    CREATE TABLE IF NOT EXISTS shops (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    DROP INDEX IF EXISTS one_admin;
    DROP INDEX IF EXISTS active_contact_name;
  `);
  const legacyUsers = !hasShop('users');
  // The old table-level UNIQUE constraint also reserved deleted usernames.
  // Rebuild only old schemas, preserving user IDs, names, credentials and links.
  const unconditionalUsername = db.prepare('PRAGMA index_list(users)').all().some(index => {
    if (!index.unique || index.partial) return false;
    const columns = db.prepare('SELECT name FROM pragma_index_info(?)').all(index.name);
    return columns.length === 1 && columns[0].name === 'username';
  });
  if (legacyUsers || unconditionalUsername) {
    if (legacyUsers) db.exec("INSERT INTO shops(id, name) SELECT 1, 'مغازهٔ اولیه' WHERE EXISTS (SELECT 1 FROM users)");
    db.exec(`
      CREATE TABLE users_with_shops (
        id INTEGER PRIMARY KEY, username TEXT NOT NULL, name TEXT NOT NULL,
        password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('superadmin', 'admin', 'accountant')),
        deleted_at TEXT, shop_id INTEGER REFERENCES shops(id),
        CHECK ((role = 'superadmin' AND shop_id IS NULL) OR (role <> 'superadmin' AND shop_id IS NOT NULL))
      );
      INSERT INTO users_with_shops SELECT id, username, name, password, role, deleted_at, ${legacyUsers ? '1' : 'shop_id'} FROM users;
      DROP TABLE users;
      ALTER TABLE users_with_shops RENAME TO users;
    `);
  }
  for (const table of ['transfers', 'receipts', 'contacts', 'chat_messages']) {
    if (!hasShop(table)) db.exec(`ALTER TABLE ${table} ADD COLUMN shop_id INTEGER NOT NULL DEFAULT 1 REFERENCES shops(id)`);
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS active_username ON users(username) WHERE deleted_at IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS one_admin_per_shop ON users(shop_id) WHERE role = 'admin' AND deleted_at IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS one_superadmin ON users(role) WHERE role = 'superadmin';
    CREATE UNIQUE INDEX IF NOT EXISTS active_contact_per_shop ON contacts(shop_id, name_key) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS transfers_by_shop ON transfers(shop_id, id);
    CREATE INDEX IF NOT EXISTS receipts_by_shop ON receipts(shop_id, transfer_id);
    CREATE INDEX IF NOT EXISTS chat_by_shop ON chat_messages(shop_id, id);
  `);
}
