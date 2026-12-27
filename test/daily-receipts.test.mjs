import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailyReceipts, tomanAmount, dailyReceiptExpression } from '../public/daily-receipts.js';

const day = '2026-12-18';
const filter = (field, query, exact = false) => ({ field, query, exact });
const single = (entries, field, query, date = day, exact = false) =>
  dailyReceipts(entries, [filter(field, query, exact)], date);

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
  const [result] = single(data, 'sender', 'علی');
  assert.equal(result.total, 7000000005500000001n);
  assert.equal(result.count, 3);
  assert.deepEqual(result.rows.map(row => row.transfer.id), [10, 10, 11]);
  assert.deepEqual(result.rows.map(row => row.receipt.id), [2, 3, 4]);
  assert.equal(single(data, 'description', 'حساب')[0].count, 4);
  assert.equal(single(data, 'recipient', 'رضا')[0].count, 4);
  assert.deepEqual(single(data, 'sender', 'نام ناموجود'), []);
  assert.equal(single(data, 'sender', 'علی', '2026-12-17')[0].total, 1000000000n);
  assert.equal(single(data, 'sender', 'علی', '2026-12-19')[0].total, 8000000000n);
});

test('a contact selected from the list matches the exact normalized name, while manual typing remains partial', () => {
  const created = '2026-12-18T10:00:00.000Z';
  const entries = [
    { id: 1, created, amount: '1000000000', sender: 'علي كريمي', receipts: [{ id: 1, created, amount: '1000000000' }] },
    { id: 2, created, amount: '2000000000', sender: 'علی کریمی پور', receipts: [{ id: 2, created, amount: '2000000000' }] },
  ];
  const groups = single(entries, 'sender', 'علی کریمی');
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map(group => [group.names.sender, group.total]), [
    ['علي كريمي', 1000000000n], ['علی کریمی پور', 2000000000n],
  ]);
  assert.equal(single(entries, 'sender', 'علی کریمی', day, true)[0].total, 1000000000n);
});


test('receipts are sorted individually across different transfers with stable id tie breaks', () => {
  const receipt = (id, hour) => ({ id, created: '2026-12-18T' + hour + ':00:00.000Z', amount: '1000000000' });
  const [result] = single([
    { id: 1, sender: 'علی', amount: '2000000000', receipts: [receipt(12, '12'), receipt(10, '09')] },
    { id: 2, sender: 'علی', amount: '2000000000', receipts: [receipt(11, '10'), receipt(13, '12')] },
  ], 'sender', 'علی');
  assert.deepEqual(result.rows.map(row => row.receipt.id), [10, 11, 12, 13]);
  assert.deepEqual(result.rows.map(row => row.transfer.id), [1, 2, 1, 2]);
  assert.equal(result.total, 4000000000n);
});

test('full toman display and clipboard value preserve exact large and fractional amounts', () => {
  assert.equal(tomanAmount(850000000000n), '۸۵۰٬۰۰۰٬۰۰۰');
  assert.equal(tomanAmount(850000000001n, { grouped: false }), '۸۵۰۰۰۰۰۰۰٫۰۰۱');
  assert.equal(tomanAmount(850000000000n, { localized: false }), '850000000');
  assert.equal(tomanAmount(7000000005500000001n, { localized: false }), '7000000005500000.001');
  assert.equal(tomanAmount(3000000001n), '۳٬۰۰۰٬۰۰۰٫۰۰۱');
  assert.equal(tomanAmount(-1001n, { localized: false }), '-1.001');
  assert.equal(tomanAmount(0n), '۰');
});


test('combined sender and recipient filters select the correct direction and split similar full names', () => {
  const created = '2026-12-18T10:00:00.000Z';
  const entries = [
    ['رضا', 'علی', 'حساب الف', '1000000000'],
    ['رضا', 'علی', 'حساب ب', '2000000000'],
    ['رضا', 'علی پور', 'حساب الف', '3000000000'],
    ['رضا پور', 'علی', 'حساب الف', '4000000000'],
    ['علی', 'رضا', 'حساب الف', '5000000000'],
    ['رضا', 'حسن', 'حساب الف', '6000000000'],
    ['حسن', 'علی', 'حساب الف', '7000000000'],
  ].map(([sender, recipient, description, amount], id) => ({
    id, sender, recipient, description, amount, receipts: [{ id, created, amount }],
  }));
  const partial = dailyReceipts(entries, [filter('sender', 'رضا'), filter('recipient', 'علی')], day);
  assert.equal(partial.length, 3);
  assert.deepEqual(partial.map(g => [g.names.sender, g.names.recipient, g.total]), [
    ['رضا', 'علی', 3000000000n],
    ['رضا', 'علی پور', 3000000000n],
    ['رضا پور', 'علی', 4000000000n],
  ]);
  const exact = [filter('sender', 'رضا', true), filter('recipient', 'علی', true)];
  const groups = dailyReceipts(entries, exact, day);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].total, 3000000000n);
  assert.equal(groups[0].count, 2);
  assert.deepEqual(groups[0].rows.map(row => row.transfer.id), [0, 1]);
  const accounts = dailyReceipts(entries, [...exact, filter('description', 'حساب')], day);
  assert.deepEqual(accounts.map(group => [group.names.description, group.total]), [
    ['حساب الف', 1000000000n], ['حساب ب', 2000000000n],
  ]);
  assert.equal(dailyReceipts(entries, [...exact, filter('description', 'حساب ب', true)], day)[0].total, 2000000000n);
  assert.deepEqual(dailyReceipts(entries, [...exact, filter('description', 'حساب ج', true)], day), []);
  assert.deepEqual(dailyReceipts(entries, [], day), []);
});

