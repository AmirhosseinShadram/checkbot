import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('daily checklist deduplicates recipients, shares ticks per shop/day and resets stale sums', { timeout: 15000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'checkbot-checklist-'));
  const dbPath = join(folder, 'data.sqlite');
  const password = 'checklist-test-password';
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', CHECKBOT_DB: dbPath,
      CHECKBOT_ADMIN_USER: 'admin', CHECKBOT_ADMIN_PASSWORD: password,
      CHECKBOT_SUPERADMIN_USER: 'superadmin', CHECKBOT_SUPERADMIN_PASSWORD: password },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(server, 'exit');
  try {
    const port = await Promise.race([
      once(server.stdout, 'data').then(([output]) => String(output).match(/127\.0\.0\.1:(\d+)/)?.[1]),
      exited.then(([code]) => { throw Error('Server exited: ' + code); }),
    ]);
    const base = 'http://127.0.0.1:' + port;
    async function request(path, cookie, { data, method = data === undefined ? 'GET' : 'POST', status = 200 } = {}) {
      const response = await fetch(base + '/api/' + path, { method,
        headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: JSON.stringify(data) });
      assert.equal(response.status, status, method + ' ' + path);
      return { result: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    const login = async username => (await request('login', null, { data: { username, password } })).cookie;
    const admin = await login('admin');
    const root = await login('superadmin');
    await request('users', admin, { data: { username: 'clerk', password, name: 'clerk' }, status: 201 });
    const clerk = await login('clerk');
    await request('shops', root, { data: { username: 'other', password, name: 'other', shopName: 'other shop' }, status: 201 });
    const other = await login('other');
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', dateStyle: 'short' }).format(new Date());
    const yesterday = new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10);
    const list = async (cookie, date = day) => (await request('daily-checklist?day=' + date, cookie)).result;
    const mark = async (cookie, entry, date = day, completed = true, status = 200) =>
      (await request('daily-checklist', cookie, { data: { day: date, key: entry.key, fingerprint: entry.fingerprint, completed }, status })).result;
    const transfer = async (cookie, recipient, withReceipt = true) => {
      const { result: { id } } = await request('transfers', cookie, { data: { sender: 'فقط طرف اول', recipient, amount: '100' }, status: 201 });
      if (!withReceipt) return { id };
      const { result: receipt } = await request('transfers/' + id + '/receipts', cookie, { data: { amount: '10' }, status: 201 });
      return { id, receipt: receipt.id };
    };
    const first = await transfer(admin, 'علي كريمي');
    await transfer(clerk, 'علی کریمی');
    await transfer(admin, 'علی کریمی پور');
    const empty = await transfer(admin, 'بدون فیش', false);
    const emptyDuplicate = await transfer(clerk, 'بدون فیش', false);
    const oldEmpty = await transfer(admin, 'بدون فیش دیروز', false);
    const historic = await transfer(admin, 'علی کریمی');
    // Simulate older receipt timestamps without affecting the current day's totals.
    const db = new DatabaseSync(dbPath);
    db.prepare('UPDATE receipts SET created = ? WHERE id = ?').run(yesterday + 'T12:00:00.000Z', historic.receipt);
    db.prepare('UPDATE transfers SET created = ? WHERE id = ?').run(yesterday + 'T12:00:00.000Z', oldEmpty.id);
    db.close();
    await transfer(other, 'علی کریمی');
    await request('daily-checklist?day=' + day, root, { status: 403 });
    await request('daily-checklist?day=' + day, null, { status: 401 });
    await request('daily-checklist?day=2026-02-31', admin, { status: 400 });
    const rows = await list(admin);
    assert.deepEqual(rows.map(row => row.key).sort(), ['علی کریمی', 'علی کریمی پور', 'بدون فیش'].sort());
    assert.ok(rows.every(row => !row.completed));
    assert.deepEqual((await list(admin, yesterday)).map(row => row.key).sort(), ['علی کریمی', 'بدون فیش دیروز'].sort());
    assert.equal((await list(other)).some(row => row.key === 'بدون فیش'), false);
    const emptyEntry = rows.find(row => row.key === 'بدون فیش');
    await mark(admin, emptyEntry);
    assert.equal((await list(clerk)).find(row => row.key === 'بدون فیش').completed, true);
    assert.equal((await list(clerk)).find(row => row.key === 'بدون فیش').completedBy, 'مدیر سامانه');
    const { result: emptyReceipt } = await request('transfers/' + empty.id + '/receipts', clerk, { data: { amount: '10' }, status: 201 });
    assert.equal((await list(admin)).find(row => row.key === 'بدون فیش').completed, false);
    assert.equal((await list(admin)).find(row => row.key === 'بدون فیش').completedBy, null);
    await mark(clerk, emptyEntry, day, true, 409);
    await request('receipts/' + emptyReceipt.id, clerk, { method: 'DELETE', data: {} });
    assert.equal((await list(admin)).find(row => row.key === 'بدون فیش').completed, false);
    await request('transfers/' + empty.id, clerk, { method: 'DELETE', data: {} });
    assert.ok((await list(admin)).some(row => row.key === 'بدون فیش'));
    await request('transfers/' + emptyDuplicate.id, clerk, { method: 'DELETE', data: {} });
    assert.ok(!(await list(admin)).some(row => row.key === 'بدون فیش'));
    // A transfer from yesterday still belongs to today once it receives a receipt.
    await request('transfers/' + oldEmpty.id + '/receipts', clerk, { data: { amount: '10' }, status: 201 });
    assert.ok((await list(admin)).some(row => row.key === 'بدون فیش دیروز'));
    const key = 'علی کریمی';
    const find = rows => rows.find(row => row.key === key);
    const previous = find(rows);
    await mark(admin, previous);
    const shared = await list(clerk);
    assert.equal(find(shared).completed, true);
    assert.equal(find(shared).completedBy, 'مدیر سامانه');
    await mark(clerk, previous);
    assert.equal(find(await list(admin)).completedBy, 'مدیر سامانه'); // duplicate tick keeps actual actor
    await transfer(clerk, 'علی کریمی', false);
    assert.equal(find(await list(admin)).fingerprint, previous.fingerprint);
    assert.equal(find(await list(admin)).completed, true);
    assert.equal(shared.at(-1).key, key);
    assert.equal(find(await list(other)).completed, false);
    assert.equal(find(await list(other)).completedBy, null);
    assert.equal(find(await list(admin, yesterday)).completed, false);
    await mark(clerk, find(await list(admin, yesterday)), yesterday);
    await request('receipts/' + first.receipt, clerk, { method: 'PATCH', data: { amount: '12' } });
    await mark(clerk, previous, day, true, 409);
    const updated = find(await list(admin));
    assert.equal(updated.completed, false);
    assert.equal(updated.completedBy, null);
    assert.notEqual(updated.fingerprint, previous.fingerprint);
    assert.equal(find(await list(admin, yesterday)).completed, true);
    await mark(admin, updated);
    await mark(clerk, find(await list(clerk)), day, false);
    assert.equal(find(await list(admin)).completed, false);
    assert.equal(find(await list(admin)).completedBy, null);
    await mark(clerk, find(await list(clerk)));
    assert.equal(find(await list(admin)).completedBy, 'clerk');
    await mark(admin, find(await list(admin)), day, false);
    const second = await transfer(admin, 'علی کریمی');
    await mark(admin, find(await list(admin)));
    await request('receipts/' + second.receipt, clerk, { method: 'DELETE', data: {} });
    assert.equal(find(await list(admin)).completed, false);
    await mark(admin, find(await list(admin)));
    const legacy = new DatabaseSync(dbPath);
    legacy.prepare('UPDATE daily_checklist SET completed_by = NULL WHERE day = ? AND recipient_key = ?').run(day, key);
    legacy.close();
    const oldTick = find(await list(admin));
    assert.equal(oldTick.completed, true);
    assert.equal(oldTick.completedBy, null);
  } finally {
    server.kill();
    await exited;
    await rm(folder, { recursive: true, force: true });
  }
});

