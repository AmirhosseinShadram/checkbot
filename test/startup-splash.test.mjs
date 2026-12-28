import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startStartupSplash } from '../public/startup-splash.js';

function fixture({ loaded = true, hidden = false, failed = false } = {}) {
  class Element {
    constructor() { this.events = new Map(); this.hidden = true; }
    addEventListener(name, fn) { this.events.set(name, fn); }
    removeEventListener(name, fn) { if (this.events.get(name) === fn) this.events.delete(name); }
    fire(name) { this.events.get(name)?.(); }
  }
  const doc = new Element(), layer = new Element(), art = new Element();
  doc.hidden = hidden;
  art.complete = loaded;
  art.naturalWidth = loaded && !failed ? 1672 : 0;
  const elements = { 'startup-splash': layer, 'startup-splash-art': art };
  doc.getElementById = id => elements[id];
  let callback, delay, finished = 0;
  const win = { setTimeout(fn, ms) { callback = fn; delay = ms; return 1; }, clearTimeout() { callback = undefined; } };
  const splash = startStartupSplash({ doc, win, onFinish: () => { finished++; } });
  return { doc, layer, art, splash, tick: () => callback?.(), delay, finished: () => finished };
}

test('splash shows the cached one-line artwork and closes after 1.5 seconds exactly once', () => {
  const f = fixture();
  assert.equal(f.splash.active, true);
  assert.equal(f.layer.hidden, false);
  assert.equal(f.art.hidden, false);
  assert.equal(f.delay, 1500);
  f.tick(); f.tick(); f.layer.fire('click'); f.doc.fire('keydown');
  assert.equal(f.layer.hidden, true);
  assert.equal(f.splash.active, false);
  assert.equal(f.finished(), 1);
  assert.equal(f.doc.events.size, 0);
  assert.equal(f.art.events.size, 0);
});

test('slow or failed images never extend startup or show replacement text', () => {
  const f = fixture({ loaded:false });
  assert.equal(f.art.hidden,true);
  f.art.complete=true; f.art.naturalWidth=1672; f.art.fire('load');
  assert.equal(f.art.hidden,false);
  f.tick(); assert.equal(f.finished(),1);
  const bad = fixture({ failed:true });
  assert.equal(bad.layer.hidden,true);
  assert.equal(bad.splash.active,false);
  const error = fixture({loaded:false});
  error.art.fire('error');
  assert.equal(error.layer.hidden,true);
  assert.equal(error.finished(),1);
});

test('tap, keyboard or hiding the tab dismiss promptly without leaving timers or listeners', () => {
  for (const dismiss of [f=>f.layer.fire('click'),f=>f.doc.fire('keydown'), f=>{f.doc.hidden=true; f.doc.fire('visibilitychange');}]) {
    const f=fixture({loaded:false}); dismiss(f);
    f.tick(); f.art.complete=true; f.art.naturalWidth=1672; f.art.fire('load');
    assert.equal(f.layer.hidden,true);
    assert.equal(f.splash.active,false);
    assert.equal(f.finished(),1);
  }
  const background=fixture({hidden:true});assert.equal(background.splash.active,false);assert.equal(background.layer.hidden,true);
});

test('splash is only bootstrapped at entry, guides wait, and support keeps company information without the official notice', () => {
  const read = path => readFileSync(new URL('../'+path,import.meta.url));
  const html=read('public/index.html').toString();
  const app=read('public/app.js').toString();
  const css=read('public/style.css').toString();
  const server=read('server.mjs').toString();
  assert.doesNotMatch(html,/id="startup-splash-text"/);
  assert.match(html,/alt="چک‌بات؛ نظم در حواله‌ها، آرامش در حسابداری"/);
  assert.match(html,/<link rel="preload" as="image" href="\/icons\/checkbot-slogan\.webp">/);
  assert.match(html,/src="\/icons\/checkbot-slogan\.webp"/);
  assert.equal([...app.matchAll(/startupSplash = startStartupSplash\(/g)].length,1);
  assert.ok(app.indexOf('startupSplash = startStartupSplash(')<app.indexOf("api('me').then(showWorkspace)"));
  assert.match(app,/busy: \(\) => Boolean\(startupSplash\?\.active/);
  assert.match(app,/onFinish: \(\) => \{ if \(workspaceUser && !workspace.hidden\) sectionGuide.schedule\(\); \}/);
  const startupCSS = css.slice(css.indexOf('/* Static startup artwork:'));
  assert.doesNotMatch(startupCSS,/animation\s*:|@keyframes|transition\s*:|mask-image\s*:/);
  assert.match(server,/\['\/startup-splash\.js', \['startup-splash\.js', 'text\/javascript'\]\]/);
  assert.match(server,/\['\/icons\/checkbot-slogan\.webp', \['icons\/checkbot-slogan\.webp', 'image\/webp'\]\]/);
  const art=read('public/icons/checkbot-slogan.webp');
  assert.equal(art.subarray(0,4).toString(),'RIFF');
  assert.equal(art.subarray(8,12).toString(),'WEBP');
  assert.ok(art.length<150000);
  const support=html.match(/<main id="app-order"[\s\S]*?<\/main>/)[0];
  assert.match(support,/نوآوران فناوری پیشگام سپید/);
  assert.match(support,/۱۴۰۱۴۴۳۴۷۷۸/);
  assert.match(support,/href="tel:\+989337526055"/);
  assert.doesNotMatch(support,/rrk\.ir|مشاهده آگهی تأسیس/);
});

test('installed app retains its original icon and gives common iPhone portrait sizes a static startup image', () => {
  const read = path => readFileSync(new URL('../'+path,import.meta.url));
  const html=read('public/index.html').toString();
  const server=read('server.mjs').toString();
  const manifest=JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(manifest.id,'/');
  assert.equal(manifest.name,'چک‌بات');
  assert.equal(manifest.short_name,'چک‌بات');
  assert.equal(manifest.start_url,'/');
  assert.equal(manifest.display,'standalone');
  assert.ok(manifest.icons.some(icon=>icon.src.startsWith('/icons/checkbot-192.png')));
  assert.ok(manifest.icons.some(icon=>icon.src.startsWith('/icons/checkbot-512.png')));
  const links=[...html.matchAll(/rel="apple-touch-startup-image" href="(\/startup\/(\d+)x(\d+)\.png)" media="\(device-width: (\d+)px\) and \(device-height: (\d+)px\) and \(-webkit-device-pixel-ratio: (\d+)\) and \(orientation: portrait\)"/g)];
  assert.equal(links.length,12);
  for(const [,url,w,h,dw,dh,dpr] of links) {
    assert.equal(Number(w),Number(dw)*Number(dpr)); assert.equal(Number(h),Number(dh)*Number(dpr));
    const img=read('public'+url);
    assert.deepEqual([...img.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    assert.equal(img.readUInt32BE(16),Number(w)); assert.equal(img.readUInt32BE(20),Number(h));
    assert.ok(img.length<350000);
    assert.ok(server.includes("['"+url+"', ['"+url.slice(1)+"', 'image/png']]"));
  }
});
