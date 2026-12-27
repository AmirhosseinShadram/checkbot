import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const extract = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));

function fixture(paid, closed = false, approve = false) {
  const calls = [], prompts = [];
  const transfer = { id: 1, amount: '1000000000', receipts: [{ amount: paid }], heart_closed: closed };
  const ctx = vm.createContext({
    node(tag) {
      return { tagName: tag.toUpperCase(), dataset: {}, isConnected: true, attrs: {},
        append(child) { this.child = child; }, setAttribute(key, value) { this.attrs[key] = value; },
        addEventListener(type, cb) { this[type] = cb; } };
    },
    document: { activeElement: null, querySelectorAll: () => [] },
    transfers: [transfer], matchesLedgerFilter: () => true,
    confirmStatusChange: async (...args) => { prompts.push(args); return approve; },
    api: async (_, data) => { calls.push(data); return { active: data.active }; },
    notify: issue => { throw Error(issue); },
  });
  vm.runInContext(extract('function deposited(', 'function reportTransferLink('), ctx);
  vm.runInContext(extract('function reactionBar(', 'function transferMessage('), ctx);
  const control = ctx.reactionBar(transfer).child;
  return { calls, prompts, transfer, control, click: () => control.click({ stopPropagation() {} }) };
}

test('exactly settled transfers close on one click, without confirmation or double request', async () => {
  const f = fixture('1000000000');
  await Promise.all([f.click(), f.click()]);
  assert.equal(f.prompts.length, 0);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].active, true);
  assert.equal(f.transfer.heart_closed, true);
  assert.equal(f.control.disabled, false);
});

test('shortage, overpayment, and removing fire require confirmation', async () => {
  for (const [paid, closed] of [['999999999', false], ['1000000001', false], ['1000000000', true]]) {
    const rejected = fixture(paid, closed);
    await rejected.click();
    assert.equal(rejected.prompts.length, 1);
    assert.equal(rejected.calls.length, 0);
    const approved = fixture(paid, closed, true);
    await approved.click();
    assert.equal(approved.prompts.length, 1);
    assert.equal(approved.calls.length, 1);
    assert.equal(approved.calls[0].active, !closed);
  }
});

test('navigation role changes safely when logging in as different users', () => {
  const elements = new Map();
  const ctx = vm.createContext({ $: key => { if (!elements.has(key)) elements.set(key, {}); return elements.get(key); } });
  for (const role of ['superadmin', 'admin', 'accountant', 'superadmin']) {
    ctx.user = { role };
    vm.runInContext('{'+extract("  const superadmin = user.role", "  $('#shop-settings-actions')")+'}', ctx);
    assert.equal(elements.get('#shop-nav-links').hidden, role === 'superadmin');
    assert.equal(elements.get('#superadmin-nav-links').hidden, role !== 'superadmin');
    assert.equal(elements.get('.nav-brand').href, role === 'superadmin' ? '/shops' : '/');
  }
});

test('superadmin gets exactly three tabs and role-correct active tab routing', () => {
  const links = id => [...html.match(new RegExp('<ul id="'+id+'"[^>]*>([\\s\\S]*?)</ul>'))[1].matchAll(/href="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(links('shop-nav-links'), ['/', '/reports', '/backup', '/list', '/settings']);
  assert.match(html, /<section id="shop-settings-actions"[^>]*>[\s\S]*?href="\/section-5"/);
  assert.deepEqual(links('superadmin-nav-links'), ['/shops', '/settings/system-backup', '/settings/appearance']);
  assert.match(css, /#superadmin-nav-links\s*\{\s*grid-template-columns: repeat\(3,/);
  assert.doesNotMatch(css, /#workspace\.superadmin-workspace\s*\{[^}]*margin-inline-end: 0/);
  const active = extract('  const menuPage =', '  for (const link of workspace.querySelectorAll');
  for (const [role, path, expected] of [
    ['superadmin','/shops','/shops'],
    ['superadmin','/settings/system-backup','/settings/system-backup'],
    ['superadmin','/settings/appearance','/settings/appearance'],
    ['superadmin','/settings','/settings/appearance'],
    ['admin','/settings/system-backup','/settings'],
    ['accountant','/settings/appearance','/settings'],
    ['accountant','/section-5/day','/settings'],
    ['accountant','/section-5','/settings'],
    ['accountant','/list','/list'],
  ]) {
    const ctx = vm.createContext({ path, workspaceUser: { role } });
    assert.equal(vm.runInContext(active+'activePath', ctx), expected);
  }
});