test('equivalent normalized names are not split, while different full names remain independent', () => {
  const created = '2026-12-18T10:00:00.000Z';
  const entries = ['علي كريمي', 'علی  کریمی', 'علی کریمی پور'].map((sender, id) => ({
    id, sender, amount: '1000000000', receipts: [{ id, created, amount: '1000000000' }],
  }));
  const groups = single(entries, 'sender', 'علی');
  assert.equal(groups.length, 2);
  assert.equal(groups[0].count, 2);
  assert.equal(groups[0].total, 2000000000n);
});


test('daily excess includes only the portion of today’s receipts exceeding the original transfer, without double counting', () => {
  const receipt = (id, created, amount) => ({ id, created, amount });
  const old = {
    id: 1, sender: 'رضا', amount: '100000000000',
    receipts: [
      receipt(3, '2026-12-18T10:00:00.000Z', '5000000000'),
      receipt(1, '2026-12-17T10:00:00.000Z', '80000000000'),
      receipt(4, '2026-12-19T10:00:00.000Z', '9000000000'),
      receipt(2, '2026-12-18T09:00:00.000Z', '30000000000'),
    ],
  };
  const alreadyOverpaid = {
    id: 2, sender: 'رضا', amount: '10000000000',
    receipts: [
      receipt(5, '2026-12-17T10:00:00.000Z', '13000000000'),
      receipt(6, '2026-12-18T09:30:00.000Z', '2000000000'),
    ],
  };
  const exact = {
    id: 3, sender: 'رضا', amount: '1000000000',
    receipts: [receipt(7, '2026-12-18T11:00:00.000Z', '1000000000')],
  };
  const [result] = single([old, alreadyOverpaid, exact], 'sender', 'رضا');
  assert.equal(result.total, 38000000000n);
  assert.equal(result.excess, 17000000000n);
  assert.deepEqual(result.rows.map(row => [row.receipt.id, row.excess]), [
    [2, 10000000000n], [6, 2000000000n], [3, 5000000000n], [7, 0n],
  ]);
  assert.equal(single([old, alreadyOverpaid], 'sender', 'رضا', '2026-12-17')[0].excess, 3000000000n);
  assert.equal(single([old], 'sender', 'رضا', '2026-12-19')[0].excess, 9000000000n);
});

test('daily clipboard uses ungrouped million tomans with no precision loss', async () => {
  const { millionTomanAmount } = await import('../public/daily-receipts.js');
  assert.equal(millionTomanAmount(47189400000000n), '47189.4');
  assert.equal(millionTomanAmount(7000000005500000001n), '7000000005.500000001');
  assert.equal(millionTomanAmount(-1n), '-0.000000001');
  assert.equal(millionTomanAmount(1000000000n), '1');
  assert.equal(millionTomanAmount(0n), '0');
});

test('daily formula expresses each receipt and exact total in million tomans', async () => {
  const { dailyReceiptExpression } = await import('../public/daily-receipts.js');
  const rows = ['100000000000', '200000000000', '300000000000'].map(amount => ({ receipt: { amount } }));
  assert.equal(dailyReceiptExpression(rows, 600000000000n), '100 + 200 + 300 = 600');
  assert.equal(dailyReceiptExpression([{ receipt: { amount: '1000000001' } }], 1000000001n), '1.000000001 = 1.000000001');
});

