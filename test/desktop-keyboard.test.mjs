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
  let active, handler, opened = 0, scrolled = 0, deletes = 0;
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
    messageAction: row => row.id === 2 ? null : {}, openMessageDelete: () => deletes++,
  });
  vm.runInContext(extract("document.addEventListener('keydown', event => {\n  if (!desktopKeyboard", "transferList.addEventListener('click'"), ctx);
  handler(event('ArrowUp', body)); assert.equal(active.id, 3);
  handler(event('ArrowUp', active)); assert.equal(active.id, 2);
  handler(event('ArrowDown', active)); assert.equal(active.id, 3);
  handler(event('ArrowDown', active)); assert.equal(active.id, 3); assert.equal(scrolled, 4);
  handler(event('Enter', active)); handler(event('Enter', active, { repeat: true })); assert.equal(opened, 1);
  handler(event('Delete', active)); handler(event('Delete', active, { repeat: true })); assert.equal(deletes, 1);
  handler(event('Delete', rows[1])); assert.equal(deletes, 1);
  const input = {closest: selector => selector.startsWith('#transfers') ? rows[0] : input, matches: () => false};
  assert.equal(handler(event('Delete', input)), undefined); assert.equal(deletes, 1);
  handler(event('Delete', body)); assert.equal(deletes, 1);
  ctx.desktopKeyboard = false;
  handler(event('ArrowUp', active)); handler(event('Delete', active)); assert.equal(active.id, 3); assert.equal(deletes, 1);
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

test('desktop bare Control focuses receipt amount, exits selection, and preserves shortcuts and dialogs', () => {
  const listeners = {}, windowEvents = {};
  let focuses = 0, cancels = 0, opens = 0, contactOpens = 0, menuCloses = 0, modal = false;
  const doc = { activeElement: {}, addEventListener: (type, fn) => { listeners[type] = fn; },
    querySelector: () => modal ? {} : null };
  const input = { focus() { focuses++; doc.activeElement = this; } };
  const form = { hidden: false, dataset: { transferId: '9' }, elements: { amount: input } };
  const ledger = { hidden: true }, detail = { hidden: false }, actions = { hidden: true };
  const ctx = vm.createContext({
    desktopKeyboard: true, workspaceUser: {}, workspacePath: '/', selected: 9, navigation: null,
    workspace: { hidden: false }, actions, receiptSelectionTransfer: null, document: doc,
    $: selector => ({ '#ledger': ledger, '#detail': detail, '#conversation .receipt-form': form, '#contacts': { hidden: false } })[selector],
    window: { addEventListener: (type, fn) => { windowEvents[type] = fn; } },
    changeReceiptSelectionMode: active => { assert.equal(active, false); cancels++; form.hidden = false; ctx.receiptSelectionTransfer = null; },
    openTransferForm: () => { opens++; },
    openContactForm: () => { contactOpens++; },
    closeTransferActions: () => { menuCloses++; actions.hidden = true; },
  });
  vm.runInContext(extract('let bareControl =', 'function setupPartySuggestions('), ctx);
  const press = () => listeners.keydown(event('Control', doc.activeElement, { ctrlKey: true }));
  const release = () => listeners.keyup(event('Control', doc.activeElement, { ctrlKey: false }));
  const ctrl = () => { press(); release(); };
  ctrl(); assert.equal(doc.activeElement, input); assert.equal(focuses, 1);
  ctrl(); assert.equal(focuses, 1);
  doc.activeElement = {}; form.hidden = true; ctx.receiptSelectionTransfer = 9;
  ctrl(); assert.equal(cancels, 1); assert.equal(doc.activeElement, input);
  doc.activeElement = {}; actions.hidden = false;
  ctrl(); assert.equal(menuCloses, 1); assert.equal(focuses, 3);
  doc.activeElement = {};
  for (const key of ['c', 'v', 'a', 'Shift']) {
    press(); listeners.keydown(event(key, doc.activeElement, { ctrlKey: true })); release();
  }
  press(); listeners.pointerdown(); release();
  press(); windowEvents.blur(); release();
  modal = true; ctrl(); modal = false;
  ctx.desktopKeyboard = false; ctrl(); ctx.desktopKeyboard = true;
  ctx.navigation = {}; ctrl(); ctx.navigation = null;
  assert.equal(focuses, 3);
  press(); ctx.selected = 10; release(); assert.equal(focuses, 3);
  ctx.selected = null; ledger.hidden = false; detail.hidden = true;
  ctrl(); assert.equal(opens, 1);
  press(); listeners.keydown(event('c', doc.activeElement)); release(); assert.equal(opens, 1);
  ctx.workspacePath = '/contacts';
  ctrl(); assert.equal(contactOpens, 1);
  for (const key of ['c', 'v', 'a', 'Shift']) {
    press(); listeners.keydown(event(key, doc.activeElement, { ctrlKey: true })); release();
  }
  modal = true; ctrl(); modal = false;
  ctx.desktopKeyboard = false; ctrl(); ctx.desktopKeyboard = true;
  ctx.navigation = {}; ctrl(); ctx.navigation = null;
  press(); ctx.workspacePath = '/'; release();
  assert.equal(contactOpens, 1); assert.equal(opens, 1);
});

