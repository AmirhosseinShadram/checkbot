import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('authorized ledger workflow, exact amounts and persistence', { timeout: 15000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'checkbot-test-'));
  const disposable = () => randomBytes(24).toString('hex');
  const adminPassword = disposable();
  let server;
  let base;
  async function stop() {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
  }
  async function start() {
    server = spawn(process.execPath, ['server.mjs'], {
      env: {
        ...process.env, HOST: '127.0.0.1', PORT: '0',
        CHECKBOT_DB: join(folder, 'test.sqlite'), CHECKBOT_ADMIN_USER: 'admin',
        CHECKBOT_ADMIN_PASSWORD: adminPassword, CHECKBOT_SECURE_COOKIE: '0',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const port = await Promise.race([
      once(server.stdout, 'data').then(([output]) => String(output).match(/127\.0\.0\.1:(\d+)/)?.[1]),
      once(server, 'exit').then(([code]) => { throw new Error('Server exited with code ' + code); }),
    ]);
    assert.ok(port);
    base = 'http://127.0.0.1:' + port;
  }
  async function request(path, { data, cookie, status = 200, method = data === undefined ? 'GET' : 'POST' } = {}) {
    const headers = {};
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + path, { method,
      headers, body: JSON.stringify(data) });
    assert.equal(response.status, status);
    return {
      body: await response.json(),
      cookie: response.headers.get('set-cookie')?.split(';')[0],
    };
  }
  try {
    await start();
    assert.match(await (await fetch(base)).text(), /<html lang="fa" dir="rtl">/);
    const dailyModule = await fetch(base + '/daily-receipts.js');
    assert.equal(dailyModule.status, 200);
    assert.match(await dailyModule.text(), /export function dailyReceipts/);
    const keyboardModule = await fetch(base + '/smart-keyboard.js');
    assert.equal(keyboardModule.status, 200);
    assert.match(keyboardModule.headers.get('content-type'), /^text\/javascript/);
    assert.match(await keyboardModule.text(), /export function setupSmartKeyboard/);
    const splashModule = await fetch(base + '/startup-splash.js');
    assert.equal(splashModule.status, 200);
    assert.match(await splashModule.text(), /export function startStartupSplash/);
    const sloganArt = await fetch(base + '/icons/checkbot-slogan.webp');
    assert.equal(sloganArt.status, 200);
    assert.match(sloganArt.headers.get('content-type'), /^image\/webp/);
    assert.equal(Buffer.from(await sloganArt.arrayBuffer()).subarray(8, 12).toString(), 'WEBP');
    const supportPage = await fetch(base + '/settings/app-order');
    assert.equal(supportPage.status, 200);
    const supportHtml = await supportPage.text();
    const supportSection = supportHtml.match(/<main id="app-order"[\s\S]*?<\/main>/)?.[0];
    assert.ok(supportSection);
    assert.match(supportSection, /نوآوران فناوری پیشگام سپید/);
    assert.match(supportSection, /۱۴۰۱۴۴۳۴۷۷۸/);
    assert.doesNotMatch(supportSection, /href="https:\/\/rrk\.ir\//);
    assert.match(supportSection, /href="tel:\+989337526055"/);
    assert.match(supportSection, /src="\/icons\/pishgam-sepid\.webp"/);
    const companyLogo = await fetch(base + '/icons/pishgam-sepid.webp');
    assert.equal(companyLogo.status, 200);
    assert.match(companyLogo.headers.get('content-type'), /^image\/webp/);
    const logoBytes = Buffer.from(await companyLogo.arrayBuffer());
    assert.equal(logoBytes.subarray(0, 4).toString(), 'RIFF');
    assert.equal(logoBytes.subarray(8, 12).toString(), 'WEBP');
    const dailyPage = await fetch(base + '/reports');
    assert.equal(dailyPage.status, 200);
    const dailyHtml = await dailyPage.text();
    for (const field of ['description', 'sender', 'recipient']) {
      assert.ok(dailyHtml.includes('aria-controls="daily-' + field + '-suggestions"'));
      assert.ok(dailyHtml.includes('data-pick-contact="' + field + '"'));
      assert.ok(dailyHtml.includes('id="daily-' + field + '-suggestions"'));
    }


    const listPage = await fetch(base + '/list');
    assert.equal(listPage.status, 200);
    const listHtml = await listPage.text();
    assert.match(listHtml, /<main id="checklist"[^>]*hidden>[\s\S]*?id="daily-checklist-list"/);
    assert.doesNotMatch(dailyHtml.match(/<main id="daily"[\s\S]*?<\/main>/)[0], /id="daily-checklist"/);
    const reportDayPage = await fetch(base + '/section-5/day?date=2026-12-18');
    assert.equal(reportDayPage.status, 200);
    assert.match(await reportDayPage.text(), /<main id="report-day"[^>]*hidden>/);
    await request('/api/transfers', { status: 401 });
    await request('/api/contacts', { status: 401 });
    await request('/api/chat/unread', { status: 401 });
    await request('/api/backup/import', { status: 401, data: {} });
    const admin = await request('/api/login', { data: { username: 'admin', password: adminPassword } });
    await request('/api/activity', { cookie: admin.cookie, status: 404 });
    const credentials = { username: 'ledger.user', password: disposable() };
    const account = { ...credentials, name: 'حسابدار نمونه', role: 'admin' };
    await request('/api/users', { cookie: admin.cookie, data: account, status: 201 });
    await request('/api/users', { cookie: admin.cookie, data: account, status: 409 });
    const accountant = await request('/api/login', { data: credentials });
    assert.equal(accountant.body.role, 'accountant');
    const cookie = accountant.cookie;
    const message = { message: 'پیام آزمایشی مدیر', clientId: '82f26840-63aa-4c23-88ab-c73072fbb161' };
    const sent = await request('/api/chat/messages', { cookie: admin.cookie, data: message, status: 201 });
    const retry = await request('/api/chat/messages', { cookie: admin.cookie, data: message, status: 201 });
    assert.equal(retry.body.id, sent.body.id);
    assert.equal((await request('/api/chat/unread', { cookie })).body.unread, 1);
    assert.equal((await request('/api/chat/unread', { cookie: admin.cookie })).body.unread, 0);
    const { body: chatPage } = await request('/api/chat', { cookie });
    assert.equal(chatPage.messages[0].message, message.message);
    assert.equal(chatPage.messages[0].author, 'مدیر سامانه');
    await request('/api/chat/read', { cookie, data: { through: sent.body.id } });
    assert.equal((await request('/api/chat/unread', { cookie })).body.unread, 0);
    const { body: reply } = await request('/api/chat/messages', { cookie, status: 201, data: {
      message: 'پاسخ آزمایشی حسابدار',
      clientId: '82f26840-63aa-4c23-88ab-c73072fbb162',
    } });
    assert.equal((await request('/api/chat/unread', { cookie: admin.cookie })).body.unread, 1);
    await request('/api/chat/read', { cookie: admin.cookie, data: { through: reply.id } });
    await request('/api/chat/read', { cookie: admin.cookie, data: { through: sent.body.id } });
    assert.equal((await request('/api/chat/unread', { cookie: admin.cookie })).body.unread, 0);
    await request('/api/users', { cookie, status: 403 });
    await request('/api/users', { cookie, data: account, status: 403 });
    const { body: contact } = await request('/api/contacts', {
      cookie, data: { name: 'علی کریمی', accountingCode: '۰۳۷۰' }, status: 201,
    });
    await request('/api/contacts', { cookie, data: { name: 'علي كريمي' }, status: 409 });
    const duplicateCode = await request('/api/contacts', {
      cookie, data: { name: 'فرد دیگر', accountingCode: '٠370' }, status: 409,
    });
    assert.match(duplicateCode.body.error, /کد حسابداری/);
    await request('/api/contacts', { cookie, data: { name: 'فرد دیگر', accountingCode: '37A' }, status: 400 });
    const contactPath = '/api/contacts/' + contact.id;
    await request(contactPath, { cookie, method: 'PATCH', data: { name: 'علی ایرانی' } });
    const { body: contacts } = await request('/api/contacts', { cookie: admin.cookie });
    assert.deepEqual(contacts, [{ id: contact.id, name: 'علی ایرانی', accountingCode: '0370' }]);
    await request(contactPath, { cookie, method: 'PATCH', data: { name: 'علی ایرانی', accountingCode: '۳۷۱' } });
    const transfer = { amount: '۸۲۴', sender: 'طرف اول نمونه', recipient: 'طرف دوم نمونه', description: 'اسم حساب نمونه' };
    for (const description of [undefined, null, '', '   ', '\u200c\u200d']) {
      const { body: created } = await request('/api/transfers', { cookie, data: { ...transfer, description }, status: 201 });
      const { body: [saved] } = await request('/api/transfers', { cookie });
      assert.equal(saved.id, created.id);
      assert.equal(saved.description, transfer.recipient);
      await request('/api/transfers/' + created.id, { cookie, method: 'DELETE', data: {} });
    }
    for (const description of [123, 'ش'.repeat(251)]) {
      await request('/api/transfers', { cookie, data: { ...transfer, description }, status: 400 });
    }
    await request('/api/transfers', { cookie, data: { ...transfer, sender: '' }, status: 400 });
    await request('/api/transfers', { cookie, data: { ...transfer, sender: '\u200c' }, status: 400 });
    for (const amount of ['۸۲الف', '4,000', '۱۲۵..۵۰۰', '۰.۰۰۰', '۱.۰۰۰۰۰۰۰۰۰۱']) {
      await request('/api/transfers', { cookie, data: { ...transfer, amount }, status: 400 });
    }
    const { body: { id } } = await request('/api/transfers', { cookie, data: transfer, status: 201 });
    const { body: contactsAfterTransfer } = await request('/api/contacts', { cookie });
    assert.deepEqual(contactsAfterTransfer, [{ id: contact.id, name: 'علی ایرانی', accountingCode: '371' }]);
    const transferPath = '/api/transfers/' + id;
    const receipts = '/api/transfers/' + id + '/receipts';
    const registration = transferPath + '/system-registration';
    await request(registration, { cookie, method: 'PATCH', data: { registered: true }, status: 400 });
    await request(registration, { cookie, method: 'PATCH', data: { registered: 'true' }, status: 400 });

    await request(transferPath, { cookie, method: 'PATCH', data: { ...transfer, description: undefined } });
    assert.equal((await request('/api/transfers', { cookie })).body[0].description, transfer.description);
    await request(transferPath, { cookie, method: 'PATCH', data: { ...transfer, recipient: 'بدهکار تازه', description: '' } });
    assert.equal((await request('/api/transfers', { cookie })).body[0].description, 'بدهکار تازه');
    await request(receipts, { cookie, data: { amount: '۰' }, status: 400 });
    await request(receipts, { cookie, data: { amount: '۵.۲.۱' }, status: 400 });
    await request(receipts, { cookie, data: { amount: '۴۹۹', note: 'فیش اول', trackingCode: '00042' }, status: 201 });
    for (const amount of ['٣٠٠', '25']) await request(receipts, { cookie, data: { amount }, status: 201 });
    await request(transferPath, { cookie, method: 'PATCH', data: { ...transfer, description: 'شرح ویرایش‌شده' } });
    const adminTransferData = {
      ...transfer, recipient: 'گیرنده دوم', amount: '۴۰۰۰',
    };
    const { body: adminTransfer } = await request('/api/transfers', { cookie: admin.cookie, data: adminTransferData, status: 201 });
    await request('/api/transfers/' + adminTransfer.id, {
      cookie, method: 'PATCH', data: { ...adminTransferData, description: 'ویرایش توسط حسابدار' },
    });
    const { body: removable } = await request('/api/transfers', { cookie: admin.cookie, data: adminTransferData, status: 201 });
    await request('/api/transfers/' + removable.id, { cookie, method: 'DELETE', data: {} });
    const { body: transfers } = await request('/api/transfers', { cookie });
    assert.deepEqual(transfers.map(item => item.id), [adminTransfer.id, id]);
    assert.equal(transfers[0].canEdit, true);
    assert.deepEqual((await request(transferPath, { cookie })).body, transfers.find(item => item.id === id));
    await request('/api/transfers/' + removable.id, { cookie, status: 404 });
    await request(transferPath, { status: 401 });

    const receiptId = transfers.find(item => item.id === id).receipts[0].id;
    const fire = { target: 'transfer', id, emoji: 'fire', active: true };
    const heart = { target: 'receipt', id: receiptId, emoji: 'heart', active: true };
    for (const data of [fire, fire]) await request('/api/reactions', { cookie, data });
    assert.equal((await request('/api/transfers', { cookie: admin.cookie })).body.find(row => row.id === id).heart_closed, 1);
    await request(registration, { cookie, method: 'PATCH', data: { registered: true } });
    assert.equal((await request('/api/transfers', { cookie: admin.cookie })).body.find(row => row.id === id).system_registered, 1);
    assert.equal((await request(transferPath, { cookie })).body.system_registered, 1);

    await request('/api/reactions', { cookie, data: heart, status: 400 });
    const transferHeart = { ...fire, emoji: 'heart' };
    await request('/api/reactions', { cookie, data: transferHeart });
    const exportLogin = await request('/api/login', { data: { username: 'admin', password: adminPassword } });
    const backupHtml = '<!doctype html><meta charset="utf-8"><p>بک‌آپ آزمایشی</p>';
    const filename = 'checkbot-backup-today-2026-12-16.html';
    const prepareDownload = headers => fetch(base + '/api/backup/download', {
      method: 'POST',
      headers: { 'Content-Type': 'text/html', 'X-Backup-Filename': filename, ...headers },
      body: backupHtml,
    });
    assert.equal((await prepareDownload()).status, 401);
    assert.equal((await prepareDownload({ Cookie: exportLogin.cookie, 'X-Backup-Filename': 'invalid.html' })).status, 400);
    const prepared = await prepareDownload({ Cookie: exportLogin.cookie });
    assert.equal(prepared.status, 201);
    const { path: downloadPath } = await prepared.json();
    assert.match(downloadPath, /^\/downloads\/backup\/[a-f0-9]{48}$/);
    const metadata = await fetch(base + downloadPath, { method: 'HEAD' });
    assert.equal(metadata.status, 200);
    assert.equal(metadata.headers.get('content-disposition'), `attachment; filename="${filename}"`);
    assert.equal(metadata.headers.get('access-control-allow-origin'), 'https://web.telegram.org');
    const attachment = await fetch(base + downloadPath);
    assert.equal(attachment.headers.get('content-type'), 'application/octet-stream');
    assert.equal(attachment.headers.get('cache-control'), 'no-store');
    assert.equal(await attachment.text(), backupHtml);
    await request('/api/logout', { cookie: exportLogin.cookie, data: {} });
    assert.equal((await fetch(base + downloadPath)).status, 401);

    const { body: existingFollowup } = await request('/api/follow-ups', {
      cookie, data: { transferId: id, note: 'دلیل قبلی' },
    });
    const existingFollowupPath = '/api/follow-ups/' + existingFollowup.id;
    await request(existingFollowupPath, { cookie, method: 'PATCH', data: { result: 'نتیجه قبلی' } });
    const { body: beforeMigration } = await request('/api/follow-ups', { cookie });
    await stop();
    const legacy = new DatabaseSync(join(folder, 'test.sqlite'));
    try {
      legacy.exec(`
        PRAGMA user_version = 0;
        ALTER TABLE transfer_followups RENAME TO followups_new;
        CREATE TABLE transfer_followups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          transfer_id INTEGER NOT NULL UNIQUE REFERENCES transfers(id),
          note TEXT NOT NULL CHECK(length(note) <= 500),
          result TEXT CHECK(result IS NULL OR length(trim(result)) BETWEEN 1 AND 500),
          pending INTEGER NOT NULL DEFAULT 1 CHECK(pending IN (0, 1) AND (pending = 1 OR result IS NOT NULL)),
          added_at TEXT
        );
        INSERT INTO transfer_followups SELECT * FROM followups_new;
        DROP TABLE followups_new;
      `);
    } finally {
      legacy.close();
    }
    await start();
    assert.deepEqual((await request('/api/follow-ups', { cookie })).body, beforeMigration);
    await request(existingFollowupPath, { cookie, method: 'PATCH', data: { reopen: true } });
    await request(existingFollowupPath, { cookie, method: 'PATCH', data: { result: '  ' } });
    const { body: [completed] } = await request('/api/follow-ups', { cookie });
    assert.equal(completed.transfer.followup_pending, 0);
    assert.equal(completed.result, null);
    assert.equal(completed.note, 'دلیل قبلی');
    await request('/api/follow-ups', { cookie, data: { transferId: adminTransfer.id, note: 123 }, status: 400 });
    const { body: blankFollowup } = await request('/api/follow-ups', {
      cookie, data: { transferId: adminTransfer.id },
    });
    const blankPath = '/api/follow-ups/' + blankFollowup.id;
    let { body: entries } = await request('/api/follow-ups', { cookie });
    let blank = entries.find(entry => entry.id === blankFollowup.id);
    assert.equal(blank.note, '');
    assert.equal(blank.transfer.followup_pending, 1);
    await request(blankPath, { cookie, method: 'PATCH', data: { result: 123 }, status: 400 });
    await request(blankPath, { cookie, method: 'PATCH', data: { result: '' } });
    await stop();
    await start();
    ({ body: entries } = await request('/api/follow-ups', { cookie }));
    blank = entries.find(entry => entry.id === blankFollowup.id);
    assert.equal(blank.result, null);
    assert.equal(blank.transfer.followup_pending, 0);
    await request(blankPath, { cookie, method: 'PATCH', data: { reopen: true } });
    ({ body: entries } = await request('/api/follow-ups', { cookie }));
    assert.equal(entries.find(entry => entry.id === blankFollowup.id).transfer.followup_pending, 1);
    await request(blankPath, { cookie, method: 'DELETE', data: {} });
    await request(existingFollowupPath, { cookie, method: 'DELETE', data: {} });
    const { body: persistedChat } = await request('/api/chat?after=' + sent.body.id, { cookie: admin.cookie });
    assert.deepEqual(persistedChat.messages.map(item => item.id), [reply.id]);
    assert.equal(persistedChat.unread, 0);
    const { body: savedContacts } = await request('/api/contacts', { cookie });
    assert.deepEqual(savedContacts, [{ id: contact.id, name: 'علی ایرانی', accountingCode: '371' }]);
    await request(contactPath, { cookie, method: 'DELETE', data: {} });
    const { body: remainingContacts } = await request('/api/contacts', { cookie });
    assert.deepEqual(remainingContacts, []);
    const { body: [second, first] } = await request('/api/transfers', { cookie: admin.cookie });
    assert.equal(second.recipient, 'گیرنده دوم');
    assert.equal(second.amount, '4000000000000');
    assert.equal(second.description, 'ویرایش توسط حسابدار');
    assert.equal(first.description, 'شرح ویرایش‌شده');
    assert.equal(first.recipient, 'طرف دوم نمونه');
    assert.equal(first.receipts.length, 3);
    assert.equal(first.receipts[0].note, 'فیش اول');
    assert.equal(first.receipts[1].note, '');
    assert.equal(first.receipts[0].tracking_code, '00042');
    assert.equal(first.receipts[1].tracking_code, '');
    assert.deepEqual(first.reactions, ['fire']);
    assert.equal(first.system_registered, 1);
    assert.deepEqual(first.receipts.map(row => row.system_registered), [1, 1, 1]);
    assert.equal(first.heart_closed, 1);
    assert.equal(first.receipts[0].reactions, undefined);
    const { body: [, reacted] } = await request('/api/transfers', { cookie });
    assert.deepEqual(reacted.reactions, ['fire']);
    assert.equal(reacted.heart_closed, 1);
    await request('/api/reactions', { cookie: admin.cookie, data: { ...transferHeart, active: false } });
    await request('/api/reactions', { cookie, data: { ...fire, active: false } });
    const { body: [, unreacted] } = await request('/api/transfers', { cookie });
    assert.deepEqual(unreacted.reactions, []);
    assert.equal(unreacted.heart_closed, 0);
    assert.equal(unreacted.system_registered, 1);
    await request(registration, { cookie, method: 'PATCH', data: { registered: false } });
    assert.equal((await request('/api/transfers', { cookie })).body.find(row => row.id === id).system_registered, 0);
    await request(registration, { cookie, method: 'PATCH', data: { registered: true } });

    await request(receipts, { cookie: admin.cookie, data: { amount: '۱' }, status: 201 });
    const { body: [, withAdminReceipt] } = await request('/api/transfers', { cookie });
    assert.equal(withAdminReceipt.system_registered, 0);
    assert.deepEqual(withAdminReceipt.receipts.map(row => row.system_registered), [1, 1, 1, 0]);
    await request(registration, { cookie, method: 'PATCH', data: {
      registered: true, receiptIds: withAdminReceipt.receipts.slice(0, -1).map(row => row.id),
    }, status: 409 });
    assert.equal((await request(transferPath, { cookie })).body.system_registered, 0);

    assert.deepEqual((await request(transferPath, { cookie })).body, withAdminReceipt);
    const allReceiptIds = withAdminReceipt.receipts.map(row => row.id);
    // Moving the checkpoint backwards and forwards marks precisely the prefix.
    await request(registration, { cookie, method: 'PATCH', data: {
      registered: true, throughReceiptId: allReceiptIds[0], receiptIds: allReceiptIds,
    } });
    let moved = (await request(transferPath, { cookie })).body;
    assert.equal(moved.system_registered, 0);
    assert.deepEqual(moved.receipts.map(row => row.system_registered), [1, 0, 0, 0]);
    await request(registration, { cookie, method: 'PATCH', data: {
      registered: true, throughReceiptId: allReceiptIds[2], receiptIds: allReceiptIds,
    } });
    moved = (await request(transferPath, { cookie })).body;
    assert.deepEqual(moved.receipts.map(row => row.system_registered), [1, 1, 1, 0]);
    await request(registration, { cookie, method: 'PATCH', data: {
      registered: true, throughReceiptId: 999999, receiptIds: allReceiptIds,
    }, status: 400 });
    await request(registration, { cookie, method: 'PATCH', data: {
      registered: false, throughReceiptId: null, receiptIds: allReceiptIds,
    } });
    assert.deepEqual((await request(transferPath, { cookie })).body.receipts.map(row => row.system_registered), [0, 0, 0, 0]);
    await request(registration, { cookie, method: 'PATCH', data: {
      registered: true, throughReceiptId: allReceiptIds.at(-1), receiptIds: allReceiptIds,
    } });
    assert.deepEqual((await request(transferPath, { cookie })).body.receipts.map(row => row.system_registered), [1, 1, 1, 1]);
    assert.equal((await request(transferPath, { cookie })).body.system_registered, 1);
    const adminReceiptPath = '/api/receipts/' + withAdminReceipt.receipts.at(-1).id;
    assert.equal(withAdminReceipt.receipts.at(-1).canEdit, true);
    await request(adminReceiptPath, { cookie, method: 'PATCH', data: { amount: '۲' } });
    await request(adminReceiptPath, { cookie, method: 'PATCH', data: { amount: '۲' } });
    const { body: [, withEditedAdminReceipt] } = await request('/api/transfers', { cookie });
    assert.equal(withEditedAdminReceipt.receipts.at(-1).amount, '2000000000');
    assert.equal(withEditedAdminReceipt.system_registered, 0);
    assert.deepEqual(withEditedAdminReceipt.receipts.map(row => row.system_registered), [1, 1, 1, 0]);
    await request(registration, { cookie, method: 'PATCH', data: { registered: true } });
    const receiptPath = '/api/receipts/' + receiptId;
    await request(receiptPath, { cookie, method: 'PATCH', data: { amount: '۵۰۱' } });
    assert.deepEqual((await request(transferPath, { cookie })).body.receipts.map(row => row.system_registered), [0, 0, 0, 0]);
    await request(registration, { cookie, method: 'PATCH', data: { registered: true } });
    await request(adminReceiptPath, { cookie, method: 'DELETE', data: {} });
    const { body: [, updated] } = await request('/api/transfers', { cookie });
    assert.equal(updated.receipts[0].amount, '501000000000');
    assert.equal(updated.receipts[0].note, 'فیش اول');
    assert.equal(updated.receipts[0].tracking_code, '00042');
    assert.equal(updated.receipts.length, 3);
    assert.equal(updated.system_registered, 0);
    await request(receiptPath, { cookie, method: 'PATCH', data: { trackingCode: 'AB-003' } });
    const { body: [, withNewTrackingCode] } = await request('/api/transfers', { cookie });
    assert.equal(withNewTrackingCode.receipts[0].tracking_code, 'AB-003');
    assert.equal(withNewTrackingCode.receipts[0].amount, '501000000000');
    await request(receiptPath, { cookie, method: 'PATCH', data: { trackingCode: '' } });
    const { body: [, withoutTrackingCode] } = await request('/api/transfers', { cookie });
    assert.equal(withoutTrackingCode.receipts[0].tracking_code, '');
    await request(receiptPath, { cookie, method: 'DELETE', data: {} });
    await request(receiptPath, { cookie, method: 'PATCH', data: { amount: '۲' }, status: 404 });
    const { body: [, afterReceiptDelete] } = await request('/api/transfers', { cookie });
    assert.equal(afterReceiptDelete.receipts.length, 2);
    assert.equal(BigInt(first.amount) - first.receipts.reduce((sum, item) => sum + BigInt(item.amount), 0n), 0n);
    await request(transferPath, { cookie, method: 'DELETE', data: {} });
    await request('/api/reactions', { cookie, data: fire, status: 404 });
    await request(receipts, { cookie, data: { amount: '۱' }, status: 404 });
    await request(transferPath, { cookie, method: 'PATCH', data: transfer, status: 404 });
    const { body: remaining } = await request('/api/transfers', { cookie: admin.cookie });
    assert.deepEqual(remaining.map(item => item.id), [adminTransfer.id]);
    const secondSession = await request('/api/login', { data: credentials });
    await request('/api/logout', { cookie: secondSession.cookie, data: {} });
    await request('/api/me', { cookie: secondSession.cookie, status: 401 });

    const userPath = '/api/users/' + accountant.body.id;
    const editedAccount = { username: 'ledger.updated', name: 'حسابدار ویرایش‌شده' };
    await request(userPath, { cookie, method: 'PATCH', data: editedAccount, status: 403 });
    await request(userPath + '/password', { cookie, data: credentials, status: 403 });
    await request(userPath, { cookie, method: 'DELETE', data: {}, status: 403 });
    await request('/api/users/' + admin.body.id, { cookie: admin.cookie, method: 'DELETE', data: {}, status: 404 });
    await request(userPath, { cookie: admin.cookie, method: 'PATCH', data: { ...editedAccount, username: 'admin' }, status: 409 });
    await request(userPath, { cookie: admin.cookie, method: 'PATCH', data: editedAccount });
    assert.equal((await request('/api/me', { cookie })).body.name, editedAccount.name);
    const historical = await request('/api/transfers', {
      cookie, data: { ...transfer, amount: '۱۲۵.۵۰۰' }, status: 201,
    });
    const historicalPath = '/api/transfers/' + historical.body.id;
    const { body: fractionalReceipt } = await request(historicalPath + '/receipts', {
      cookie, data: { amount: '٠٫٠٠٠٠٠٠٠٠١' }, status: 201,
    });
    const { body: [fractionalTransfer] } = await request('/api/transfers', { cookie });
    assert.equal(fractionalTransfer.amount, '125500000000');
    assert.equal(fractionalTransfer.receipts[0].amount, '1');
    await request(historicalPath, { cookie, method: 'PATCH', data: { ...transfer, amount: '١٢٦٫٥٠٠' } });
    await request('/api/receipts/' + fractionalReceipt.id, { cookie, method: 'PATCH', data: { amount: '125.500' } });
    const newPassword = disposable();
    await request(userPath + '/password', { cookie: admin.cookie, data: {}, status: 400 });
    await request(userPath + '/password', { cookie: admin.cookie, data: { password: newPassword } });
    await request('/api/me', { cookie, status: 401 });
    await request('/api/login', { data: { username: editedAccount.username, password: credentials.password }, status: 401 });
    const newSession = await request('/api/login', { data: { username: editedAccount.username, password: newPassword } });
    await request(userPath, { cookie: admin.cookie, method: 'DELETE', data: {} });
    await request('/api/me', { cookie: newSession.cookie, status: 401 });
    await request('/api/login', { data: { username: editedAccount.username, password: newPassword }, status: 401 });
    const { body: activeUsers } = await request('/api/users', { cookie: admin.cookie });
    assert.deepEqual(activeUsers.map(item => item.id), [admin.body.id]);
    const { body: ledgerAfterAccountDelete } = await request('/api/transfers', { cookie: admin.cookie });
    const retained = ledgerAfterAccountDelete.find(item => item.id === historical.body.id);
    assert.equal(retained.author, editedAccount.name);
    assert.equal(retained.amount, '126500000000');
    assert.equal(retained.receipts.length, 1);
    assert.equal(retained.receipts[0].amount, '125500000000');
    const replacementPassword = disposable();
    const replacementAccount = { username: editedAccount.username, name: 'حسابدار جدید', password: replacementPassword };
    await request('/api/users', { cookie: admin.cookie, data: replacementAccount, status: 201 });
    await request('/api/users', { cookie: admin.cookie, data: replacementAccount, status: 409 });
    const replacementSession = await request('/api/login', { data: replacementAccount });
    assert.notEqual(replacementSession.body.id, accountant.body.id);
    await request('/api/login', { data: { username: editedAccount.username, password: newPassword }, status: 401 });
    await request('/api/me', { cookie: newSession.cookie, status: 401 });
    const afterReuse = (await request(historicalPath, { cookie: replacementSession.cookie })).body;
    assert.equal(afterReuse.author, editedAccount.name);
    assert.equal(afterReuse.receipts[0].author, editedAccount.name);

    const archive = {
      version: 1,
      transfers: [{
        id: retained.id, key: retained.backup_key, amount: retained.amount, created: retained.created,
        sender: retained.sender, recipient: retained.recipient, description: retained.description,
        author: retained.author, baabroo: retained.baabroo, heartClosed: retained.heart_closed,
        receipts: retained.receipts.map(item => ({
          id: item.id, key: item.backup_key, amount: item.amount, created: item.created,
          author: item.author, note: item.note, trackingCode: item.tracking_code,
        })),
      }],
    };
    const importArchive = (data, status = 200) => request('/api/backup/import', { cookie: admin.cookie, data, status });
    assert.deepEqual((await importArchive(archive)).body, {
      transfers: { added: 0, restored: 0, existing: 1 },
      receipts: { added: 0, restored: 0, existing: 1 },
    });
    const original = archive.transfers[0];
    const originalReceipt = original.receipts[0];
    await request('/api/receipts/' + originalReceipt.id, { cookie: admin.cookie, method: 'DELETE', data: {} });
    assert.equal((await importArchive(archive)).body.receipts.restored, 1);
    await request('/api/transfers/' + original.id, { cookie: admin.cookie, method: 'DELETE', data: {} });
    assert.equal((await importArchive(archive)).body.transfers.restored, 1);
    const secondSource = {
      ...original, id: 9876, key: 'a'.repeat(32), sender: 'طرف جدید', systemRegistered: 1,
      receipts: [{ ...originalReceipt, id: 8765, key: 'b'.repeat(32), trackingCode: '00007' }],
    };
    assert.deepEqual((await importArchive({ version: 1, transfers: [secondSource] })).body, {
      transfers: { added: 1, restored: 0, existing: 0 },
      receipts: { added: 1, restored: 0, existing: 0 },
    });
    const repeated = await importArchive({ version: 1, transfers: [secondSource] });
    assert.equal(repeated.body.transfers.existing, 1);
    assert.equal(repeated.body.receipts.existing, 1);
    const mislinked = { ...secondSource, id: 9999, key: 'c'.repeat(32), receipts: [originalReceipt] };
    await importArchive({ version: 1, transfers: [mislinked] }, 400);
    const { body: restoredLedger } = await request('/api/transfers', { cookie: admin.cookie });
    assert.equal(restoredLedger.length, ledgerAfterAccountDelete.length + 1);
    const loaded = restoredLedger.find(item => item.backup_key === secondSource.key);
    assert.equal(loaded.author, retained.author);
    assert.equal(loaded.system_registered, 1);
    assert.equal(loaded.receipts[0].system_registered, 1);
    assert.equal(loaded.amount, retained.amount);
    assert.equal(loaded.receipts[0].amount, retained.receipts[0].amount);
    assert.equal(loaded.receipts[0].tracking_code, '00007');
    assert.equal(loaded.created, secondSource.created);
    const { body: oldFormat } = await importArchive({ version: 0, transfers: [original] });
    assert.equal(oldFormat.transfers.existing, 1);
    assert.equal(oldFormat.receipts.existing, 1);
    const partialSource = { ...original, id: 9877, key: 'd'.repeat(32), systemRegistered: 0,
      receipts: [
        { ...originalReceipt, id: 8766, key: 'e'.repeat(32), systemRegistered: 1 },
        { ...originalReceipt, id: 8767, key: 'f'.repeat(32), systemRegistered: 0 },
      ],
    };
    await importArchive({ version: 1, transfers: [partialSource] });
    const partial = (await request('/api/transfers', { cookie: admin.cookie })).body.find(row => row.backup_key === partialSource.key);
    assert.equal(partial.system_registered, 0);
    assert.deepEqual(partial.receipts.map(row => row.system_registered), [1, 0]);
    const partialPath = '/api/transfers/' + partial.id;
    await request(partialPath + '/receipts', { cookie: admin.cookie, data: { amount: '۱' }, status: 201 });
    const extra = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.equal(extra.system_registered, 0);
    assert.deepEqual(extra.receipts.map(row => row.system_registered), [1, 0, 0]);
    await request(partialPath + '/system-registration', { cookie: admin.cookie, method: 'PATCH', data: {
      registered: true, throughReceiptId: extra.receipts.at(-1).id, receiptIds: extra.receipts.map(row => row.id),
    } });
    const allRegistered = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.equal(allRegistered.system_registered, 1);
    assert.deepEqual(allRegistered.receipts.map(row => row.system_registered), [1, 1, 1]);
    assert.deepEqual(allRegistered.receipts.map(row => row.registration_checkpoint), [1, 0, 1]);
    // Re-registering after another receipt must add a marker, not erase the old ones.
    const checkpointExtra = (await request(partialPath + '/receipts', {
      cookie: admin.cookie, data: { amount: '۳' }, status: 201,
    })).body;
    const pendingCheckpoint = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.deepEqual(pendingCheckpoint.receipts.map(row => row.registration_checkpoint), [1, 0, 1, 0]);
    assert.equal(pendingCheckpoint.system_registered, 0);
    const checkpointIds = pendingCheckpoint.receipts.map(row => row.id);
    await request(partialPath + '/system-registration', { cookie: admin.cookie, method: 'PATCH', data: {
      registered: true, throughReceiptId: checkpointExtra.id, receiptIds: checkpointIds,
    } });
    const multipleCheckpoints = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.equal(multipleCheckpoints.system_registered, 1);
    assert.deepEqual(multipleCheckpoints.receipts.map(row => row.registration_checkpoint), [1, 0, 1, 1]);
    await stop();
    await start();
    const persistedCheckpoints = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.deepEqual(persistedCheckpoints.receipts.map(row => row.registration_checkpoint), [1, 0, 1, 1]);

    // Move an earlier marker without undoing later registrations.
    const moveResult = (await request(partialPath + '/system-registration', { cookie: admin.cookie, method: 'PATCH', data: {
      registered: true, throughReceiptId: checkpointIds[1], receiptIds: checkpointIds, moveCheckpointId: checkpointIds[0],
    } })).body;
    const movedCheckpoint = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.deepEqual(moveResult.transfer, movedCheckpoint, 'PATCH returns authoritative transfer without a second request');
    assert.equal(moveResult.registered, true);
    assert.deepEqual(movedCheckpoint.receipts.map(row => row.registration_checkpoint), [0, 1, 1, 1]);
    assert.deepEqual(movedCheckpoint.receipts.map(row => row.system_registered), [1, 1, 1, 1]);
    // Removing the newest marker preserves the preceding checkpoint and its receipts.
    const deleteResult = (await request(partialPath + '/system-registration', { cookie: admin.cookie, method: 'PATCH', data: {
      registered: false, receiptIds: checkpointIds, removeCheckpointId: checkpointIds[3],
    } })).body;
    const removedNewest = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.deepEqual(deleteResult.transfer, removedNewest);
    assert.equal(deleteResult.registered, false);
    assert.equal(removedNewest.system_registered, 0);
    assert.deepEqual(removedNewest.receipts.map(row => row.registration_checkpoint), [0, 1, 1, 0]);
    assert.deepEqual(removedNewest.receipts.map(row => row.system_registered), [1, 1, 1, 0]);
    await request(partialPath + '/system-registration', { cookie: admin.cookie, method: 'PATCH', data: {
      registered: true, throughReceiptId: checkpointIds[3], receiptIds: checkpointIds,
    } });
    // Undo only the last stage, then remove the pending receipt to keep the original batch test.
    await request(partialPath + '/system-registration', { cookie: admin.cookie, method: 'PATCH', data: {
      registered: true, throughReceiptId: checkpointIds[2], receiptIds: checkpointIds,
    } });
    const undoneCheckpoint = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.deepEqual(undoneCheckpoint.receipts.map(row => row.registration_checkpoint), [0, 1, 1, 0]);
    // Delete a historical checkpoint without losing the later registered stage.
    const removeCheckpoint = (id, status = 200, receiptIds = checkpointIds) =>
      request(partialPath + '/system-registration', { cookie: admin.cookie, method: 'PATCH',
        data: { registered: false, receiptIds, removeCheckpointId: id }, status });
    await removeCheckpoint(checkpointIds[1], 409, checkpointIds.slice(0, -1));
    await removeCheckpoint(checkpointIds[1]);
    const removedEarlier = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.deepEqual(removedEarlier.receipts.map(row => row.registration_checkpoint), [0, 0, 1, 0]);
    assert.deepEqual(removedEarlier.receipts.map(row => row.system_registered), [1, 1, 1, 0]);
    await removeCheckpoint(checkpointIds[1], 409);
    await removeCheckpoint(checkpointIds[2]);
    const noMarkers = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.deepEqual(noMarkers.receipts.map(row => row.id), checkpointIds);
    assert.deepEqual(noMarkers.receipts.map(row => row.registration_checkpoint), [0, 0, 0, 0]);
    assert.deepEqual(noMarkers.receipts.map(row => row.system_registered), [0, 0, 0, 0]);
    assert.equal(noMarkers.system_registered, 0);
    await request(partialPath + '/system-registration', { cookie: admin.cookie, method: 'PATCH', data: {
      registered: true, throughReceiptId: checkpointIds[2], receiptIds: checkpointIds,
    } });
    await request('/api/receipts/' + checkpointExtra.id, { cookie: admin.cookie, method: 'DELETE', data: {} });


    // A new receipt leaves the old checkpoint intact; batch deletion of
    // selected receipts is atomic and invalidates from the first registered deletion.
    const extraReceipt = (await request(partialPath + '/receipts', {
      cookie: admin.cookie, data: { amount: '۲' }, status: 201,
    })).body;
    const beforeBatch = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.deepEqual(beforeBatch.receipts.map(row => row.system_registered), [1, 1, 1, 0]);
    assert.equal(beforeBatch.system_registered, 0);
    const batch = partialPath + '/receipts/delete';
    const ids = beforeBatch.receipts.map(row => row.id);
    assert.equal(ids.at(-1), extraReceipt.id);
    await request(batch, { cookie: admin.cookie, data: { receiptIds: [ids[1], 999999999] }, status: 409 });
    await request(batch, { cookie: admin.cookie, data: { receiptIds: [ids[1], originalReceipt.id] }, status: 409 });
    await request(batch, { cookie: admin.cookie, data: { receiptIds: [ids[1], ids[1]] }, status: 400 });
    assert.deepEqual((await request(partialPath, { cookie: admin.cookie })).body.receipts.map(row => row.id), ids);
    const batchResult = await request(batch, { cookie: admin.cookie, data: { receiptIds: [ids[1], ids[3]] } });
    assert.equal(batchResult.body.deleted, 2);
    const afterBatch = (await request(partialPath, { cookie: admin.cookie })).body;
    assert.deepEqual(afterBatch.receipts.map(row => row.id), [ids[0], ids[2]]);
    assert.deepEqual(afterBatch.receipts.map(row => row.system_registered), [1, 0]);
    assert.deepEqual(afterBatch.receipts.map(row => row.registration_checkpoint), [1, 0]);
    assert.equal(afterBatch.system_registered, 0);
    await request(batch, { cookie: admin.cookie, data: { receiptIds: [ids[0], ids[1]] }, status: 409 });
    assert.deepEqual((await request(partialPath, { cookie: admin.cookie })).body.receipts.map(row => row.id), [ids[0], ids[2]]);
    await request(batch, { cookie: admin.cookie, data: { receiptIds: [ids[0], ids[2]] } });
    assert.equal((await request(partialPath, { cookie: admin.cookie })).body.receipts.length, 0);

    await importArchive({ version: 1, transfers: [{ ...partialSource, key: '0'.repeat(32), systemRegistered: 1 }] }, 400);
    const { body: changes } = await request('/api/recent-changes', { cookie: admin.cookie });
    assert.ok(changes.length <= 100);
    assert.deepEqual(changes.map(row => row.id), changes.map(row => row.id).sort((a,b) => b-a));
    for (const action of ['transfer-deleted', 'receipt-deleted', 'receipts-deleted']) {
      assert.ok(changes.some(row => row.action === action), 'missing history action: ' + action);
    }
    assert.ok(changes.every(row => ['transfer-deleted', 'receipt-deleted', 'receipts-deleted', 'overpayment', 'fire-shortage'].includes(row.action)));
    const lastBatch = changes.find(row => row.action === 'receipts-deleted');
    assert.equal(lastBatch.detail, '2 فیش');
    await request('/api/recent-changes', { status: 401 });


  } finally {
    await stop();
    await rm(folder, { recursive: true, force: true });
  }
});