test('checklist UI ignores a stale polling response after a tick is saved', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function refreshDailyChecklist(signal)');
  const end = source.indexOf('async function openDailyRecipient(', start);
  const responses = [];
  const rendered = [];
  const entry = { key: 'رضا', fingerprint: 'old', completed: false };
  const ctx = vm.createContext({
    checklistShownDay: '2026-12-27', workspacePath: '/list', renderChecklistDate: () => {}, sessionGeneration: 1, dailyChecklistSaving: false, dailyChecklistSequence: 0,
    dailyChecklistEntries: [entry], liveConnected: false,
    $: () => ({ open: true }), dailyChecklistStatus: () => {}, notify: () => {},
    getPageData: () => new Promise(resolve => responses.push(resolve)),
    api: async (_, data) => [{ ...entry, completed: data.completed }],
    renderDailyChecklist: entries => rendered.push(entries),
  });
  vm.runInContext(source.slice(start, end), ctx);
  const old = ctx.refreshDailyChecklist();
  await ctx.saveDailyChecklist(entry);
  responses[0]([entry]);
  await old;
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0][0].completed, true);
  responses[1]([{ ...entry, completed: true }]);
});

test('opening a recipient clears other filters and uses an exact name match', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function openDailyRecipient(');
  const end = source.indexOf('function selectDailyChecklistDay(', start);
  const fields = ['sender', 'description', 'recipient'].map(name => ({ name, value: 'old', dataset: { selectedContact: 'old' } }));
  let loaded = 0, scrolled = 0;
  const output = { replaceChildren() {}, scrollIntoView() { scrolled++; } };
  const ctx = vm.createContext({
    checklistShownDay: '2026-12-26', shownDay: '2026-12-26', dailySelectedDay: '', sessionGeneration: 1, workspacePath: '/list',
    dayKey: { format: () => '2026-12-27' }, URL, location: { origin: 'https://example.test' },
    $: () => output,
    dailySearchFields: fields, dailyPartySuggestions: [], node: () => ({}),
    navigateWorkspace: async (url, mode) => { assert.equal(url.pathname, '/reports'); assert.equal(mode, 'push'); loaded++; ctx.workspacePath = '/reports'; },
  });
  vm.runInContext(source.slice(start, end), ctx);
  await ctx.openDailyRecipient('رضا');
  assert.equal(ctx.dailySelectedDay, '2026-12-26');
  assert.deepEqual(fields.map(field => field.value), ['', '', 'رضا']);
  assert.deepEqual(fields.map(field => field.dataset.selectedContact), [undefined, undefined, 'رضا']);
  assert.equal(loaded, 1);
  assert.equal(scrolled, 1);
});