test('desktop receipt left/right navigates the RTL fields and does not submit or intercept other keys', () => {
  let handler, active;
  const fields = ['amount', 'description', 'submit'].map(name => ({
    name, disabled: false, focus() { active = this; },
  }));
  const [input, description, submit] = fields;
  const form = { hidden: false, addEventListener: (_, fn) => { handler = fn; } };
  const ctx = vm.createContext({ desktopKeyboard: true, input, description, submit, form });
  vm.runInContext(extract("  form.addEventListener('keydown', event => {\n    if (!desktopKeyboard || form.hidden", "  form.addEventListener('keydown', event => {\n    if (event.key !== 'Enter'"), ctx);
  active = input;
  const press = (key, extra = {}) => { const e = event(key, active, extra); handler(e); return e.defaultPrevented; };
  assert.equal(press('ArrowRight'), true); assert.equal(active, input);
  assert.equal(press('ArrowLeft'), true); assert.equal(active, description);
  assert.equal(press('ArrowLeft'), true); assert.equal(active, submit);
  assert.equal(press('ArrowLeft'), true); assert.equal(active, submit);
  assert.equal(press('ArrowRight'), true); assert.equal(active, description);
  assert.equal(press('ArrowRight'), true); assert.equal(active, input);
  for (const extra of [{ ctrlKey: true }, { shiftKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }]) {
    assert.equal(press('ArrowLeft', extra), false); assert.equal(active, input);
  }
  for (const key of ['Enter', 'Tab', 'ArrowUp', 'ArrowDown', '1']) assert.equal(press(key), false);
  submit.disabled = true; active = description;
  assert.equal(press('ArrowLeft'), true); assert.equal(active, description);
  form.hidden = true; assert.equal(press('ArrowRight'), false); form.hidden = false;
  ctx.desktopKeyboard = false; assert.equal(press('ArrowRight'), false); assert.equal(active, description);
});

