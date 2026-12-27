import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const extract = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));

function fixture({ desktopKeyboard = true, name = 'sender', otherForm = false, matches = true } = {}) {
  const names = ['amount', 'sender', 'description', 'recipient'];
  const events = {};
  const attrs = new Map([['aria-controls', 'suggestions']]);
  let focused = name, submits = 0;
  const fields = Object.fromEntries(names.map(name => [name, { name, focus() { focused = name; } }]));
  const transferForm = { elements: fields, addEventListener(_, fn) { events.form = fn; },
    requestSubmit() { submits++; }, querySelector() { return { disabled: false }; } };
  const input = Object.assign(fields[name], {
    form: otherForm ? {} : transferForm, value: 'پن', dataset: {},
    getAttribute: key => attrs.get(key), setAttribute: (key, value) => attrs.set(key, value),
    removeAttribute: key => attrs.delete(key), addEventListener: (key, fn) => events[key] = fn,
    dispatchEvent: () => events.input(),
  });
  const list = { id: 'suggestions', hidden: true, children: [], scrollTop: 0,
    replaceChildren(...children) { this.children = children; },
    getBoundingClientRect: () => ({ top: 0, bottom: 150 }), contains: () => false };
  const contacts = [{ id: 1, name: 'پنجه پور' }, { id: 2, name: 'پناهی' }];
  const context = vm.createContext({ desktopKeyboard, transferForm, transferEntryFields: names,
    dailySearchForm: {}, document: { activeElement: input, addEventListener() {} }, Event,
    $: () => list, contactKey: value => value.trim(),
    contactMatches: value => matches ? contacts.filter(c => c.name.includes(value)) : [],
    node: () => ({ listeners: {}, attrs: {}, addEventListener(key, fn) { this.listeners[key] = fn; },
      setAttribute(key, value) { this.attrs[key] = value; }, getBoundingClientRect: () => ({ top: 0, bottom: 44 }) }),
  });
  vm.runInContext(extract('function setupPartySuggestions(', 'function closeTransferActions('), context);
  vm.runInContext(extract("transferForm.addEventListener('keydown'", 'let bareControl'), context);
  context.setupPartySuggestions(input);
  events.focus();
  function press(key, extra = {}) {
    const event = { key, target: input, defaultPrevented: false, stopped: false, ...extra,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
    events.keydown(event);
    if (!event.stopped && !otherForm) events.form(event);
    return event;
  }
  return { input, list, attrs, press, focused: () => focused, submits: () => submits };
}

test('first Enter activates suggestions, arrows wrap, second Enter chooses and advances', () => {
  const f = fixture();
  f.press('Enter');
  assert.equal(f.focused(), 'sender');
  assert.equal(f.attrs.get('aria-activedescendant'), 'suggestions-1');
  f.press('Enter', { repeat: true });
  assert.equal(f.input.value, 'پن');
  f.press('ArrowUp');
  assert.equal(f.attrs.get('aria-activedescendant'), 'suggestions-2');
  f.press('ArrowDown');
  assert.equal(f.attrs.get('aria-activedescendant'), 'suggestions-1');
  f.press('ArrowDown');
  f.press('Enter');
  assert.equal(f.input.value, 'پناهی');
  assert.equal(f.focused(), 'description');
  assert.equal(f.list.hidden, true);
  assert.equal(f.submits(), 0);
});

test('recipient selection uses two Enters and submits only once', () => {
  const f = fixture({ name: 'recipient' });
  f.press('Enter');
  assert.equal(f.submits(), 0);
  f.press('Enter');
  assert.equal(f.input.value, 'پنجه پور');
  assert.equal(f.submits(), 1);
});

test('arrows before Enter, Escape, and no-match Enter preserve field navigation', () => {
  const f = fixture();
  f.press('ArrowDown');
  assert.equal(f.focused(), 'description');
  const g = fixture();
  g.press('Enter');
  g.press('Escape');
  assert.equal(g.list.hidden, true);
  assert.equal(g.input.value, 'پن');
  g.press('Enter');
  assert.equal(g.focused(), 'description');
  const h = fixture({ matches: false });
  h.press('Enter');
  assert.equal(h.focused(), 'description');
});

test('mobile taps and non-transfer suggestion keyboard behavior remain unchanged', () => {
  const f = fixture({ desktopKeyboard: false });
  f.list.children[0].listeners.click();
  assert.equal(f.input.value, 'پنجه پور');
  assert.equal(f.list.hidden, true);
  const mobile = fixture({ desktopKeyboard: false });
  mobile.press('Enter');
  assert.equal(mobile.focused(), 'description');
  assert.equal(mobile.input.value, 'پن');
  const other = fixture({ otherForm: true });
  other.press('ArrowDown');
  other.press('Enter');
  assert.equal(other.input.value, 'پنجه پور');
});

test('both transfer lists flow below their fields with scoped day and night colors', () => {
  assert.match(css, /#transfer-form \.party-suggestions\s*\{[^}]*position: static;[^}]*grid-column: 1 \/ -1;[^}]*background: #20394c;/s);
  assert.match(css, /:root\[data-theme="day"\] #transfer-form \.party-suggestions\s*\{[^}]*background: #e5f1f8;/s);
  assert.doesNotMatch(css, /#recipient-suggestions\s*\{[^}]*bottom:/s);
});
