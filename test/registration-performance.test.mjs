import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

test('registration mutation uses one request and unlocks controls even when it fails', async () => {
  const calls = [], locks = [], updated = { id: 8, system_registered: 1 };
  const ctx = vm.createContext({
    registrationSaving: new Set(), detailRefreshSequence: 0, selected: 8, workspacePath: '/', navigation: null,
    document: { activeElement: null }, desktopKeyboard: true,
    setRegistrationBusy: (id, on) => locks.push([id, on]),
    api: async (...args) => { calls.push(args); return { transfer: updated }; },
    applyRegistrationUpdate: transfer => assert.equal(transfer, updated),
    refreshSavedDetail: () => assert.fail('unnecessary second fetch'),
  });
  vm.runInContext(section('async function mutateRegistration(', 'async function saveRegistration('), ctx);
  await ctx.mutateRegistration(8, { registered: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(locks, [[8, true], [8, false]]);
  ctx.api = async () => { throw Error('network'); };
  await assert.rejects(ctx.mutateRegistration(8, { registered: false }), /network/);
  assert.deepEqual(locks.slice(-2), [[8, true], [8, false]]);
});

test('moving an existing marker normally needs no confirmation, but dropping it onto another marker does', async () => {
  const requests = [];
  let confirmations = 0;
  const ctx = vm.createContext({
    registrationSaving: new Set(), selected: 1, workspacePath: '/',
    byRegistration: (a, b) => a.id - b.id,
    confirmStatusChange: async () => { confirmations++; return false; },
    mutateRegistration: async (_, data) => requests.push(data),
    notify: assert.fail,
  });
  vm.runInContext(section('async function saveRegistration(', '// A long press enters drag mode'), ctx);
  const transfer = { id: 1, receipts: [1, 2, 3, 4].map(id => ({ id, registration_checkpoint: id === 1 || id === 4 })) };
  await ctx.saveRegistration(transfer, 3, 4);
  assert.equal(confirmations, 0);
  assert.equal(requests[0].throughReceiptId, 3);
  await ctx.saveRegistration(transfer, 1, 4);
  assert.equal(confirmations, 1);
  assert.equal(requests.length, 1);
});

test('desktop drag moves immediately, checks logarithmically many positions and stops animation at rest', () => {
  const events = {}, frames = new Map(), writes = [];
  let reads = 0, nextFrame = 0;
  const rows = Array.from({ length: 1024 }, (_, n) => ({
    getBoundingClientRect() { reads++; return { top: n * 10, bottom: n * 10 + 10 }; },
  }));
  const thread = { isConnected: true, querySelectorAll: () => rows, getBoundingClientRect: () => ({ left: 0, width: 400 }) };
  const control = {
    isConnected: true, classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(type, fn) { events[type] = fn; },
    setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {},
  };
  const ctx = vm.createContext({
    byRegistration: (a, b) => a.id - b.id, receiptSort: { value: 'date' },
    registrationSaving: new Set(), selected: 1, workspacePath: '/', mobileReceiptView: { matches: false },
    document: { visibilityState: 'visible', body: { append() {} } },
    window: { scrollY: 0, innerHeight: 10000, scrollBy() {} },
    $: selector => selector === '#conversation .receipt-thread' ? thread : { getBoundingClientRect: () => ({ top: 10000, bottom: 0 }) },
    node: () => ({ style: {}, setAttribute() {}, remove() {} }), number: { format: String },
    requestAnimationFrame(fn) { frames.set(++nextFrame, fn); return nextFrame; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout() { assert.fail('mouse drag must not wait for a long press'); }, clearTimeout() {},
    performance: { now: () => 100 }, saveRegistration: (...args) => writes.push(args),
  });
  vm.runInContext(section('function setupRegistrationDrag(', 'function registrationDeleteButton('), ctx);
  const transfer = { id: 1, receipts: rows.map((_, n) => ({ id: n + 1, registration_checkpoint: n === 1023 })) };
  ctx.setupRegistrationDrag(control, transfer, 1024, 1024);
  const pointer = y => ({ button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse', target: {}, clientX: 0, clientY: y, preventDefault() {} });
  events.pointerdown(pointer(9900));
  events.pointermove(pointer(5000));
  assert.equal(frames.size, 1);
  for (const [id, fn] of [...frames]) { frames.delete(id); fn(); }
  assert.ok(reads <= 12, 'binary search must not scan 1024 rows');
  assert.equal(frames.size, 0, 'idle drag does not redraw');
  events.pointerup(pointer(5000));
  assert.equal(writes.length, 1);
  assert.equal(writes[0][1], 500);
});

test('only registration fields are ignored when deciding if receipt elements can be preserved', () => {
  const ctx = vm.createContext({});
  vm.runInContext(section('function registrationOnlyChanged(', 'function applyRegistrationUpdate('), ctx);
  const before = { id: 1, system_registered: 0, receipts: [{ id: 1, amount: '100', system_registered: 0, registration_checkpoint: 0 }] };
  const after = { id: 1, system_registered: 1, receipts: [{ id: 1, amount: '100', system_registered: 1, registration_checkpoint: 1 }] };
  assert.equal(ctx.registrationOnlyChanged(before, after), true);
  after.receipts[0].amount = '200';
  assert.equal(ctx.registrationOnlyChanged(before, after), false);
});
