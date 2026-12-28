import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setupSmartKeyboard } from '../public/smart-keyboard.js';

const allControls = 'a[href], button, input:not([type="hidden"]), select, textarea, summary';
const hiddenSelector = '[hidden], [inert], [aria-hidden="true"], dialog:not([open]), [role="listbox"]';

// Small DOM/event fixture; only standard properties used by the keyboard controller.
function fixture(pageId = 'settings') {
  const listeners = new Map(), windowListeners = new Map();
  let dialog = null, overlay = null, batch = false;
  const doc = {
    activeElement: null, querySelector: selector => selector === 'dialog[open]' ? dialog : null,
    addEventListener(type, fn, options) {
      const callbacks = listeners.get(type) || [];
      callbacks.push({ fn, capture: Boolean(options?.capture) });
      listeners.set(type, callbacks);
    },
  };
  const win = {
    getComputedStyle: () => ({ direction: 'rtl' }),
    addEventListener: (type, fn) => windowListeners.set(type, fn),
  };
  function element(tag, opts = {}) {
    const el = {
      tag, id: '', type: '', tabIndex: 0, isConnected: true, dataset: {}, attrs: {},
      hidden: false, disabled: false, classes: [], parentElement: null,
      children: [], queries: new Map(), clicks: 0, scrolls: 0, ...opts,
      matches(sel) {
        if (sel === ':disabled, [aria-disabled="true"]') return this.disabled || this.attrs['aria-disabled'] === 'true';
        if (sel === allControls) return ['a','button','input','select','textarea','summary'].includes(this.tag);
        return sel.split(',').map(x => x.trim()).some(s => {
          if (s === '*') return true;
          if (s === this.tag || s === '#' + this.id && this.id) return true;
          if (s === 'a[href]') return this.tag === 'a';
          if (s === 'dialog[open]') return this.tag === 'dialog' && this.open;
          if (s === '#report-calendar-days button[data-day]') return this.tag === 'button' && Boolean(this.dataset.day);
          if (s === '#receipt-selection-actions button') return this.classes.includes('batch-action');
          if (s === '#conversation .receipt-select-checkbox') return this.classes.includes('receipt-select-checkbox');
          if (s === '#user-list > .person' || s === '#shop-list .person') return this.classes.includes('person');
          if (s === '[data-user-id]') return this.dataset.userId != null;
          if (s === 'button[data-user-action]') return this.tag === 'button' && Boolean(this.dataset.userAction);
          if (s === 'a[data-result-transfer]') return this.tag === 'a' && Boolean(this.dataset.resultTransfer);
          if (s === '.report-day[data-day]') return this.classes.includes('report-day') && Boolean(this.dataset.day);
          if (s === '[data-contact-action="edit"]') return this.dataset.contactAction === 'edit';
          if (s === '[role="combobox"]') return this.attrs.role === 'combobox';
          if (s.startsWith('input[type="')) return this.tag === 'input' && s === 'input[type="' + this.type + '"]';
          if (s.startsWith('.')) return this.classes.includes(s.slice(1));
          return false;
        });
      },
      closest(selector) {
        for (let target = this; target; target = target.parentElement) {
          if (selector === hiddenSelector) {
            if (target.hidden || target.attrs['aria-hidden'] === 'true' || target.inert) return target;
          } else if (target.matches(selector)) return target;
        }
        return null;
      },
      contains(child) {
        for (let item = child; item; item = item.parentElement) if (item === this) return true;
        return false;
      },
      getClientRects() { return this.closest(hiddenSelector) ? [] : [{}]; },
      getAttribute(name) { return this.attrs[name] ?? null; },
      querySelectorAll(selector) { return this.queries.get(selector) ?? []; },
      querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
      focus() { doc.activeElement = this; },
      scrollIntoView() { this.scrolls++; },
      click() { this.clicks++; this.onClick?.(); },
      add(...elements) { for (const item of elements) { item.parentElement = this; this.children.push(item); } },
      query(selector, ...elements) { this.queries.set(selector, elements); },
    };
    return el;
  }
  let page = element('main', { id: pageId, tabIndex: -1 });
  doc.body = element('body', { tabIndex: -1 });
  doc.body.add(page); page.focus();
  const controller = setupSmartKeyboard({ doc, win, getPage: () => page, getOverlay: () => overlay, receiptSelectionActive: () => batch });
  function send(key, target = doc.activeElement, extra = {}, type = 'keydown') {
    const event = { key, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
    for (const { fn } of [...(listeners.get(type) ?? [])].sort((a,b) => Number(b.capture) - Number(a.capture))) fn(event);
    return event;
  }
  return {
    doc, page, element, send, controller, windowListeners,
    setDialog(value) { dialog = value; if (value) doc.body.add(value); },
    setOverlay(value) { overlay = value; },
    setBatch(value) { batch = value; },
    navigate(value) { page = value; },
  };
}

test('menu navigation skips hidden/disabled controls, supports RTL and activates only once', () => {
  const f = fixture();
  const a = f.element('a'), disabled = f.element('button', { disabled: true }), hidden = f.element('a', { hidden: true }), b = f.element('button');
  f.page.add(a, disabled, hidden, b); f.page.query(allControls, a, disabled, hidden, b);
  f.send('ArrowDown'); assert.equal(f.doc.activeElement, a);
  f.send('ArrowLeft'); assert.equal(f.doc.activeElement, b);
  f.send('ArrowDown'); assert.equal(f.doc.activeElement, b);
  f.send('ArrowRight'); assert.equal(f.doc.activeElement, a);
  f.send('Enter'); f.send('Enter', a, { repeat: true }); assert.equal(a.clicks, 1);
  assert.equal(f.send('Tab').defaultPrevented, false);
  assert.equal(f.send('ArrowDown', a, { defaultPrevented: true }).defaultPrevented, true);
  assert.equal(f.doc.activeElement, a);
});

test('Ctrl release creates only on permitted pages and Ctrl+F focuses real search; other shortcuts are native', () => {
  for (const [page, buttonId] of [['users', 'new-user'], ['shops','new-shop']]) {
    const f = fixture(page);
    const button = f.element('button', { id: buttonId }), search = f.element('input', { type: 'search', id: 'user-search' });
    f.page.add(button, search); f.page.query('#' + buttonId, button); f.page.query('#user-search', search);
    f.send('Control', f.page, { ctrlKey:true });
    f.send('Control', f.page, {}, 'keyup'); assert.equal(button.clicks, 1);
    f.send('Control', f.page, { ctrlKey:true });
    const find = f.send('f', f.page, { ctrlKey:true });
    assert.equal(find.defaultPrevented, page === 'users');
    if (page === 'users') assert.equal(f.doc.activeElement, search);
    f.send('Control', f.page, {}, 'keyup'); assert.equal(button.clicks, 1);
    for (const key of ['c','v','x','a','s','z']) {
      f.send('Control', f.page, { ctrlKey:true });
      assert.equal(f.send(key, search, { ctrlKey:true }).defaultPrevented, false);
      f.send('Control', f.page, {}, 'keyup');
    }
    assert.equal(button.clicks, 1);
    button.hidden = true;
    f.send('Control', f.page, { ctrlKey:true }); f.send('Control', f.page, {}, 'keyup');
    assert.equal(button.clicks, 1);
    button.hidden = false;
    f.send('Control', f.page, { ctrlKey:true }); f.windowListeners.get('blur')(); f.send('Control', f.page, {}, 'keyup');
    assert.equal(button.clicks, 1);
    f.send('Control', f.page, { ctrlKey:true }); f.navigate(null); f.send('Control', f.page, {}, 'keyup');
    assert.equal(button.clicks, 1);
  }
});

test('checklist vertical arrows keep action column; horizontal arrows switch tick and name', () => {
  const f = fixture('checklist'), rows = [], controls = [];
  for (let i=0;i<3;i++) {
    const row = f.element('li', { classes:['daily-checklist-row'] });
    const toggle = f.element('button'), name = f.element('button');
    row.add(toggle,name); row.query(':scope > button',toggle,name); rows.push(row); controls.push(toggle,name);
  }
  f.page.add(...rows); f.page.query('.daily-checklist-row',...rows); f.page.query(allControls,...controls);
  controls[0].focus(); f.send('ArrowDown'); assert.equal(f.doc.activeElement,controls[2]);
  f.send('ArrowLeft'); assert.equal(f.doc.activeElement,controls[3]);
  f.send('ArrowDown'); assert.equal(f.doc.activeElement,controls[5]);
  f.send('ArrowUp'); assert.equal(f.doc.activeElement,controls[3]);
  f.send('ArrowRight'); assert.equal(f.doc.activeElement,controls[2]);
  f.send('Enter'); f.send('Enter',controls[2],{repeat:true}); assert.equal(controls[2].clicks,1);
  assert.equal(controls[3].clicks,0);
});

test('forms use up/down without taking over caret, suggestions, radio/select, IME, or native submit', () => {
  const f = fixture('daily');
  const a = f.element('input',{type:'search',attrs:{role:'combobox','aria-expanded':'true'}}), b = f.element('input',{type:'search'}), select = f.element('select'), radio = f.element('input',{type:'radio'});
  f.page.add(a,b,select,radio); f.page.query(allControls,a,b,select,radio); a.focus();
  assert.equal(f.send('ArrowDown').defaultPrevented,false);
  a.attrs['aria-expanded']='false';
  assert.equal(f.send('ArrowLeft').defaultPrevented,false);
  assert.equal(f.send('ArrowDown',a,{isComposing:true}).defaultPrevented,false);
  assert.equal(f.send('ArrowDown',a,{shiftKey:true}).defaultPrevented,false);
  f.send('ArrowDown'); assert.equal(f.doc.activeElement,b);
  assert.equal(f.send('Enter').defaultPrevented,false);
  f.send('ArrowDown'); assert.equal(f.doc.activeElement,select);
  assert.equal(f.send('ArrowDown').defaultPrevented,false);
  radio.focus(); assert.equal(f.send('ArrowUp').defaultPrevented,false);
});

test('Delete on an editable account or contact only opens existing confirmation, never repeats or acts on text', () => {
  for (const page of ['users','shops','contacts']) {
    const f = fixture(page), row = f.element(page==='contacts'?'div':'li',{classes:[page==='contacts'?'contact-row':'person']});
    const edit = f.element('button',{dataset:{contactAction:'edit'}}), remove = f.element('button',{dataset:{contactAction:'delete'}}), search=f.element('input',{type:'search'});
    row.add(edit,remove); row.query(':scope > .person-controls > button:first-child', edit); row.query(':scope > .person-controls > button.danger-text',remove);
    row.query('[data-contact-action="delete"]',remove);
    f.page.add(search,row); edit.focus();
    f.send('Delete'); f.send('Delete',edit,{repeat:true}); assert.equal(remove.clicks,1);
    search.focus(); assert.equal(f.send('Delete').defaultPrevented,false);
    assert.equal(remove.clicks,1);
  }
  const f = fixture('report-day'), link=f.element('a');f.page.add(link);link.focus();
  assert.equal(f.send('Delete').defaultPrevented,false);
});

test('dialog arrows stay inside confirmation; no duplicate Enter or modal bleed-through', () => {
  const f = fixture('users');
  const create = f.element('button',{id:'new-user'});f.page.add(create);f.page.query('#new-user',create);
  const dialog = f.element('dialog',{id:'user-delete-dialog',open:true});
  const cancel=f.element('button'), confirm=f.element('button');
  dialog.add(cancel,confirm);dialog.query(allControls,cancel,confirm); f.setDialog(dialog); cancel.focus();
  assert.equal(f.send('ArrowDown',create).defaultPrevented,false);
  f.send('Control',cancel,{ctrlKey:true}); f.send('Control',cancel,{},'keyup'); assert.equal(create.clicks,0);
  f.send('ArrowDown');assert.equal(f.doc.activeElement,confirm);
  f.send('ArrowUp');assert.equal(f.doc.activeElement,cancel);
  f.send('Enter',cancel,{repeat:true});assert.equal(cancel.clicks,0);
  f.send('ArrowDown');f.send('Enter');f.send('Enter',confirm,{repeat:true});assert.equal(confirm.clicks,1);
});

test('solar calendar moves by a week vertically and a day horizontally in RTL', () => {
  const f=fixture('reports'),dialog=f.element('dialog',{id:'report-calendar',open:true});
  const days=Array.from({length:31},(_,i)=>f.element('button',{dataset:{day:String(i+1)}}));
  dialog.add(...days);dialog.query('#report-calendar-days button[data-day]',...days);f.setDialog(dialog);
  days[2].focus(); f.send('ArrowDown'); assert.equal(f.doc.activeElement,days[9]);
  f.send('ArrowLeft'); assert.equal(f.doc.activeElement,days[10]);
  f.send('ArrowUp'); assert.equal(f.doc.activeElement,days[3]);
  f.send('ArrowRight'); assert.equal(f.doc.activeElement,days[2]);
  f.send('ArrowUp'); assert.equal(f.doc.activeElement,days[0]);
  f.send('Enter'); assert.equal(days[0].clicks,1);
});

test('existing ledger, detail, transfer and contact handlers have priority', () => {
  for (const page of ['ledger','detail','contacts']) {
    const f=fixture(page),button=f.element('button');f.page.add(button);f.page.query(allControls,button);
    button.focus();
    for (const key of ['ArrowDown','ArrowLeft','Enter','Tab']) assert.equal(f.send(key).defaultPrevented,false);
    assert.equal(button.clicks,0);
  }
  for (const id of ['transfer-dialog','contact-dialog','delete-dialog']) {
    const f=fixture('settings'),dialog=f.element('dialog',{id,open:true}),button=f.element('button');
    dialog.add(button);dialog.query(allControls,button);f.setDialog(dialog);button.focus();
    assert.equal(f.send('Enter').defaultPrevented,false);assert.equal(button.clicks,0);
  }
  const app = readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  assert.match(app,/if \(desktopKeyboard\) \{[\s\S]*?smartKeyboard = setupSmartKeyboard\(/);
});

test('receipt batch selection navigates and ticks existing checkboxes only while selection mode is active', () => {
  const f = fixture('detail');
  const action = f.element('button',{classes:['batch-action']});
  const first = f.element('input',{type:'checkbox',classes:['receipt-select-checkbox']});
  const next = f.element('input',{type:'checkbox',classes:['receipt-select-checkbox']});
  const unrelated = f.element('button');
  f.page.add(action,first,next,unrelated);
  f.page.query('#receipt-selection-actions button, #conversation .receipt-select-checkbox', action,first,next);
  first.focus();assert.equal(f.send('ArrowDown').defaultPrevented,false);
  f.setBatch(true);f.send('ArrowDown');assert.equal(f.doc.activeElement,next);
  f.send('Enter');f.send('Enter',next,{repeat:true});assert.equal(next.clicks,1);
  assert.equal(f.send('Delete').defaultPrevented,false);
  f.send('ArrowUp');assert.equal(f.doc.activeElement,first);
  f.send('ArrowUp');assert.equal(f.doc.activeElement,action);
  assert.equal(f.send('ArrowDown',unrelated).defaultPrevented,false);
  f.setBatch(false);assert.equal(f.send('ArrowDown',first).defaultPrevented,false);
});

test('live result focus is restored only for an identical visible result, without stealing new focus', () => {
  const f=fixture('backup'), old=f.element('a',{dataset:{resultTransfer:'42'}});
  f.page.add(old);old.focus();const saved=f.controller.rememberFocus();
  old.isConnected=false;
  const wrong=f.element('a',{dataset:{resultTransfer:'41'}}), right=f.element('a',{dataset:{resultTransfer:'42'}});
  f.page.add(wrong,right);f.page.query('a[data-result-transfer]',wrong,right);
  wrong.focus();f.controller.restoreFocus(saved);assert.equal(f.doc.activeElement,wrong);
  f.doc.body.focus();f.controller.restoreFocus(saved);assert.equal(f.doc.activeElement,right);
  f.doc.body.focus();right.hidden=true;f.controller.restoreFocus(saved);assert.equal(f.doc.activeElement,f.doc.body);
});
