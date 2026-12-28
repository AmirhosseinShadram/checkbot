import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sectionGuides, guideKey, canGuide, createGuideHistory, spotlightBox, guidePlacement, setupSectionGuide } from '../public/section-guide.js';

const user = { id: 42, role: 'accountant' };
const admin = { id: 1, role: 'admin' };
const superadmin = { id: 2, role: 'superadmin' };
const canOpenFor = role => path => role === 'superadmin'
  ? ['/shops','/settings','/settings/appearance','/settings/system-backup'].includes(path)
  : path !== '/shops' && (path !== '/settings/system-backup' || role === 'admin');
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const view = rect(0, 0, 360, 700);

test('all application screens, and only authorized lessons, are represented', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const pages = [...html.matchAll(/<main id="([^"]+)"/g)].map(m => m[1]).filter(id => !['login', 'app-order'].includes(id));
  assert.deepEqual(Object.keys(sectionGuides).sort(), pages.sort());
  for (const guide of Object.values(sectionGuides)) {
    assert.ok(guide.steps.length >= 2);
    for (const step of guide.steps) {
      assert.ok(step.title && step.body && step.target);
      for (const id of step.target.matchAll(/#([\w-]+)/g)) assert.match(html, new RegExp('id="' + id[1] + '"'));
    }
  }
  assert.deepEqual(Object.keys(sectionGuides).filter(page => canGuide(superadmin, page, canOpenFor(superadmin.role))).sort(),
    ['appearance-settings','settings','shops','system-backup']);
  for (const page of ['users','shops','system-backup']) assert.equal(canGuide(user, page, canOpenFor(user.role)), false);
  assert.equal(canGuide(admin, 'users', canOpenFor(admin.role)), true);
  assert.equal(canGuide(admin, 'system-backup', canOpenFor(admin.role)), true);
  assert.equal(canGuide(null, 'ledger', () => true), false);
  assert.equal(canGuide(user, 'missing', () => true), false);
  assert.equal(canGuide(admin, 'app-order', () => true), false);
});

test('history is versioned per account, role and section without names', () => {
  const map = new Map();
  const history = createGuideHistory(() => ({ getItem: k => map.get(k), setItem: (k,v) => map.set(k,v) }));
  const key = guideKey({ ...user, name: 'private' }, 'ledger');
  assert.equal(key, 'checkbot:guide:v1:42:accountant:ledger');
  assert.equal(history.has(key), false);
  history.mark(key);
  assert.equal(history.has(key), true);
  assert.equal(history.has(guideKey({ ...user,id:43 }, 'ledger')), false);
  assert.equal(history.has(guideKey({ ...user,role:'admin' }, 'ledger')), false);
  assert.equal(history.has(guideKey(user, 'daily')), false);
  assert.equal(createGuideHistory(() => ({ getItem: k => map.get(k) })).has(key), true);
  const unavailable = createGuideHistory(() => { throw Error('storage blocked'); });
  unavailable.mark(key);
  assert.equal(unavailable.has(key), true);
});

test('spotlight geometry is clipped and tutorial card uses the larger clear area', () => {
  assert.deepEqual(spotlightBox(view, rect(-10, 30, 80, 40)), {left:0,top:24,width:76,height:52});
  assert.equal(spotlightBox(view, rect(-50, -50, 20, 20)), null);
  assert.equal(spotlightBox(view, null), null);
  assert.equal(guidePlacement(view, spotlightBox(view, rect(50, 40, 150, 50)), 220), 'bottom');
  assert.equal(guidePlacement(view, spotlightBox(view, rect(50, 620, 150, 50)), 220), 'top');
  assert.equal(guidePlacement(view, null, 220), 'center');
});

function fixture({desktop = true, page = 'ledger', account = user} = {}) {
  let context = { user: account, page }, busy = false, nested = false;
  const timer = new Map(), frames = new Map(), storage = new Map(), elements = new Map(), targets = new Map(), moves = [], scrolls = [];
  let serial = 0, doc;
  class Element {
    constructor(id = '') {
      this.id = id; this.hidden = false; this.disabled = false; this.isConnected = true;
      this.open = false; this.dataset = {}; this.style = {}; this.children = []; this.events = {};
      this.classList = { add() {}, toggle() {} };
      this.bounds = id === 'section-guide' ? view : rect(40, 90, 130, 80);
    }
    addEventListener(type, fn) { (this.events[type] ??= []).push(fn); }
    emit(type, event = {}) { this.events[type]?.forEach(fn => fn(event)); }
    focus() { doc.activeElement = this; }
    matches() { return !!this.editor; }
    closest() { return this.hidden ? this : null; }
    getClientRects() { return this.hidden ? [] : [this.bounds]; }
    getBoundingClientRect() { return this.bounds; }
    scrollIntoView() { this.scrolled = true; }
    replaceChildren(...kids) { this.children = kids; }
    append(...kids) { this.children.push(...kids); }
    querySelector() { return this.children[0]; }
    click() { if (!this.disabled) this.emit('click'); }
    showModal() { this.open = true; }
    close() { this.open = false; this.emit('close'); }
  }
  const get = selector => {
    if (!elements.has(selector)) elements.set(selector, new Element(selector.slice(1)));
    return elements.get(selector);
  };
  doc = {
    activeElement: new Element('before'),
    querySelector: s => s === 'dialog[open]' ? (nested || get('#section-guide').open ? get('#section-guide') : null) : get(s),
    querySelectorAll: selector => targets.get(selector) ?? [],
    createElement: tag => new Element(tag),
  };
  const win = {
    scrollX: 0, scrollY: 123,
    localStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v) },
    setTimeout: fn => { const k = ++serial; timer.set(k,fn); return k; },
    clearTimeout: k => timer.delete(k),
    requestAnimationFrame: fn => { const k = ++serial; frames.set(k,fn); return k; },
    cancelAnimationFrame: k => frames.delete(k),
    addEventListener() {}, removeEventListener() {},
    scrollTo: (...args) => scrolls.push(args),
  };
  const guide = setupSectionGuide({
    doc, win, desktop, getContext: () => context,
    canOpen: path => canOpenFor(context?.user.role)(path),
    navigate: (guide, meta) => moves.push([guide, meta]),
    busy: () => busy,
  });
  const run = () => { const work = [...timer.values()]; timer.clear(); work.forEach(fn => fn()); };
  return { guide, get, doc, storage, targets, Element, moves, scrolls, timer, frames,
    enter(next) { context = next; guide.schedule(); run(); },
    start() { guide.schedule(); run(); },
    busy: val => busy = val, nested: val => nested = val,
    dialog: get('#section-guide'),
    select(label) { const option = get('#guide-options').children.find(b => b.textContent === label); assert.ok(option); option.click(); },
  };
}