test('checklist date selection does not change the daily totals date', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const elements = new Map();
  const ctx = vm.createContext({
    checklistSelectedDay: '2026-12-26', checklistShownDay: '2026-12-27',
    shownDay: '2026-12-27', dailySelectedDay: '', dailyChecklistSequence: 4, dailyChecklistEntries: [],
    dayKey: { format: () => '2026-12-27' }, solarDate: { format: date => date.toISOString().slice(0, 10) },
    $: key => { if (!elements.has(key)) elements.set(key, { dataset: {}, replaceChildren() {}, querySelector: () => ({}) }); return elements.get(key); },
  });
  vm.runInContext(source.slice(source.indexOf('function renderChecklistDate('), source.indexOf('function dailyChecklistStatus(')), ctx);
  ctx.renderChecklistDate();
  assert.equal(ctx.checklistShownDay, '2026-12-26');
  assert.equal(ctx.dailyChecklistSequence, 5);
  assert.equal(ctx.dailyChecklistEntries, null);
  assert.equal(ctx.shownDay, '2026-12-27');
  assert.equal(ctx.dailySelectedDay, '');
  ctx.checklistSelectedDay = '';
  ctx.renderChecklistDate();
  assert.equal(ctx.checklistShownDay, '2026-12-27');
});

test('existing database migration preserves old tick without inventing an actor', { timeout: 15000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'checkbot-checklist-migrate-'));
  const dbPath = join(folder, 'data.sqlite');
  const password = 'migrate-checklist-password';
  let server, exited, base;
  async function start() {
    server = spawn(process.execPath, ['server.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', CHECKBOT_DB: dbPath,
        CHECKBOT_ADMIN_USER: 'admin', CHECKBOT_ADMIN_PASSWORD: password },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    exited=once(server,'exit');
    const [output]=await once(server.stdout,'data');
    base='http://127.0.0.1:'+String(output).match(/127\.0\.0\.1:(\d+)/)[1]+'/api/';
  }
  async function stop() { if (server) {server.kill();await exited;server=null;} }
  let cookie;
  async function req(path,data,status=200) {
    const response=await fetch(base+path,{method:data?'POST':'GET',headers:{...(cookie?{Cookie:cookie}:{}),...(data?{'Content-Type':'application/json'}:{})},body:data?JSON.stringify(data):undefined});
    assert.equal(response.status,status);
    if(path==='login')cookie=response.headers.get('set-cookie').split(';')[0];
    return response.json();
  }
  try {
    await start();
    await req('login',{username:'admin',password});
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',dateStyle:'short'}).format(new Date());
    await req('transfers',{sender:'رضا',recipient:'علی',amount:'100'},201);
    const [entry]=await req('daily-checklist?day='+day);
    await req('daily-checklist',{day,key:entry.key,fingerprint:entry.fingerprint,completed:true});
    await stop();
    const db=new DatabaseSync(dbPath);
    db.exec('ALTER TABLE daily_checklist DROP COLUMN completed_by');
    db.close();
    await start();
    const [old]=await req('daily-checklist?day='+day);
    assert.equal(old.completed,true);assert.equal(old.completedBy,null);
    assert.equal(old.fingerprint,entry.fingerprint);
    await req('daily-checklist',{day,key:entry.key,fingerprint:entry.fingerprint,completed:false});
    const [marked]=await req('daily-checklist',{day,key:entry.key,fingerprint:entry.fingerprint,completed:true,completedBy:'نام جعلی'});
    assert.equal(marked.completedBy,'مدیر سامانه');
  } finally {await stop();await rm(folder,{recursive:true,force:true});}
});

