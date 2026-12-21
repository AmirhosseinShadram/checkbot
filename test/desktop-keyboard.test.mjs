import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const extract = (start, end) => {
  const index = source.indexOf(start);
  assert.notEqual(index, -1);
  const finish = source.indexOf(end, index);
  assert.ok(finish > index);
  return source.slice(index, finish);
};
const event = (key, target, extra = {}) => ({
  key, target, defaultPrevented: false,
  preventDefault() { this.defaultPrevented = true; },
  ...extra,
});

test('desktop transfer fields move up and down without submitting, including boundaries', () => {
  let active = 'amount', handler, submits = 0;
  const names = ['amount', 'sender', 'description', 'recipient'];
  const fields = Object.fromEntries(names.map(name => [name, { name, focus() { active = name; } }]));
  const ctx = vm.createContext({
    desktopKeyboard: true, transferEntryFields: names,
    transferForm: { elements: fields, addEventListener: (_, fn) => { handler = fn; }, requestSubmit() { submits++; } },
  });
  vm.runInContext(extract("transferForm.addEventListener('keydown'", 'let bareControl'), ctx);
  for (const name of names.slice(1)) { handler(event('ArrowDown', fields[active])); assert.equal(active, name); }
  handler(event('ArrowDown', fields[active])); assert.equal(active, 'recipient');
  for (const name of names.slice(0, -1).reverse()) { handler(event('ArrowUp', fields[active])); assert.equal(active, name); }
  handler(event('ArrowUp', fields[active])); assert.equal(active, 'amount'); assert.equal(submits, 0);
  ctx.desktopKeyboard = false;
  assert.equal((() => { const e=event('ArrowDown', fields.amount); handler(e); return e.defaultPrevented; })(), false);
});

test('ledger arrows stay within visible filtered rows and Enter opens exactly once', () => {
  let active, handler, opened = 0, scrolled = 0;
  const rows = [1, 2, 3].map(id => ({
    id, closest: selector => selector.startsWith('#transfers') ? rows[id - 1] : null,
    matches: () => false, getBoundingClientRect: () => ({ top: 10, bottom: 50 }),
    focus() { active = this; }, scrollIntoView() { scrolled++; },
    querySelector: () => ({ click() { opened++; } }),
  }));
  const body = { closest: () => null };
  const ctx = vm.createContext({
    desktopKeyboard: true, canOpenWithControl: () => true, $: () => ({ open: false }),
    document: { addEventListener: (_, fn) => { handler = fn; } },
    window: { innerHeight: 900 }, transferList: { querySelectorAll: () => rows },
  });
  vm.runInContext(extract("document.addEventListener('keydown', event => {\n  if (!desktopKeyboard", "transferList.addEventListener('click'"), ctx);
  handler(event('ArrowUp', body)); assert.equal(active.id, 3);
  handler(event('ArrowUp', active)); assert.equal(active.id, 2);
  handler(event('ArrowDown', active)); assert.equal(active.id, 3);
  handler(event('ArrowDown', active)); assert.equal(active.id, 3); assert.equal(scrolled, 4);
  handler(event('Enter', active)); handler(event('Enter', active, { repeat: true })); assert.equal(opened, 1);
  ctx.desktopKeyboard = false;
  handler(event('ArrowUp', active)); assert.equal(active.id, 3);
});

test('receipt Enter submits directly on desktop and retains mobile description navigation', () => {
  for (const desktopKeyboard of [true, false]) {
    let handler, submits = 0, focused = 0;
    const input = { }, description = { focus() { focused++; } }, submit = { disabled: false };
    const ctx = vm.createContext({ desktopKeyboard, input, description, submit,
      form: { addEventListener: (_, fn) => { handler = fn; }, requestSubmit: () => { submits++; } },
    });
    vm.runInContext(extract("  form.addEventListener('keydown', event => {\n    if (event.key !== 'Enter'", "  form.addEventListener('focusin'"), ctx);
    handler(event('Enter', input)); assert.equal(submits, desktopKeyboard ? 1 : 0); assert.equal(focused, desktopKeyboard ? 0 : 1);
    handler(event('Tab', input)); handler(event('Enter', input, { repeat: true }));
    handler(event('Enter', description)); assert.equal(submits, desktopKeyboard ? 2 : 1);
    submit.disabled = true; handler(event('Enter', description)); assert.equal(submits, desktopKeyboard ? 2 : 1);
  }
});

