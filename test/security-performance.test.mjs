import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';

test('security guard isolates login accounts, rejects cross-site writes and unprivileged old imports; ledger cache stays fresh', {timeout: 20000}, async()=>{
  const dir=await mkdtemp(join(tmpdir(),'checkbot-security-'));
  const database=join(dir,'checkbot.sqlite'), password='security-test-password';
  const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:'0',HOST:'127.0.0.1',
    CHECKBOT_DB:database,CHECKBOT_ADMIN_USER:'admin',CHECKBOT_ADMIN_PASSWORD:password},stdio:['ignore','pipe','inherit']});
  const exited=once(server,'exit');
  try{
    const [output]=await once(server.stdout,'data');
    const base='http://127.0.0.1:'+String(output).match(/127\.0\.0\.1:(\d+)/)[1];
    async function req(path,cookie,data,method=data===undefined?'GET':'POST',headers={}){
      const response=await fetch(base+path,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(data!==undefined?{'Content-Type':'application/json'}:{}),...headers},
        body:data===undefined?undefined:JSON.stringify(data)});
      const result=response.headers.get('content-type')?.includes('application/json')?await response.json():await response.text();
      return {status:response.status,headers:response.headers,body:result,cookie:response.headers.get('set-cookie')?.split(';')[0]};
    }
    const login=async username=>(await req('/api/login',null,{username,password})).cookie;
    for(let i=0;i<10;i++)assert.equal((await req('/api/login',null,{username:'not-existing-user',password:'incorrect-password'})).status,401);
    const limited=await req('/api/login',null,{username:'not-existing-user',password:'incorrect-password'});
    assert.equal(limited.status,429);assert.ok(Number(limited.headers.get('retry-after'))>0);
    const admin=await login('admin');assert.ok(admin);
    assert.equal((await req('/api/users',admin,{username:'clerk',name:'clerk',password})).status,201);
    const clerk=await login('clerk');
    assert.equal((await req('/api/backup/import',clerk,{version:0,transfers:[]})).status,403);
    assert.equal((await req('/api/transfers',admin,{sender:'a',recipient:'b',amount:'1'},'POST',{Origin:'https://example.invalid'})).status,403);
    assert.equal((await req('/api/transfers',admin,{sender:'a',recipient:'b',amount:'1'},'POST',{Origin:base,'Sec-Fetch-Site':'cross-site'})).status,403);
    const newTransfer=await req('/api/transfers',admin,{sender:'a',recipient:'b',amount:'1'},'POST',{Origin:base,'Sec-Fetch-Site':'same-origin'});
    assert.equal(newTransfer.status,201);
    const id=newTransfer.body.id;
    // Force the snapshot above the compression threshold.
    for(let i=0;i<6;i++)assert.equal((await req('/api/transfers/'+id+'/receipts',admin,{amount:'1'})).status,201);
    const zipped=await req('/api/transfers',clerk,undefined,'GET',{'Accept-Encoding':'gzip'});
    assert.equal(zipped.status,200);assert.equal(zipped.headers.get('content-encoding'),'gzip');
    assert.equal(zipped.headers.get('cache-control'),'no-store');
    const plain=await req('/api/transfers',admin,undefined,'GET',{'Accept-Encoding':'gzip;q=0'});
    assert.equal(plain.headers.get('content-encoding'),null);assert.deepEqual(plain.body,zipped.body);
    assert.equal(plain.body[0].receipts.length,6);
    await req('/api/transfers/'+id+'/receipts',admin,{amount:'1'});
    const fresh=await req('/api/transfers',clerk);assert.equal(fresh.body[0].receipts.length,7);
    // External maintenance writes also invalidate the snapshot.
    const db=new DatabaseSync(database);
    db.prepare('UPDATE transfers SET sender = ? WHERE id = ?').run('updated externally',id);db.close();
    assert.equal((await req('/api/transfers',admin)).body[0].sender,'updated externally');
    await req('/api/transfers/'+id,admin,{},'DELETE');
    assert.deepEqual((await req('/api/transfers',clerk)).body,[]);
    const css=await req('/style.css');assert.equal(css.status,200);assert.ok(css.headers.get('etag'));
    const validated=await req('/style.css',null,undefined,'GET',{'If-None-Match':css.headers.get('etag')});
    assert.equal(validated.status,304);assert.equal(validated.body,'');
    assert.equal((await req('/')).headers.get('cache-control'),'no-store');
  }finally{server.kill();await exited;await rm(dir,{recursive:true,force:true});}
});

test('ledger window shows recent 150, expands for older links, and keeps chronological order',async()=>{
  const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const ctx=vm.createContext({});
  vm.runInContext(source.slice(source.indexOf('function byRegistration('),source.indexOf('function datedEntries(')),ctx);
  vm.runInContext(source.slice(source.indexOf('function ledgerWindow('),source.indexOf('function createLedgerCard(')),ctx);
  const transfers=Array.from({length:350},(_,i)=>({id:350-i,created:'2026-12-27T00:00:00.000Z'}));
  const recent=ctx.ledgerWindow(transfers,150);assert.equal(recent.entries.length,150);assert.equal(recent.remaining,200);
  assert.equal(recent.entries[0].id,201);assert.equal(recent.entries.at(-1).id,350);
  const more=ctx.ledgerWindow(transfers,300);assert.equal(more.entries[0].id,51);
  const deepLink=ctx.ledgerWindow(transfers,150,42);assert.equal(deepLink.entries[0].id,42);assert.equal(deepLink.limit,309);
  assert.equal(ctx.ledgerWindow(transfers.filter(t=>t.id<10),150).entries.length,9);
  // Unchanged DOM nodes stay in place; only replacements/inserts are moved.
  const a={},b={},c={},newB={};const children=[a,b,c];let moves=0;
  const list={get children(){return children;},get firstElementChild(){return children[0]??null;},insertBefore(child,cursor){moves++;const i=children.indexOf(child);if(i>=0)children.splice(i,1);const j=cursor?children.indexOf(cursor):children.length;children.splice(j,0,child);}};
  for(const child of [a,b,c,newB])Object.defineProperties(child,{nextElementSibling:{get(){return children[children.indexOf(child)+1]??null;}},remove:{value:()=>children.splice(children.indexOf(child),1)}});
  ctx.reconcileLedgerNodes(list,[a,newB,c]);assert.deepEqual(children,[a,newB,c]);assert.equal(moves,1);
  ctx.reconcileLedgerNodes(list,[a,newB,c]);assert.equal(moves,1);
  assert.match(source,/const ledgerPageSize = 150/);
});

test('ordinary reads and writes have bounded deadlines; existing abort and no automatic write retry remain',async()=>{
  const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  assert.match(source,/slowOperation \? 180000 : options\.method && options\.method !== 'GET' \? 45000 : 25000/);
  assert.match(source,/finally \{\s*clearTimeout\(deadline\);\s*signal\?\.removeEventListener/);
  assert.match(source,/قبل از تلاش دوباره، بررسی کنید که تغییر ثبت نشده باشد/);
});