test('daily transfer cards group by transfer ID, show only selected-day receipts, and keep whole-transfer balances', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function groupDailyTransfers(');
  const end = source.indexOf('function dailyRole(', start);
  const previews = [], renderedReceipts = [];
  function node(tag, label, cls) {
    return { tag, label, cls, children: [], dataset: {}, classList: { add() {}, toggle() {} },
      append(...children) { this.children.push(...children); } };
  }
  const ctx = vm.createContext({
    node, number: { format: String }, money: String, tomanAmount: String,
    weekday: { format: () => 'Sunday' }, solarDate: { format: () => 'date' }, time: { format: () => 'time' },
    transferPreview: (transfer, opts) => { previews.push({ transfer, opts }); return node('div'); },
    receiptMessage: receipt => { renderedReceipts.push(receipt.id); return node('div'); },
  });
  vm.runInContext(source.slice(start, end), ctx);
  const makeReceipt = (id, created, amount) => ({ id, created, amount });
  const a = { id: 1, amount: '1000', created: '2026-12-17T10:00:00Z', sender: 'علی', recipient: 'رضا',
    receipts: [makeReceipt(1, '2026-12-17T10:00:00Z', '100'), makeReceipt(2, '2026-12-18T10:00:00Z', '200'),
      makeReceipt(4, '2026-12-18T12:00:00Z', '300'), makeReceipt(5, '2026-12-19T10:00:00Z', '400')] };
  const b = { id: 2, amount: '200', created: '2026-12-18T10:00:00Z', sender: 'حسن', recipient: 'رضا',
    receipts: [makeReceipt(3, '2026-12-18T11:00:00Z', '400')] };
  const [daily] = dailyReceipts([a, b], [{ field: 'recipient', query: 'رضا', exact: true }], '2026-12-18');
  const groups = ctx.groupDailyTransfers(daily.rows);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].transfer, a);
  assert.equal(groups[0].total, 500n);
  assert.equal(groups[1].total, 400n);
  assert.equal(groups[0].total + groups[1].total, daily.total);
  const card = ctx.dailyTransferCard(groups[0], daily.names);
  assert.equal(card.cls, 'backup-entry backup-screen-entry daily-transfer-card');
  assert.equal(previews[0].transfer, a);
  assert.equal(previews[0].transfer.receipts.length, 4);
  assert.equal(previews[0].opts.interactive, false);
  assert.equal(previews[0].opts.highlighted.recipient, true);
  assert.equal(card.children[0].href, '/?transfer=1');
  const details = card.children[1];
  assert.equal(details.tag, 'details');
  assert.equal(details.children[0].children[1].label, '2 فیش این روز');
  assert.deepEqual(renderedReceipts, [2, 4]);
  assert.deepEqual(details.children[1].children.map(link => link.dataset.resultReceipt), [2, 4]);
  assert.equal(a.receipts.length, 4);
  ctx.dailyTransferCard(groups[1], daily.names);
  assert.deepEqual(renderedReceipts, [2, 4, 3]);
  assert.equal(dailyReceiptExpression(daily.rows, daily.total), '0.0000002 + 0.0000004 + 0.0000003 = 0.0000009');
});

test('daily manual search matches only consecutive word prefixes, exact selections keep full identity', () => {
  const created = '2026-12-18T10:00:00.000Z';
  const names = ['سارا', 'بهار', 'ارسلان', 'محمد اردکانی', 'محمد (ارسلان)', 'محمدرضا اردکانی'];
  const entries = names.map((name, i) => ({
    id: i + 1, sender: name, recipient: name, description: name, amount: '1000000000',
    receipts: [{ id: i + 1, created, amount: '1000000000' }],
  }));
  for (const field of ['sender', 'recipient', 'description']) {
    const result = single(entries, field, 'ار');
    assert.deepEqual(new Set(result.map(g => g.names[field])), new Set(names.slice(2)));
    assert.equal(result.reduce((a,g)=>a+g.total,0n),4000000000n);
    assert.deepEqual(single(entries, field, 'سارا', day, true).map(g=>g.names[field]), ['سارا']);
    assert.deepEqual(single(entries, field, 'مح ار').map(g=>g.names[field]).sort(), names.slice(3).sort());
    assert.equal(single(entries, field, '').length, names.length); // checklist uses an empty query
  }
  assert.deepEqual(dailyReceipts(entries,[filter('sender','ار'),filter('recipient','سارا',true)],day),[]);
});

test('daily suggestions use the same prefix search, while other contact searches keep substring and code matching', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const { contactKey, normalizeDigits, wordPrefixMatch } = await import('../public/contact-name.js');
  const source = readFileSync(new URL('../public/app.js', import.meta.url),'utf8');
  const contacts = [
    {name:'سارا',accountingCode:'123'}, {name:'ارسلان'}, {name:'محمد اردکانی'},
    {name:'علي‌كريمي'}, {name:'حساب ۱۲۳'}, {name:'بهار'},
  ];
  const ctx = vm.createContext({contacts,contactKey,normalizeDigits,wordPrefixMatch});
  vm.runInContext(source.slice(source.indexOf('function contactByCode('),source.indexOf('function renderContactResults(')), ctx);
  assert.deepEqual(ctx.contactMatches('ار',false,true).map(c=>c.name),['ارسلان','محمد اردکانی']);
  assert.deepEqual(ctx.contactMatches('ار').map(c=>c.name),['سارا','ارسلان','محمد اردکانی','بهار']);
  assert.equal(ctx.contactMatches('عل کر',false,true)[0].name,'علي‌كريمي');
  assert.equal(ctx.contactMatches('123',false,true)[0].name,'حساب ۱۲۳');
  assert.equal(ctx.contactMatches('۱۲۳',true)[0].name,'سارا');
});
