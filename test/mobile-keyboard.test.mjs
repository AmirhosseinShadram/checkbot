import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('receipt text keyboard never triggers repeated document scrolling', () => {
  let scroll = 0;
  let frame = 0;
  const tasks = new Map();
  const flush = () => {
    for (const [id, fn] of [...tasks]) {
      tasks.delete(id);
      fn();
    }
  };
  const events = {};
  const field = mode => ({ matches: selector => selector.includes('not(') ? mode === 'native' : mode === 'custom' });
  const native = field('native'), custom = field('custom');
  const document = { activeElement: native, documentElement: { clientHeight: 800 } };
  const viewport = { height: 800, scale: 1, offsetTop: 0, addEventListener(type, fn) { events[type] = fn; } };
  const classes = new Set();
  let formHidden = false;
  const detail = {
    hidden: false, contains: item => item === native || item === custom,
    classList: {
      contains: name => classes.has(name),
      toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
    },
    querySelector: selector => ({ hidden: selector === '.receipt-form' && formHidden, getBoundingClientRect: () => selector === '.system-registration' ? { bottom: 640 } : { top: 400 } }),
    addEventListener(type, fn) { events[type] = fn; },
  };
  const context = vm.createContext({
    document, $: () => detail,
    window: { visualViewport: viewport, matchMedia: () => ({ matches: true, addEventListener() {} }), scrollBy: (_, top) => { scroll += top; } },
    requestAnimationFrame: fn => { tasks.set(++frame, fn); return frame; },
  });
  vm.runInContext(source.slice(source.indexOf("const receiptDetail = $('#detail');"), source.indexOf('async function loadTransfers(')), context);
  events.focusin();
  assert.ok(classes.has('receipt-text-editing'));
  viewport.height = 500;
  viewport.offsetTop = 180;
  events.resize(); events.resize();
  context.scheduleReceiptRegistrationReveal();
  flush();
  assert.equal(scroll, 0);
  assert.ok(classes.has('receipt-text-editing'));

  document.activeElement = custom;
  events.focusout();
  events.focusin();
  context.scheduleReceiptRegistrationReveal();
  flush();
  assert.equal(scroll, 0, 'do not scroll while native keyboard is closing');
  viewport.height = 800;
  events.resize(); events.resize();
  flush(); flush();
  assert.equal(scroll, 250, 'reveal the custom keypad action only once after closing');
  assert.equal(classes.has('receipt-text-editing'), false);
  assert.equal(events.scroll, undefined, 'do not react to Safari panning the document');
  formHidden = true;
  context.scheduleReceiptRegistrationReveal(); flush();
  assert.equal(scroll, 250, 'selection mode must not scroll to a hidden receipt composer');
});

test('keypad touch enters one digit and receipt submit fires only once', () => {
  const node = (tag, label) => ({
    tag, label, children: [], events: {}, hidden: false, disabled: false,
    classList: { contains: () => tag === 'form', add() {} },
    setAttribute() {}, append(child) { this.children.push(child); child.parentElement = this; },
    after(child) { child.parentElement = form; },
    contains(child) { return child === this || this.children.some(item => item.contains?.(child)); },
    addEventListener(name, fn) { this.events[name] = fn; },
  });
  const entry = node('entry'), submit = node('button'), form = node('form');
  const description = node('input');
  let submissions = 0, inputEvents = 0, now = 0;
  form.querySelector = () => submit;
  form.closest = () => null;
  form.elements = { trackingCode: description };
  form.requestSubmit = button => { assert.equal(button, submit); submissions++; };
  const document = { activeElement: null };
  const input = Object.assign(node('input'), {
    form, value: '', selectionStart: 0, selectionEnd: 0, maxLength: 28,
    closest: () => entry,
    focus() { document.activeElement = this; this.events.focus?.(); },
    blur() { document.activeElement = null; },
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); this.selectionStart = this.selectionEnd = start + text.length; },
    dispatchEvent() { inputEvents++; },
  });
  entry.append(input);
  entry.append(description);
  const ctx = vm.createContext({ useAmountKeypad: true, node, document, performance: { now: () => now }, Event: class {}, scheduleReceiptRegistrationReveal() {} });
  vm.runInContext(source.slice(source.indexOf('function setupAmountKeypad('), source.indexOf('function bindForm(')), ctx);
  ctx.setupAmountKeypad(input);
  input.focus();
  const keypad = entry.children.at(-1), key = keypad.children.find(item => item.label === '۷');
  const touch = { identifier: 7, clientX: 20, clientY: 20 };
  const event = touches => ({ touches, changedTouches: [touch], cancelable: true, prevented: false, preventDefault() { this.prevented = true; } });
  const tap = button => {
    const start = event([touch]); button.events.touchstart(start); assert.ok(start.prevented);
    const end = event([]); button.events.touchend(end); assert.ok(end.prevented);
    const click = { detail: 1, prevented: false, preventDefault() { this.prevented = true; } };
    button.events.click(click); assert.ok(click.prevented);
  };
  tap(key); assert.equal(input.value, '۷'); assert.equal(inputEvents, 1);
  tap(submit); assert.equal(submissions, 1);
  now = 1000;
  document.activeElement = description;
  entry.events.focusout({ relatedTarget: description });
  assert.equal(keypad.hidden, true);
  tap(submit); assert.equal(submissions, 2);
  input.focus();
  input.events.keydown({ key: '8', preventDefault() {} });
  assert.equal(input.value, '۷8');
});

test('Windows touch devices always use their native keyboard while Android and iPhone retain the keypad', () => {
  const start = source.indexOf('const isWindows =');
  const end = source.indexOf('const desktopKeyboard =', start);
  const code = source.slice(start, end) + '\nuseAmountKeypad;';
  for (const [userAgent, platform, expected] of [['Windows NT 10.0', 'Win32', false],
    ['Android 15', 'Linux', true], ['iPhone', 'iPhone', true]]) {
    const context = vm.createContext({ navigator: { userAgent, platform, maxTouchPoints: 5 },
      screen: { width: 1200, height: 800 }, matchMedia: () => ({ matches: true }) });
    assert.equal(vm.runInContext(code, context), expected);
  }
});