test('automatic tour steps, keyboard hints, finish and one-time behavior', () => {
  const f = fixture(), initialFocus = f.doc.activeElement;
  const target = new f.Element('target');
  f.targets.set('#new-transfer', [target]);
  f.start();
  assert.equal(f.dialog.open, true);
  assert.equal(f.get('#guide-title').textContent, 'ثبت حواله جدید');
  assert.match(f.get('#guide-keyboard').textContent, /Ctrl/);
  assert.equal(f.get('#guide-previous').disabled, true);
  assert.equal(f.get('#guide-spotlight').hidden, false);
  f.get('#guide-next').click();
  assert.equal(f.get('#guide-title').textContent, 'باز کردن حواله');
  f.get('#guide-previous').click();
  assert.equal(f.get('#guide-title').textContent, 'ثبت حواله جدید');
  for (let i=0;i<sectionGuides.ledger.steps.length;i++) f.get('#guide-next').click();
  assert.equal(f.dialog.open, false);
  assert.equal(f.doc.activeElement, initialFocus);
  assert.deepEqual(f.scrolls, [[0,123]]);
  assert.equal(f.storage.get(guideKey(user,'ledger')), 'done');
  assert.equal(f.frames.size, 0);
  f.start();
  assert.equal(f.dialog.open, false);
  f.enter({user,page:'daily'});
  assert.equal(f.dialog.open, true);
});

test('skip and Esc remember only the current lesson; mobile hides keyboard hints', () => {
  const f = fixture({desktop:false});
  f.start();
  assert.equal(f.get('#guide-keyboard').hidden, true);
  f.get('#guide-skip').click();
  assert.equal(f.storage.get(guideKey(user,'ledger')), 'done');
  f.enter({user,page:'daily'});
  let prevented = false;
  f.dialog.emit('cancel', {preventDefault(){ prevented = true; }});
  assert.equal(prevented, true);
  assert.equal(f.storage.get(guideKey(user,'daily')), 'done');
  f.enter({user:{...user,id:43},page:'daily'});
  assert.equal(f.dialog.open, true);
});