test('status dialog resolves true only for explicit confirmation', async () => {
  let close;
  const dialog = { open: false, returnValue: '', addEventListener: (_, fn) => { close = fn; }, showModal() { this.open = true; } };
  const ctx = vm.createContext({ $: selector => selector === '#status-confirm-dialog' ? dialog : {} });
  vm.runInContext(extract('function confirmStatusChange(', 'function reactionBar('), ctx);
  const cancel = ctx.confirmStatusChange('title', 'description', 'label');
  assert.equal(await ctx.confirmStatusChange('duplicate', '', ''), false);
  dialog.open = false; dialog.returnValue = 'cancel'; close(); assert.equal(await cancel, false);
  const confirm = ctx.confirmStatusChange('title', 'description', 'label');
  dialog.open = false; dialog.returnValue = 'confirm'; close(); assert.equal(await confirm, true);
  const escape = ctx.confirmStatusChange('title', 'description', 'label');
  dialog.open = false; close(); assert.equal(await escape, false);
});

test('Escape prioritizes dialogs and menus before invoking the current back control', () => {
  let handler, back = 0, menuClosed = 0, modal = true, mode = false;
  const actions = { hidden: true };
  const target = { matches: () => false };
  const ctx = vm.createContext({
    document: {
      addEventListener: (_, fn) => { handler = fn; },
      querySelector: () => modal ? {} : null,
    },
    desktopKeyboard: true, actions, closeTransferActions: () => { menuClosed++; actions.hidden = true; },
    receiptSelectionTransfer: null, workspaceUser: { role: 'admin' }, navigation: null,
    workspace: { hidden: false }, workspacePath: '/', $: () => ({ open: false, focus() {} }),
    screens: [{ hidden: false, querySelector: () => ({ click() { back++; } }) }],
    changeReceiptSelectionMode: () => { mode = true; },
  });
  vm.runInContext(extract("document.addEventListener('keydown', event => {\n  if (event.defaultPrevented || event.isComposing || event.key !== 'Escape')", "window.addEventListener('resize', () => closeTransferActions"), ctx);
  handler(event('Escape', target)); assert.equal(back, 0);
  modal = false; actions.hidden = false;
  handler(event('Escape', target)); assert.equal(menuClosed, 1); assert.equal(back, 0);
  ctx.receiptSelectionTransfer = 1; handler(event('Escape', target)); assert.equal(mode, true);
  ctx.receiptSelectionTransfer = null;
  handler(event('Escape', target)); handler(event('Escape', target, { repeat: true })); assert.equal(back, 1);
  ctx.desktopKeyboard = false; handler(event('Escape', target)); assert.equal(back, 1);
});

test('cancelling deregistration prevents any API mutation', async () => {
  let confirmations = 0, requests = 0;
  const ctx = vm.createContext({
    registrationSaving: new Set(), selected: 1, workspacePath: '/',
    byRegistration: (a,b) => a.id - b.id,
    confirmStatusChange: async () => { confirmations++; return false; },
    api: async () => { requests++; },
  });
  vm.runInContext(extract('async function saveRegistration(', '// A long press enters drag mode'), ctx);
  await ctx.saveRegistration({ id: 1, receipts: [{ id: 1, registration_checkpoint: true }] }, 0);
  assert.equal(confirmations, 1); assert.equal(requests, 0);
});
