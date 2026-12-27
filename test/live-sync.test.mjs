import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

test('live stream delivers committed shop-scoped ledger deltas and checklist ticks; revoked users are disconnected', {timeout: 20000}, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'checkbot-live-'));
  const password = 'live-test-password';
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, HOST:'127.0.0.1', PORT:'0', CHECKBOT_DB:join(folder,'data.sqlite'),
      CHECKBOT_ADMIN_USER:'admin', CHECKBOT_ADMIN_PASSWORD:password,
      CHECKBOT_SUPERADMIN_USER:'superadmin', CHECKBOT_SUPERADMIN_PASSWORD:password },
    stdio:['ignore','pipe','inherit'],
  });
  const exited=once(server,'exit');
  const controllers=[];
  try {
    const [output] = await once(server.stdout,'data');
    const base='http://127.0.0.1:'+String(output).match(/127\.0\.0\.1:(\d+)/)[1]+'/api/';
    async function request(path,cookie,data,method=data===undefined?'GET':'POST',status=200) {
      const response=await fetch(base+path,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(data!==undefined?{'Content-Type':'application/json'}:{})},body:data===undefined?undefined:JSON.stringify(data)});
      assert.equal(response.status,status,method+' '+path);
      return { result:await response.json(), cookie:response.headers.get('set-cookie')?.split(';')[0] };
    }
    const login=async username=>(await request('login',null,{username,password})).cookie;
    const admin=await login('admin'),root=await login('superadmin');
    await request('users',admin,{username:'clerk',password,name:'clerk'},'POST',201);
    const clerk=await login('clerk');
    const {result:otherShop}=await request('shops',root,{username:'other',password,name:'other',shopName:'other shop'},'POST',201);
    const other=await login('other');
    assert.equal((await fetch(base+'events')).status,401);
    assert.equal((await fetch(base+'events',{headers:{Cookie:root}})).status,403);
    async function connect(cookie) {
      const controller=new AbortController();controllers.push(controller);
      const response=await fetch(base+'events',{headers:{Cookie:cookie},signal:controller.signal});
      assert.equal(response.status,200);
      assert.match(response.headers.get('content-type'),/text\/event-stream/);
      assert.equal(response.headers.get('x-accel-buffering'),'no');
      const reader=response.body.getReader(), decoder=new TextDecoder();
      const events=[]; let buffer='', finished=false;
      const reading=(async()=>{try{while(true){
        const {value,done}=await reader.read();if(done)break;
        buffer+=decoder.decode(value,{stream:true});
        let split;while((split=buffer.indexOf('\n\n'))!==-1){
          const frame=buffer.slice(0,split);buffer=buffer.slice(split+2);
          const data=frame.split('\n').find(line=>line.startsWith('data: '));
          if(data)events.push({event:frame.match(/^event: (.+)$/m)?.[1]||'message',data:JSON.parse(data.slice(6))});
        }
      }}catch(error){if(!controller.signal.aborted)throw error;}finally{finished=true;}})();
      async function next() {
        for(let i=0;i<200;i++){if(events.length)return events.shift();if(finished)throw Error('stream ended');await new Promise(r=>setTimeout(r,10));}
        throw Error('event timed out');
      }
      assert.equal((await next()).event,'ready');
      return {events,next,controller,reading};
    }
    const a=await connect(admin), c=await connect(clerk), o=await connect(other);
    async function both(kind) {
      const x=await a.next(),y=await c.next();
      assert.equal(x.event,'message');assert.equal(x.data.kind,kind);assert.deepEqual(y,x);return x.data;
    }
    const {result:created}=await request('transfers?snapshot=1',admin,{sender:'رضا',recipient:'علی',amount:'100'},'POST',201);
    const {id}=created;
    let change=await both('transfer');assert.equal(change.id,id);assert.equal(change.transfer.sender,'رضا');assert.deepEqual(created.transfer,change.transfer);
    assert.deepEqual(created.transfer,(await request('transfers/'+id,admin)).result);
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',dateStyle:'short'}).format(new Date());
    const {result:[emptyEntry]}=await request('daily-checklist?day='+day,clerk);
    assert.equal(emptyEntry.key,'علی');
    await request('daily-checklist',admin,{day,key:emptyEntry.key,fingerprint:emptyEntry.fingerprint,completed:true});
    const firstTick=(await both('checklist')).entry;
    assert.equal(firstTick.completed,true);assert.equal(firstTick.completedBy,'مدیر سامانه');
    await request('transfers/'+id+'/receipts?snapshot=1',other,{amount:'10'},'POST',404);
    const {result:receipt}=await request('transfers/'+id+'/receipts?snapshot=1',clerk,{amount:'10'},'POST',201);
    change=await both('transfer');assert.equal(change.transfer.receipts[0].id,receipt.id);assert.deepEqual(receipt.transfer,change.transfer);
    assert.deepEqual(receipt.transfer,(await request('transfers/'+id,clerk)).result);
    const {result:[entry]}=await request('daily-checklist?day='+day,admin);
    assert.equal(entry.completed,false);assert.equal(entry.completedBy,null);assert.notEqual(entry.fingerprint,emptyEntry.fingerprint);
    await request('daily-checklist',clerk,{day,key:entry.key,fingerprint:entry.fingerprint,completed:true});
    const checklist=await both('checklist');assert.equal(checklist.day,day);assert.equal(checklist.entry.completed,true);assert.equal(checklist.entry.completedBy,'clerk');
    assert.equal((await request('daily-checklist?day='+day,admin)).result[0].completed,true);
    await request('receipts/'+receipt.id,clerk,{amount:'15'},'PATCH');
    change=await both('transfer');assert.equal(change.transfer.receipts[0].amount,'15000000000');
    assert.equal((await request('daily-checklist?day='+day,admin)).result[0].completed,false);
    await request('reactions',admin,{target:'transfer',id,emoji:'fire',active:true});
    assert.equal((await both('transfer')).transfer.heart_closed,1);
    await request('transfers/'+id+'/system-registration',admin,{registered:true},'PATCH');
    assert.equal((await both('transfer')).transfer.system_registered,1);
    await request('transfers/'+id+'/system-registration',admin,{registered:false},'PATCH');
    assert.equal((await both('transfer')).transfer.system_registered,0);
    const {result:followup}=await request('follow-ups',admin,{transferId:id,note:'test'});
    assert.equal((await both('transfer')).id,id);
    await request('follow-ups/'+followup.id,admin,{},'DELETE');
    assert.equal((await both('transfer')).id,id);
    await request('contacts',admin,{name:'مخاطب'},'POST',201);
    await both('contacts');
    await request('transfers/'+id,admin,{},'DELETE');
    change=await both('transfer');assert.equal(change.transfer,null);assert.equal(change.id,id);
    await request('transfers/'+id,admin,{},'DELETE',404);
    await new Promise(r=>setTimeout(r,100));
    assert.equal(o.events.length,0);assert.equal(a.events.length,0);assert.equal(c.events.length,0);
    // Reconnect is signaled; ordinary page fetch recovers authoritative state.
    c.controller.abort();await c.reading;
    const fresh=await connect(clerk);
    assert.deepEqual((await request('transfers',clerk)).result,[]);
    const {result:users}=await request('users',admin);
    await request('users/'+users.find(u=>u.username==='clerk').id,admin,{},'DELETE');
    assert.equal((await fresh.next()).event,'revoked');
    assert.equal((await a.next()).data.kind,'users');
    await fresh.reading;
    assert.equal(o.events.length,0);
    assert.ok(otherShop.id);
  } finally {
    for(const controller of controllers)controller.abort();
    server.kill();await exited;await rm(folder,{recursive:true,force:true});
  }
});