test('contact form keyboard navigates name, optional code and save on desktop only', () => {
  for (const desktopKeyboard of [true, false]) {
    let handler, active, submissions = 0;
    const fields = ['name', 'accountingCode', 'submit'].map(name => ({
      name, disabled: false, focus() { active = this; },
    }));
    const [name, code, submit] = fields;
    const form = {
      elements: { name, accountingCode: code }, querySelector: () => submit,
      addEventListener: (_, fn) => { handler = fn; },
      requestSubmit(button) { assert.equal(button, submit); submissions++; },
    };
    const ctx = vm.createContext({ desktopKeyboard, contactForm: form });
    vm.runInContext(extract('function setupContactKeyboard(', 'function openContactForm('), ctx);
    active = name;
    const press = (key, extra = {}) => { const e = event(key, active, extra); handler(e); return e.defaultPrevented; };
    assert.equal(code.placeholder, desktopKeyboard ? 'با زدن Tab وارد این فیلد شوید' : undefined);
    assert.equal(press('Tab'), false);
    assert.equal(press('Tab', { shiftKey: true }), false);
    assert.equal(press('ArrowLeft'), desktopKeyboard);
    assert.equal(active, desktopKeyboard ? code : name);
    if (!desktopKeyboard) {
      assert.equal(press('Enter'), false);
      assert.equal(submissions, 0);
      continue;
    }
    assert.equal(press('ArrowLeft'), true); assert.equal(active, submit);
    assert.equal(press('ArrowLeft'), true); assert.equal(active, submit);
    assert.equal(press('ArrowRight'), true); assert.equal(active, code);
    assert.equal(press('ArrowRight'), true); assert.equal(active, name);
    assert.equal(press('ArrowRight'), true); assert.equal(active, name);
    assert.equal(press('ArrowUp'), true); assert.equal(active, name);
    assert.equal(press('ArrowDown'), true); assert.equal(active, code);
    assert.equal(press('ArrowDown'), true); assert.equal(active, submit);
    assert.equal(press('ArrowDown'), true); assert.equal(active, submit);
    assert.equal(press('ArrowUp'), true); assert.equal(active, code);
    assert.equal(press('ArrowUp'), true); assert.equal(active, name);
    for (const extra of [{ ctrlKey: true }, { shiftKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }]) {
      assert.equal(press('ArrowLeft', extra), false);
      assert.equal(press('Enter', extra), false);
      assert.equal(active, name);
    }
    for (const field of fields) {
      active = field;
      assert.equal(press('Enter'), true);
      assert.equal(press('Enter', { repeat: true }), true);
    }
    assert.equal(submissions, 3);
    submit.disabled = true;
    active = code;
    press('Enter'); press('ArrowLeft');
    assert.equal(submissions, 3);
    assert.equal(active, code);
  }
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const contact = html.match(/<form id="contact-form">([\s\S]*?)<\/form>/)[1];
  assert.match(contact, /name="name"[^>]*>.*\s*<label>کد حسابداری \(اختیاری\)<input name="accountingCode"/);
  assert.match(contact, /<button class="primary" type="submit">ذخیرهٔ مخاطب/);
});

test('contact directory arrows follow filtered rows and Enter edits without hijacking buttons or modifiers', () => {
  let handler, active, edited = 0, scrolled = 0, modal = false;
  const rows = [1, 2, 3].map(id => ({
    id, closest: () => rows[id - 1], focus: () => {active = rows[id - 1];},
    scrollIntoView: () => scrolled++,
    querySelector: selector => {assert.equal(selector, '[data-contact-action="edit"]');return {click:()=>edited++};},
  }));
  const search = {closest:()=>null};
  const section = {hidden:false, closest:()=>null, addEventListener:(_, fn)=>handler=fn, querySelectorAll:()=>rows};
  const ctx = vm.createContext({desktopKeyboard:true, workspacePath:'/contacts', navigation:null,
    document:{querySelector:()=>modal?{}:null}, $:selector=>selector==='#contacts'?section:search});
  vm.runInContext(extract('function setupContactDirectoryKeyboard(', 'const transferList'),ctx);
  active = search;
  const press = (key, extra={}) => { const e=event(key,active,extra); handler(e); return e.defaultPrevented; };
  assert.equal(press('ArrowDown'),true);assert.equal(active,rows[0]);
  assert.equal(press('ArrowDown'),true);assert.equal(active,rows[1]);
  assert.equal(press('ArrowUp'),true);assert.equal(active,rows[0]);
  assert.equal(press('ArrowUp'),true);assert.equal(active,rows[0]);
  assert.equal(scrolled,4);
  assert.equal(press('Enter'),true);assert.equal(edited,1);
  assert.equal(press('Enter',{repeat:true}),true);assert.equal(edited,1);
  active=search;press('ArrowUp');assert.equal(active,rows[2]);
  const deleteButton={closest:()=>rows[2]};active=deleteButton;
  assert.equal(press('Enter'),false);assert.equal(edited,1);
  assert.equal(press('ArrowUp'),true);assert.equal(active,rows[1]);
  for(const extra of [{ctrlKey:true},{shiftKey:true},{altKey:true},{metaKey:true},{isComposing:true}]){
    assert.equal(press('ArrowUp',extra),false);assert.equal(press('Enter',extra),false);
  }
  modal=true;assert.equal(press('ArrowUp'),false);modal=false;
  ctx.desktopKeyboard=false;assert.equal(press('ArrowUp'),false);ctx.desktopKeyboard=true;
  ctx.workspacePath='/';assert.equal(press('ArrowDown'),false);
});
