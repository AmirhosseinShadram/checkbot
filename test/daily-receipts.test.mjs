import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailyReceipts, tomanAmount } from '../public/daily-receipts.js';

test('daily total counts only receipts registered on the Tehran date, regardless of transfer date', () => {
  const transfer = (id, created, receipts, sender = 'علی') => ({
    id, created, receipts, sender, description: 'حساب یک', recipient: 'رضا', amount: '999999999999999999',
  });
  const receipt = (id, created, amount) => ({ id, created, amount });
  // Midnight in Tehran on 18 Dec is 20:30 UTC on 17 Dec.
  const before = receipt(1, '2026-12-17T20:29:59.999Z', '1000000000');
  const start = receipt(2, '2026-12-17T20:30:00.000Z', '2500000000');
  const later = receipt(3, '2026-12-18T10:00:00.000Z', '3000000001');
  const end = receipt(4, '2026-12-18T20:29:59.999Z', '7000000000000000000');
  const tomorrow = receipt(5, '2026-12-18T20:30:00.000Z', '8000000000');
  const old = transfer(10, '2026-12-15T12:00:00.000Z', [later, start, before, tomorrow]);
  const today = transfer(11, '2026-12-18T11:00:00.000Z', [end]);
  const noReceipts = transfer(12, '2026-12-18T12:00:00.000Z', []);
  const otherParty = transfer(13, '2026-12-18T13:00:00.000Z', [later], 'حسن');
  const data = [today, noReceipts, otherParty, old];
  const result = dailyReceipts(data, 'sender', 'علی', '2026-12-18');
  assert.equal(result.total, 7000000005500000001n);
  assert.equal(result.count, 3);
  assert.deepEqual(result.rows.map(row => row.transfer.id), [10, 10, 11]);
  assert.deepEqual(result.rows.map(row => row.receipt.id), [2, 3, 4]);
  assert.equal(dailyReceipts(data, 'description', 'حساب', '2026-12-18').count, 4);
  assert.equal(dailyReceipts(data, 'recipient', 'رضا', '2026-12-18').count, 4);
  assert.deepEqual(dailyReceipts(data, 'sender', 'نام ناموجود', '2026-12-18'), { rows: [], total: 0n, count: 0 });
  assert.equal(dailyReceipts(data, 'sender', 'علی', '2026-12-17').total, 1000000000n);
  assert.equal(dailyReceipts(data, 'sender', 'علی', '2026-12-19').total, 8000000000n);
});

test('a contact selected from the list matches the exact normalized name, while manual typing remains partial', () => {
  const created = '2026-12-18T10:00:00.000Z';
  const entries = [
    { id: 1, created, sender: 'علي كريمي', receipts: [{ id: 1, created, amount: '1000000000' }] },
    { id: 2, created, sender: 'علی کریمی پور', receipts: [{ id: 2, created, amount: '2000000000' }] },
  ];
  assert.equal(dailyReceipts(entries, 'sender', 'علی کریمی', '2026-12-18').total, 3000000000n);
  assert.equal(dailyReceipts(entries, 'sender', 'علی کریمی', '2026-12-18', { exact: true }).total, 1000000000n);
});


test('receipts are sorted individually across different transfers with stable id tie breaks', () => {
  const receipt = (id, hour) => ({ id, created: '2026-12-18T' + hour + ':00:00.000Z', amount: '1000000000' });
  const result = dailyReceipts([
    { id: 1, sender: 'علی', receipts: [receipt(12, '12'), receipt(10, '09')] },
    { id: 2, sender: 'علی', receipts: [receipt(11, '10'), receipt(13, '12')] },
  ], 'sender', 'علی', '2026-12-18');
  assert.deepEqual(result.rows.map(row => row.receipt.id), [10, 11, 12, 13]);
  assert.deepEqual(result.rows.map(row => row.transfer.id), [1, 2, 1, 2]);
  assert.equal(result.total, 4000000000n);
});

test('full toman display and clipboard value preserve exact large and fractional amounts', () => {
  assert.equal(tomanAmount(850000000000n), '۸۵۰٬۰۰۰٬۰۰۰');
  assert.equal(tomanAmount(850000000000n, { localized: false }), '850000000');
  assert.equal(tomanAmount(7000000005500000001n, { localized: false }), '7000000005500000.001');
  assert.equal(tomanAmount(3000000001n), '۳٬۰۰۰٬۰۰۰٫۰۰۱');
  assert.equal(tomanAmount(-1001n, { localized: false }), '-1.001');
  assert.equal(tomanAmount(0n), '۰');
});
