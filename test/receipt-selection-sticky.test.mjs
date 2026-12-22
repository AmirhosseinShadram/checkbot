import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('only receipt selection and its actions are inside the sticky header; sort remains in normal flow', () => {
  const detail = html.slice(html.indexOf('<main id="detail"'), html.indexOf('<main id="shops"'));
  const header = detail.slice(detail.indexOf('<header'), detail.indexOf('</header>'));
  for (const id of ['receipt-select-mode', 'receipt-selection-actions', 'receipt-selection-copy-items', 'receipt-select-all', 'receipt-delete-selected', 'receipt-selection-cancel']) {
    assert.match(header, new RegExp('id="' + id + '"'));
  }
  assert.doesNotMatch(header, /id="receipt-sort"/);
  assert.match(detail.slice(detail.indexOf('</header>')), /id="receipt-sort"/);
  assert.match(css, /\.thread-header\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;/);
  assert.doesNotMatch(css, /\.receipt-tools:has\(\.is-selecting\)[^{]*\{[^}]*position:\s*sticky/);
});

test('selection mode preserves the visible receipt relative to the resized header, and skips keyboard scrolling', () => {
  let headerBottom = 90, rowTop = 55, scroll = 500, calls = [];
  const row = { dataset: { receipt: '12' }, getBoundingClientRect: () => ({ top: rowTop, bottom: rowTop + 70 }) };
  const window = { get scrollY() { return scroll; }, innerHeight: 800, scrollBy: (x, y) => { calls.push(y); scroll += y; rowTop -= y; } };
  const mobileReceiptView = { matches: true };
  let keyboard = false;
  const ctx = vm.createContext({
    window, mobileReceiptView, nativeReceiptFieldFocused: () => keyboard,
    receiptDetail: { classList: { contains: () => false } },
    $: selector => selector === '#detail .thread-header'
      ? { getBoundingClientRect: () => ({ bottom: headerBottom }) }
      : selector === '#conversation' ? { querySelectorAll: () => [row] } : row,
  });
  vm.runInContext(app.slice(app.indexOf('function receiptSelectionAnchor('), app.indexOf('function changeReceiptSelectionMode(')), ctx);
  const anchor = ctx.receiptSelectionAnchor();
  assert.equal(anchor.id, '12');
  assert.equal(anchor.offset, -35);
  headerBottom = 180;
  rowTop = 200;
  ctx.restoreReceiptSelectionAnchor(anchor);
  assert.deepEqual(calls, [55]);
  assert.equal(rowTop - headerBottom, anchor.offset);
  keyboard = true;
  assert.equal(ctx.receiptSelectionAnchor(), null);
  ctx.restoreReceiptSelectionAnchor(null);
  assert.equal(calls.length, 1);
  keyboard = false; scroll = 0;
  assert.equal(ctx.receiptSelectionAnchor(), null);
});

test('selection hides the original receipt form, preserves its draft and displays the exact current total', () => {
  const receiptSelectionIds = new Set([1, 2]);
  const receipts = [
    { id: 1, canEdit: true, amount: '47189400000000' },
    { id: 2, canEdit: true, amount: '1234567891' },
    { id: 3, canEdit: true, amount: '9999999999999999999' },
    { id: 4, canEdit: false, amount: '5000000000' },
  ];
  const form = { hidden: false, elements: { amount: { value: '125.5' }, trackingCode: { value: 'draft' } }, contains: () => false };
  const nodes = new Map([
    ['#conversation .receipt-form', form],
    ['#conversation', { querySelectorAll: () => [] }],
  ]);
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { classList: { toggle() {} } });
    return nodes.get(selector);
  };
  const ctx = vm.createContext({
    $, document: { activeElement: null }, transfers: [{ id: 9, receipts }], selected: 9,
    receiptSelectionTransfer: 9, receiptSelectionIds, money: String, number: { format: String },
  });
  vm.runInContext(app.slice(app.indexOf('function selectedReceiptTotal('), app.indexOf('function toggleReceiptSelection(')), ctx);
  ctx.updateReceiptSelection();
  assert.equal(form.hidden, true);
  assert.equal($('#receipt-selection-total').textContent, '47190634567891');
  assert.equal($('#receipt-selection-copy').disabled, false);
  assert.equal($('#receipt-selection-copy-items').disabled, false);
  receiptSelectionIds.delete(2);
  ctx.updateReceiptSelection();
  assert.equal($('#receipt-selection-total').textContent, '47189400000000');
  receiptSelectionIds.add(3);
  receiptSelectionIds.add(4);
  assert.equal(ctx.selectedReceiptTotal(receipts, receiptSelectionIds), 10000047189399999999n);
  receiptSelectionIds.clear();
  ctx.updateReceiptSelection();
  assert.equal($('#receipt-selection-total').textContent, '0');
  assert.equal($('#receipt-selection-copy').disabled, true);
  assert.equal($('#receipt-selection-copy-items').disabled, true);
  ctx.receiptSelectionTransfer = null;
  ctx.updateReceiptSelection();
  assert.equal(form.hidden, false);
  assert.equal(form.elements.amount.value, '125.5');
  assert.equal(form.elements.trackingCode.value, 'draft');
});

