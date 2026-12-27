import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { contactKey, normalizeDigits as digits, wordPrefixMatch } from '../public/contact-name.js';
const source = readFileSync(new URL('../public/backup.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const extract = (start,end) => source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));

test('search uses party and transfer-description prefixes, exact selection and accounting codes; receipt, amount, date filters are unchanged', () => {
  const created = '2026-12-18T10:00:00.000Z';
  const names = ['سارا','ارسلان','محمد اردکانی','ارسلان پور','بهار'];
  const transfers = names.map((name,i)=>({id:i+1,sender:name,recipient:name,description:name,created,amount:'1000000000',
    receipts:[{id:i+1,tracking_code:i===0?'سارا':'گزارش',amount:'500000000'}]}));
  const fields=['sender','recipient','description','receiptDescription','transferAmount','receiptAmount','pendingOnly'];
  const inputs=fields.map(name=>({name,value:'',dataset:{},type:name==='pendingOnly'?'checkbox':'search',checked:false,setAttribute(){}}));
  const from={dataset:{day:''},setAttribute(){}}, to={dataset:{day:''},setAttribute(){}};
  const list={replaceChildren(){},querySelectorAll:()=>[],append(){}};
  const ctx=vm.createContext({contactKey,digits,wordPrefixMatch,transfers,inputs,from,to,
    page:{querySelector:selector=>inputs.find(i=>selector.includes('"'+i.name+'"'))},
    contactNameByCode:value=>digits(value)==='123'?'سارا':undefined,
    dayKey:{format:d=>d.toISOString().slice(0,10)},number:new Intl.NumberFormat('fa-IR'),
    list,clearButton:{},exportButton:{},status:{},renderedQuery:'',matches:[],loaded:true,downloadTask:null,
    document:{createDocumentFragment:()=>({append(){}})},resultCard:()=>({})});
  vm.runInContext(extract('const scale =', 'const offlineStyle ='),ctx);
  vm.runInContext(extract('  function partyFilter(', '  function recordTime('),ctx);
  function search(values,selected,dates={}) {
    for(const input of inputs){input.value=values[input.name]??'';input.dataset={};}
    if(selected)inputs.find(i=>i.name===selected).dataset.selectedContact=values[selected];
    from.dataset.day=dates.from??'';to.dataset.day=dates.to??'';
    ctx.render();return Array.from(ctx.matches,m=>m.transfer.id);
  }
  for(const field of ['sender','recipient','description'])assert.deepEqual(search({[field]:'ار'}),[2,3,4]);
  assert.deepEqual(search({sender:'ارسلان'},'sender'),[2]);
  assert.deepEqual(search({recipient:'ارسلان'},'recipient'),[2]);
  assert.deepEqual(search({sender:'۱۲۳'}),[1]);
  assert.deepEqual(search({receiptDescription:'ار'}),[1,2,3,4,5]); // substring inside سارا and گزارش
  assert.deepEqual(search({sender:'ار',receiptDescription:'سارا'}),[]);
  assert.deepEqual(search({sender:'ار',transferAmount:'1',receiptAmount:'0.5'},null,{from:'2026-12-18',to:'2026-12-18'}),[2,3,4]);
  assert.deepEqual(search({sender:'ار',transferAmount:'2'}),[]);
  assert.deepEqual(search({sender:'ار'},null,{from:'2026-12-19'}),[]);
});

test('lookup suggestions use word prefixes when searching by code but keep exact accounting-code lookup', () => {
  const contacts=[{name:'سارا',accountingCode:'123'}, {name:'ارسلان'}, {name:'محمد اردکانی'}];
  const ctx=vm.createContext({contacts,contactKey,normalizeDigits:digits,wordPrefixMatch});
  vm.runInContext(app.slice(app.indexOf('function contactByCode('),app.indexOf('function renderContactResults(')),ctx);
  assert.deepEqual(ctx.contactMatches('ار',true,true).map(c=>c.name),['ارسلان','محمد اردکانی']);
  assert.equal(ctx.contactMatches('۱۲۳',true,true)[0].name,'سارا');
  assert.deepEqual(ctx.contactMatches('ار').map(c=>c.name),['سارا','ارسلان','محمد اردکانی']);
  assert.match(app,/contactMatches\(input.value, byCode, byCode \|\| input.form === dailySearchForm\)/);
});
