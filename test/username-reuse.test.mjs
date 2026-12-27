import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateShops } from '../shop-schema.mjs';

test('installed multi-shop schema releases previously deleted usernames without changing history or IDs', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE shops(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE users (
        id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
        password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('superadmin','admin','accountant')),
        deleted_at TEXT, shop_id INTEGER REFERENCES shops(id),
        CHECK ((role = 'superadmin' AND shop_id IS NULL) OR (role <> 'superadmin' AND shop_id IS NOT NULL))
      );
      CREATE UNIQUE INDEX one_admin_per_shop ON users(shop_id) WHERE role = 'admin' AND deleted_at IS NULL;
      CREATE UNIQUE INDEX one_superadmin ON users(role) WHERE role = 'superadmin';
      CREATE TABLE sessions(token TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id));
      CREATE TABLE transfers(id INTEGER PRIMARY KEY, shop_id INTEGER REFERENCES shops(id), user_id INTEGER REFERENCES users(id));
      CREATE TABLE receipts(id INTEGER PRIMARY KEY, shop_id INTEGER REFERENCES shops(id), transfer_id INTEGER, user_id INTEGER REFERENCES users(id));
      CREATE TABLE contacts(id INTEGER PRIMARY KEY, shop_id INTEGER, name_key TEXT, deleted_at TEXT);
      CREATE TABLE chat_messages(id INTEGER PRIMARY KEY, shop_id INTEGER, user_id INTEGER REFERENCES users(id));
      INSERT INTO shops VALUES (1,'one'), (2,'two');
      INSERT INTO users VALUES (1,'root','root','a','superadmin',NULL,NULL),
        (2,'admin1','admin one','b','admin',NULL,1),
        (3,'oldname','old accountant','c','accountant','2026-12-01',1),
        (4,'admin2','admin two','d','admin',NULL,2);
      INSERT INTO transfers VALUES(90,1,3);
      INSERT INTO receipts VALUES(91,1,90,3);
      INSERT INTO chat_messages VALUES(92,1,3);
      INSERT INTO sessions VALUES('active',2);
    `);
    const migrate = () => {
      db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
      migrateShops(db);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      db.exec('COMMIT; PRAGMA foreign_keys = ON');
    };
    migrate();
    const insert = db.prepare("INSERT INTO users(username,name,password,role,shop_id) VALUES(?,?,?,'accountant',?)");
    const fresh = insert.run('oldname','new accountant','new secret',2).lastInsertRowid;
    assert.notEqual(fresh, 3);
    assert.throws(() => insert.run('oldname','duplicate','other secret',1), /UNIQUE/);
    assert.throws(() => insert.run('admin1','duplicate','other secret',2), /UNIQUE/);
    assert.equal(db.prepare("SELECT id FROM users WHERE username='oldname' AND deleted_at IS NULL").get().id, fresh);
    for (const table of ['transfers','receipts','chat_messages']) assert.equal(db.prepare(`SELECT u.name FROM ${table} r JOIN users u ON u.id = r.user_id`).get().name, 'old accountant');
    assert.equal(db.prepare("SELECT user_id FROM sessions WHERE token='active'").get().user_id, 2);
    assert.equal(db.prepare('SELECT shop_id FROM users WHERE id=3').get().shop_id, 1);
    migrate();
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM users WHERE username='oldname'").get().count, 2);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    db.prepare('UPDATE users SET deleted_at=? WHERE id=?').run('2026-12-27',fresh);
    const third = insert.run('oldname','third accountant','third secret',1).lastInsertRowid;
    assert.notEqual(third,fresh);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM users WHERE username='oldname'").get().count, 3);
  } finally { db.close(); }
});
