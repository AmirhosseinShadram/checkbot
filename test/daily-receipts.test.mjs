import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailyReceipts } from '../public/daily-receipts.js';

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
  assert.deepEqual(result.groups.map(group => group.transfer.id), [10, 11]);
  assert.deepEqual(result.groups[0].receipts.map(row => row.id), [2, 3]);
  assert.equal(result.groups[0].subtotal, 5500000001n);
  assert.equal(dailyReceipts(data, 'description', 'حساب', '2026-12-18').count, 4);
  assert.equal(dailyReceipts(data, 'recipient', 'رضا', '2026-12-18').count, 4);
  assert.deepEqual(dailyReceipts(data, 'sender', 'نام ناموجود', '2026-12-18'), { groups: [], total: 0n, count: 0 });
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
