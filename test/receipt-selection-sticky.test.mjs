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
  for (const id of ['receipt-select-mode', 'receipt-selection-actions', 'receipt-select-all', 'receipt-delete-selected', 'receipt-selection-cancel']) {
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