test('checklist actor is displayed on the same row only when known and marked', async () => {
  const {readFileSync}=await import('node:fs');
  const vm=await import('node:vm');
  const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');
  function node(tag,text,className){
    return {tag,text,className,dataset:{},children:[],setAttribute(){},addEventListener(){},append(...children){this.children.push(...children);}};
  }
  const list={replaceChildren(...children){this.children=children;}},count={};
  const ctx=vm.createContext({node,document:{activeElement:null},dailyChecklistEntries:null,
    $:id=>id==='#daily-checklist-list'?list:count,number:{format:String},dailyChecklistStatus(){}});
  vm.runInContext(source.slice(source.indexOf('function renderDailyChecklist('),source.indexOf('async function refreshDailyChecklist(')),ctx);
  ctx.renderDailyChecklist([{key:'1',name:'رضا',completed:true,completedBy:'محمد'},
    {key:'2',name:'علی',completed:false,completedBy:null},{key:'3',name:'قدیمی',completed:true,completedBy:null}]);
  assert.equal(list.children[0].children.length,3);
  assert.equal(list.children[0].children[2].className,'daily-checklist-actor');
  assert.equal(list.children[0].children[2].text,'محمد');
  assert.equal(list.children[1].children.length,2);
  assert.equal(list.children[2].children.length,2);
  assert.match(css,/\.daily-checklist-row\s*\{[^}]*grid-template-columns: auto minmax\(0, 1fr\) minmax\(0, auto\)/);
  assert.match(css,/\.daily-checklist-actor\s*\{[^}]*font-size: \.75rem/);
});