test('modal, busy screen or typed draft prevents interruption; reset cancels queued tour', () => {
  const f = fixture();
  f.nested(true); f.start(); assert.equal(f.dialog.open,false);
  f.nested(false); f.busy(true); f.start(); assert.equal(f.dialog.open,false);
  f.busy(false); f.doc.activeElement.editor = true; f.doc.activeElement.value = 'draft';
  f.start(); assert.equal(f.dialog.open,false);
  f.doc.activeElement.value = ''; f.start(); assert.equal(f.dialog.open,true);
  f.dialog.close(); assert.equal(f.storage.size,0);
  f.guide.schedule(); assert.equal(f.timer.size,1);
  f.guide.reset(); assert.equal(f.timer.size,0); assert.equal(f.frames.size,0);
  f.start(); assert.equal(f.dialog.open,true);
});

test('library replay is allowed even after finishing a lesson, with role filtering', () => {
  const f = fixture();
  f.start(); f.get('#guide-skip').click();
  f.enter({user,page:'settings'}); f.get('#guide-skip').click();
  f.get('#open-guide').click();
  assert.equal(f.get('#guide-title').textContent,'راهنمای استفاده');
  assert.ok(!f.get('#guide-options').children.some(b=>['مدیریت کاربران','مدیریت مغازه‌ها','بک‌آپ و بازیابی'].includes(b.textContent)));
  f.select('حواله‌ها');
  assert.equal(f.moves[0][0],sectionGuides.ledger);
  assert.equal(f.moves[0][1].alreadyThere,false);
  f.enter({user,page:'ledger'});
  assert.equal(f.dialog.open,true);
});

test('prerequisite lessons wait for an actual transfer or report day, and never cross accounts', () => {
  const f = fixture({page:'settings'});
  f.get('#open-guide').click(); f.select('فیش‌های حواله');
  f.enter({user,page:'ledger'});
  assert.equal(f.dialog.open,false);
  f.enter({user,page:'detail'});
  assert.equal(f.get('#guide-title').textContent,'ثبت فیش');
  f.get('#guide-skip').click();
  f.enter({user,page:'settings'}); f.get('#guide-skip').click();
  f.get('#open-guide').click(); f.select('حواله‌های هر روز');
  f.enter({user:{...user,id:99},page:'reports'});
  assert.equal(f.get('#guide-title').textContent,'انتخاب بازه گزارش');
});

test('existing visible row is preferred and missing targets fall back safely', () => {
  const f = fixture(), off = new f.Element(), visible = new f.Element();
  off.bounds = rect(20,-300,150,100);
  visible.bounds = rect(20,200,150,100);
  f.targets.set('#new-transfer',[off,visible]);
  f.start();
  assert.equal(f.get('#guide-spotlight').style.top,'194px');
  assert.equal(off.scrolled,undefined);
  f.get('#guide-next').click();
  assert.equal(f.get('#guide-spotlight').hidden,false);
  f.get('#guide-next').click();
  assert.equal(f.get('#guide-spotlight').hidden,true);
  assert.equal(f.dialog.dataset.placement,'center');
});

test('guide assets and lifecycle are wired into the existing application', () => {
  const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
  const html = read('public/index.html');
  assert.match(html, /id="open-guide"/);
  assert.match(html, /<dialog id="section-guide"/);
  const server = read('server.mjs');
  assert.match(server, /\['\/section-guide\.js', \['section-guide\.js', 'text\/javascript'\]\]/);
  const app = read('public/app.js');
  assert.match(app, /import \{ setupSectionGuide \} from '\.\/section-guide\.js'/);
  assert.match(app, /sectionGuide = setupSectionGuide\(/);
  assert.equal([...app.matchAll(/sectionGuide\?\.schedule\(\)/g)].length, 2);
  assert.match(app, /function showLogin\(\) \{\s*sectionGuide\?\.reset\(\)/);
});

test('app opens directly without the promotional startup overlay or native slogan images', () => {
  const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
  assert.doesNotMatch(read('public/index.html'), /startup-splash|apple-touch-startup-image|checkbot-slogan/);
  assert.doesNotMatch(read('public/app.js'), /startupSplash|startStartupSplash/);
  assert.doesNotMatch(read('public/style.css'), /startup-splash/);
  assert.doesNotMatch(read('server.mjs'), /startup-splash|checkbot-slogan|\/startup\/\d+x\d+/);
  const manifest=JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(manifest.id,'/');
  assert.equal(manifest.name,'چک‌بات');
  assert.equal(manifest.start_url,'/');
  assert.equal(manifest.display,'standalone');
  assert.match(read('public/app.js'), /api\('me'\).then\(showWorkspace\)/);
});