test('copying the sum uses the same exact million-toman formatter as daily totals', async () => {
  const { millionTomanAmount } = await import('../public/daily-receipts.js');
  const values = [];
  const receiptSelectionIds = new Set([1, 2]);
  const handlers = {};
  const ctx = vm.createContext({
    $: selector => ({ addEventListener: (_, fn) => { handlers[selector] = fn; } }),
    receiptSelectionTransfer: 9, selected: 9, receiptSelectionIds,
    transfers: [{ id: 9, receipts: [{ id: 1, canEdit: true, amount: '47000000000000' }, { id: 2, canEdit: true, amount: '189400000000' }] }],
    copyMillionTomanAmount: total => values.push(millionTomanAmount(total)),
  });
  vm.runInContext(app.slice(app.indexOf('function selectedReceiptTotal('), app.indexOf('function updateReceiptSelection(')), ctx);
  vm.runInContext(app.slice(app.indexOf("$('#receipt-selection-copy').addEventListener"), app.indexOf("$('#receipt-delete-selected').addEventListener")), ctx);
  const handler = handlers['#receipt-selection-copy'];
  handler();
  assert.deepEqual(values, ['47189.4']);
  receiptSelectionIds.clear();
  handler(); assert.equal(values.length, 1);
});

test('copying selected receipts follows display order, exact amounts and selection permissions', async () => {
  const { dailyReceiptExpression, millionTomanAmount } = await import('../public/daily-receipts.js');
  const handlers = {}, values = [];
  const receiptSelectionIds = new Set([3, 1, 2, 4, 99]);
  const receiptSort = { value: 'date' };
  const receipts = [
    { id: 1, canEdit: true, amount: '300000000000', created: '2026-12-22T11:00:00Z' },
    { id: 2, canEdit: true, amount: '100000000000', created: '2026-12-22T12:00:00Z' },
    { id: 3, canEdit: true, amount: '200500000001', created: '2026-12-22T10:00:00Z' },
    { id: 4, canEdit: false, amount: '900000000000', created: '2026-12-22T09:00:00Z' },
    { id: 5, canEdit: true, amount: '800000000000', created: '2026-12-22T09:00:00Z' },
  ];
  const ctx = vm.createContext({
    $: selector => ({ addEventListener: (_, fn) => { handlers[selector] = fn; } }),
    receiptSelectionTransfer: 9, selected: 9, receiptSelectionIds, receiptSort,
    transfers: [{ id: 9, receipts }], dailyReceiptExpression, millionTomanAmount,
    copyAmountText: value => values.push(value),
  });
  vm.runInContext(app.slice(app.indexOf('function byRegistration('), app.indexOf('function datedEntries(')), ctx);
  vm.runInContext(app.slice(app.indexOf('function selectedReceiptTotal('), app.indexOf('function updateReceiptSelection(')), ctx);
  vm.runInContext(app.slice(app.indexOf("$('#receipt-selection-copy').addEventListener"), app.indexOf("$('#receipt-delete-selected').addEventListener")), ctx);
  const copy = handlers['#receipt-selection-copy-items'];
  copy();
  receiptSort.value = 'amount-asc'; copy();
  receiptSort.value = 'amount-desc'; copy();
  assert.deepEqual(values, [
    '200.500000001 + 300 + 100 = 600.500000001',
    '100 + 200.500000001 + 300 = 600.500000001',
    '300 + 200.500000001 + 100 = 600.500000001',
  ]);
  assert.deepEqual(receipts.map(receipt => receipt.id), [1, 2, 3, 4, 5]);
  receiptSelectionIds.clear(); copy();
  receiptSelectionIds.add(2); copy();
  assert.equal(values.at(-1), '100');
  receiptSelectionIds.clear(); receiptSelectionIds.add(3); copy();
  assert.equal(values.at(-1), '200.500000001');
  receiptSelectionIds.add(4); copy();
  assert.equal(values.at(-1), '200.500000001');
  receiptSelectionIds.clear(); receiptSelectionIds.add(4); copy();
  receiptSelectionIds.add(1); ctx.selected = 10; copy();
  assert.equal(values.length, 6);
});