test('delta merging handles create, update, delete and ignores identical own-write echoes',async()=>{
  const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const ctx=vm.createContext({});
  vm.runInContext(source.slice(source.indexOf('function mergeLiveTransfers('),source.indexOf('function stopLiveSync(')),ctx);
  const old=[{id:2,receipts:[]},{id:1,receipts:[]}];
  assert.equal(ctx.mergeLiveTransfers(old,new Map([[2,{id:2,receipts:[]}]])),old);
  const merged=ctx.mergeLiveTransfers(old,new Map([[1,null],[3,{id:3,receipts:[]}],[2,{id:2,receipts:[{id:4}]}]]));
  assert.equal(JSON.stringify(merged),JSON.stringify([{id:3,receipts:[]},{id:2,receipts:[{id:4}]}]));
  assert.equal(old.length,2);
});

test('live refresh waits for a dialog, mobile receipt keyboard, disabled submit or unsaved deleted receipt draft', async () => {
  const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  let dialog=false, mobile=false, typing=false, disabled=false, value='';
  const ctx=vm.createContext({
    document:{querySelector:()=>dialog?{}:null},menuRow:null,press:null,workspacePath:'/',selected:4,
    mobileReceiptView:{get matches(){return mobile;}},nativeReceiptFieldFocused:()=>typing,
    receiptDetail:{classList:{contains:()=>false}},liveTransfers:new Map(),liveKinds:new Set(),liveReset:false,liveDraftWarning:null,notify:()=>{},
    $:()=>({querySelectorAll:()=>[{type:'text',value}],querySelector:()=>disabled?{}:null}),
  });
  vm.runInContext(source.slice(source.indexOf('function liveEditingBlocked('),source.indexOf('function liveScrollAnchor(')),ctx);
  assert.equal(ctx.liveEditingBlocked(),false);
  dialog=true;assert.equal(ctx.liveEditingBlocked(),true);dialog=false;
  mobile=typing=true;assert.equal(ctx.liveEditingBlocked(),true);mobile=false;
  disabled=true;assert.equal(ctx.liveEditingBlocked(),true);disabled=false;
  value='123';ctx.liveTransfers.set(4,null);assert.equal(ctx.liveEditingBlocked(),true);
  ctx.liveTransfers.set(4,{id:4});assert.equal(ctx.liveEditingBlocked(),false);
});

test('app reconnects on visibility and does not continuously fetch when stream is connected',async()=>{
  const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  assert.match(source,/new EventSource\('\/api\/events'\)/);
  assert.match(source,/source\.addEventListener\('ready',[\s\S]*?queueLiveReset\(\)/);
  assert.match(source,/if \(document\.hidden\) \{\s*liveSource\?\.close\(\)/);
  assert.match(source,/!liveConnected && workspaceUser/);
  assert.match(source,/if \(interaction === liveInteractionVersion\)/);
});
