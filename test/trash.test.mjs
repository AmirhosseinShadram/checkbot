import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readFullBackup, replaceWithFullBackup } from '../full-backup.mjs';
import { listTrash, restoreTrash } from '../trash-store.mjs';

test('trash preserves records, ownership, expiry, stale tokens and accounting safety, including batch deletion', {timeout:20000}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'checkbot-trash-'));
  // Disposable credentials generated only inside this local test process.
  const secret = () => randomBytes(24).toString('hex');
  const ownerSecret = secret(), rootSecret = secret(), clerkSecret = secret(), otherSecret = secret();
  const names = {owner:'owner-'+secret().slice(0,8), root:'root-'+secret().slice(0,8),
    clerk:'clerk-'+secret().slice(0,8), other:'other-'+secret().slice(0,8)};
  const database = join(directory, 'data.sqlite');
  const server = spawn(process.execPath, ['server.mjs'], {
    env: {...process.env, HOST:'127.0.0.1', PORT:'0', CHECKBOT_DB:database,
      CHECKBOT_ADMIN_USER:names.owner, CHECKBOT_ADMIN_PASSWORD:ownerSecret,
      CHECKBOT_SUPERADMIN_USER:names.root, CHECKBOT_SUPERADMIN_PASSWORD:rootSecret, CHECKBOT_SECURE_COOKIE:'0'},
    stdio:['ignore','pipe','inherit'],
  });
  const exited = once(server,'exit');
  const controller = new AbortController();
  let db;
  try {
    const [output] = await once(server.stdout,'data');
    const base = 'http://127.0.0.1:' + String(output).match(/127\.0\.0\.1:(\d+)/)[1];
    async function request(path, cookie, data, method = data === undefined ? 'GET' : 'POST', status = 200) {
      const response = await fetch(base + '/api/' + path, {method, headers: {
        ...(cookie ? {Cookie:cookie} : {}), ...(data === undefined ? {} : {'Content-Type':'application/json'}),
      }, body:data === undefined ? undefined : JSON.stringify(data)});
      assert.equal(response.status, status, method+' '+path);
      return {result:await response.json(), cookie:response.headers.get('set-cookie')?.split(';')[0]};
    }
    const login = async (name,password) => (await request('login',null,{username:name,password})).cookie;
    const owner=await login(names.owner,ownerSecret), root=await login(names.root,rootSecret);
    await request('users',owner,{username:names.clerk,password:clerkSecret,name:'حسابدار تست'},'POST',201);
    const clerk=await login(names.clerk,clerkSecret);
    await request('shops',root,{username:names.other,password:otherSecret,name:'مغازه دیگر',shopName:'دیگر'},'POST',201);
    const other=await login(names.other,otherSecret);
    const html=await fetch(base+'/trash');
    assert.equal(html.status,200); assert.match(await html.text(), /id="trash-link"/);
    await request('trash',null,undefined,'GET',401);
    await request('trash',clerk,undefined,'GET',403);
    await request('trash',root,undefined,'GET',403);
    await request('trash?page=-1',owner,undefined,'GET',400);
    const create = async () => (await request('transfers',owner,{amount:'100',sender:'الف',recipient:'ب'},'POST',201)).result.id;
    const receipt = async id => (await request('transfers/'+id+'/receipts',clerk,{amount:'40',trackingCode:'123'},'POST',201)).result.id;
    const items = async (cookie=owner, page=0) => (await request('trash?page='+page,cookie)).result.items;
    const recover = (item,cookie=owner,status=200) => request('trash/restore',cookie,{kind:item.kind,id:item.id,token:item.token},'POST',status);
    const ledger = async id => (await request('transfers/'+id,owner)).result;

    const transferId=await create(), r1=await receipt(transferId), r2=await receipt(transferId);
    await request('transfers/'+transferId+'/system-registration',owner,{registered:true},'PATCH');
    await request('receipts/'+r1,clerk,{},'DELETE');
    let deleted=(await items()).find(i=>i.id===r1 && i.kind==='receipt');
    assert.equal(deleted.deleted_by,'حسابدار تست');
    assert.equal(deleted.tracking_code,'123');
    assert.equal(Date.parse(deleted.expires_at)-Date.parse(deleted.deleted_at),30*86400000);
    assert.equal((await ledger(transferId)).receipts.length,1);
    await recover(deleted,clerk,403); await recover(deleted,root,403); await recover(deleted,other,404);
    assert.deepEqual(await items(other),[]);
    await recover(deleted);
    assert.deepEqual((await ledger(transferId)).receipts.map(r=>r.id),[r1,r2]);
    assert.ok((await ledger(transferId)).receipts.every(r=>!r.system_registered && !r.registration_checkpoint));
    assert.equal((await ledger(transferId)).system_registered,0);
    assert.equal((await items()).length,0);
    await recover(deleted,owner,404);
    await request('receipts/'+r1,clerk,{},'DELETE');
    const again=(await items())[0];
    assert.notEqual(again.token,deleted.token);
    await recover(deleted,owner,409);

    await request('transfers/'+transferId,clerk,{},'DELETE');
    await request('transfers/'+transferId,owner,undefined,'GET',404);
    const trash=await items();
    const parent=trash.find(i=>i.kind==='transfer'), child=trash.find(i=>i.kind==='receipt');
    assert.equal(parent.receipt_count,1); assert.equal(parent.deleted_by,'حسابدار تست');
    assert.equal(child.parent_deleted,1);
    await recover(child,owner,409);
    await recover(parent);
    assert.deepEqual((await ledger(transferId)).receipts.map(r=>r.id),[r2]);
    await recover(child);
    assert.deepEqual((await ledger(transferId)).receipts.map(r=>r.id),[r1,r2]);
    assert.equal((await items()).length,0);

    await request('transfers/'+transferId+'/receipts/delete',clerk,{receiptIds:[r1,r2]});
    const batch=await items();
    assert.equal(batch.length,2); assert.ok(batch.every(i=>i.kind==='receipt' && i.deleted_by==='حسابدار تست'));
    assert.equal((await ledger(transferId)).receipts.length,0);
    // Confirm that restore publishes the existing ledger delta to another session.
    const response=await fetch(base+'/api/events',{headers:{Cookie:clerk},signal:controller.signal});
    assert.equal(response.status,200);
    const reader=response.body.getReader(), decoder=new TextDecoder();
    let buffer='';
    const next=async()=>{while(!buffer.includes('\n\n')){const part=await reader.read();assert.ok(!part.done);buffer+=decoder.decode(part.value,{stream:true});}
      const end=buffer.indexOf('\n\n'), frame=buffer.slice(0,end);buffer=buffer.slice(end+2);return frame;};
    assert.match(await next(),/event: ready/);
    await recover(batch[0]);
    const change=JSON.parse((await next()).split('\n').find(line=>line.startsWith('data: ')).slice(6));
    assert.equal(change.kind,'transfer'); assert.equal(change.id,transferId);
    assert.deepEqual(change.transfer.receipts.map(r=>r.id),[batch[0].id]);
    controller.abort();

    db=new DatabaseSync(database);
    const expired=new Date(Date.now()-31*86400000).toISOString();
    db.prepare('UPDATE receipts SET deleted_at = ? WHERE id = ?').run(expired,batch[1].id);
    assert.deepEqual(await items(),[]);
    await recover(batch[1],owner,404);
    const legacy=new Date(Date.now()-86400000).toISOString();
    db.prepare('UPDATE receipts SET deleted_at = ?, deleted_by = NULL, deletion_id = NULL WHERE id = ?').run(legacy,batch[1].id);
    const old=(await items())[0]; assert.equal(old.deleted_by,null);
    await recover(old);
    assert.deepEqual((await ledger(transferId)).receipts.map(r=>r.id),[r1,r2]);
    assert.equal(db.prepare("SELECT count(*) AS n FROM recent_changes WHERE action IN ('receipt-restored','transfer-restored')").get().n,5);
    assert.ok(!db.prepare('PRAGMA foreign_key_check').get());

    // A full backup from the previous version has no trash metadata fields.
    await request('receipts/'+r2,clerk,{},'DELETE');
    const snapshot=readFullBackup(db);
    for(const table of ['transfers','receipts']) for(const row of snapshot.tables[table]) {
      delete row.deleted_by; delete row.deletion_id;
    }
    db.exec('BEGIN IMMEDIATE');
    try { replaceWithFullBackup(db,snapshot); db.exec('COMMIT'); }
    catch(error){db.exec('ROLLBACK');throw error;}
    const shop=snapshot.tables.transfers.find(row=>row.id===transferId).shop_id;
    const afterBackup=listTrash(db,shop,0).items.find(i=>i.id===r2 && i.kind==='receipt');
    assert.ok(afterBackup); assert.equal(afterBackup.deleted_by,null);
    assert.throws(()=>restoreTrash(db,shop,{kind:'receipt',id:r2,token:afterBackup.token},Date.now()+31*86400000),{status:404});
    // Page size and deterministic separation of equal timestamps.
    const source=db.prepare('SELECT * FROM receipts WHERE id=?').get(r2);
    const insert=db.prepare(`INSERT INTO receipts(shop_id,transfer_id,amount,note,user_id,created,deleted_at,tracking_code)
      VALUES(?,?,?,?,?,?,?,?)`);
    for(let i=0;i<55;i++) insert.run(shop,transferId,source.amount,'',source.user_id,source.created,legacy,'');
    const first=listTrash(db,shop,0), second=listTrash(db,shop,1);
    assert.equal(first.items.length,50); assert.equal(first.more,true);
    assert.equal(second.items.length,6); assert.equal(second.more,false);
    assert.equal(new Set([...first.items,...second.items].map(i=>i.id)).size,56);
  } finally {
    controller.abort(); db?.close(); server.kill(); await exited; await rm(directory,{recursive:true,force:true});
  }
});
