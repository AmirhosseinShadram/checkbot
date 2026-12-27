import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const extract=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
const key=(key,target,extra={})=>({key,target,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...extra});

test('receipt arrows use displayed order; edit/delete only focused rows and never a draft or selection',()=>{
  let active, scrolled=0, edited=[], deleted=[];
  const rows=[3,1,2].map(id=>({id,
    closest:s=>s.includes('receipt-thread')?rows.find(r=>r.id===id):null,
    focus(){active=this;},scrollIntoView(){scrolled++;}
  }));
  const form={elements:{amount:{value:''},trackingCode:{value:''}},querySelector:()=>({disabled:false})};
  const input=form.elements.amount; input.closest=s=>s.includes('receipt-form')?form:s.startsWith('input,')?input:null;
  const original={id:99,closest:s=>s.includes('original-message')?original:null};
  const body={closest:()=>null};
  const conversation={querySelectorAll:()=>rows};
  const ctx=vm.createContext({desktopKeyboard:true,canFocusReceiptWithControl:()=>true,actions:{hidden:true},
    receiptSelectionTransfer:null,selected:99,document:{body},$:s=>s==='#conversation'?conversation:{},
    messageAction:row=>row.id===1?null:{},openMessageDelete:row=>deleted.push(row.id),openMessageEdit:row=>edited.push(row.id)
  });
  vm.runInContext(extract('function handleDetailMessageKeyboard(', "document.addEventListener('keydown', handleDetailMessageKeyboard)"),ctx);
  const press=(k,t=active,extra={})=>{const e=key(k,t,extra);ctx.handleDetailMessageKeyboard(e);return e.defaultPrevented;};
  assert.equal(press('ArrowUp',input),true);assert.equal(active,rows[2]);
  press('ArrowUp');assert.equal(active,rows[1]);
  press('ArrowUp');assert.equal(active,rows[0]);
  press('ArrowUp');assert.equal(active,rows[0]);assert.equal(scrolled,4);
  press('Enter');press('Enter',active,{repeat:true});assert.deepEqual(edited,[3]);
  press('Delete');press('Delete',active,{repeat:true});assert.deepEqual(deleted,[3]);
  press('Delete',original);assert.deepEqual(deleted,[3,99]);
  assert.equal(press('Delete',rows[1]),false);
  assert.equal(press('Delete',input),false);assert.equal(press('Enter',input),false);
  input.value='123';assert.equal(press('ArrowUp',input),false);
  input.value='';form.elements.trackingCode.value='draft';assert.equal(press('ArrowUp',input),false);
  form.elements.trackingCode.value='';
  const button={closest:s=>s.includes('receipt-thread')?rows[0]:s.startsWith('input,')?button:null};
  assert.equal(press('Delete',button),false);assert.equal(press('Enter',button),false);assert.equal(press('ArrowUp',button),false);
  for(const extra of [{ctrlKey:true},{shiftKey:true},{altKey:true},{metaKey:true},{isComposing:true}]){
    assert.equal(press('Delete',rows[0],extra),false);assert.equal(press('ArrowDown',rows[0],extra),false);
  }
  ctx.receiptSelectionTransfer=99;assert.equal(press('Delete',rows[0]),false);ctx.receiptSelectionTransfer=null;
  ctx.actions.hidden=false;assert.equal(press('Enter',rows[0]),false);ctx.actions.hidden=true;
  ctx.canFocusReceiptWithControl=()=>false;assert.equal(press('Delete',rows[0]),false);
  ctx.canFocusReceiptWithControl=()=>true;ctx.desktopKeyboard=false;assert.equal(press('ArrowDown',rows[0]),false);
});

test('message Delete opens existing confirmation with specific amount and names; cancellation gets focus and no API is called',()=>{
  let opened=0,cancelFocused=0,focused=0,modal=false;
  const controls={'#delete-title':{},'#delete-description':{},'#confirm-delete':{disabled:false},
    '#delete-dialog':{showModal(){opened++;modal=true;}},'#cancel-delete':{focus(){cancelFocused++;}}};
  const row={focus(){focused++;}};
  const transfer={resource:'transfers',label:'حواله',item:{id:4,amount:'100',sender:'علی',recipient:'رضا'}};
  const receipt={resource:'receipts',label:'فیش',item:{id:5,amount:'20',tracking_code:'ABC'}};
  const ctx=vm.createContext({deleting:null,messageAction:()=>transfer,document:{querySelector:()=>modal?{}:null},
    money:value=>value,$:s=>controls[s],api:()=>assert.fail('must wait for explicit form submit')});
  vm.runInContext(extract('function openMessageDelete(', "$('#edit-transfer').addEventListener"),ctx);
  ctx.openMessageDelete(row);assert.equal(opened,1);assert.equal(cancelFocused,1);assert.equal(focused,1);
  assert.equal(ctx.deleting,transfer);assert.match(controls['#delete-description'].textContent,/100.*علی.*رضا/);
  ctx.openMessageDelete(row);assert.equal(opened,1);
  modal=false;ctx.messageAction=()=>receipt;ctx.openMessageDelete(row);assert.equal(opened,2);
  assert.equal(ctx.deleting,receipt);assert.match(controls['#delete-description'].textContent,/20.*ABC/);
  modal=false;controls['#confirm-delete'].disabled=true;ctx.openMessageDelete(row);assert.equal(opened,2);
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.match(html,/<button class="outline" id="cancel-delete" type="button" autofocus>/);
});

test('delete confirmation arrows choose cancel or confirm; Enter triggers only the focused action once',()=>{
  let handler, active, cancels=0, confirms=0;
  const cancel={disabled:false,focus(){active=cancel;},click(){cancels++;}};
  const confirm={disabled:false,focus(){active=confirm;},click(){confirms++;}};
  const dialog={open:true,addEventListener:(_,fn)=>handler=fn};
  const ctx=vm.createContext({desktopKeyboard:true});
  vm.runInContext(extract('function setupDeleteConfirmationKeyboard(', 'setupDeleteConfirmationKeyboard($(\''),ctx);
  ctx.setupDeleteConfirmationKeyboard(dialog,cancel,confirm);
  active=cancel;
  const press=(k,extra={})=>{const e=key(k,active,extra);handler(e);return e.defaultPrevented;};
  assert.equal(press('ArrowDown'),true);assert.equal(active,confirm);
  press('ArrowDown');assert.equal(active,confirm);
  press('ArrowUp');assert.equal(active,cancel);
  press('Enter');press('Enter',{repeat:true});assert.equal(cancels,1);assert.equal(confirms,0);
  press('ArrowDown');press('Enter');press('Enter',{repeat:true});assert.equal(confirms,1);
  confirm.disabled=true;active=cancel;press('ArrowDown');assert.equal(active,cancel);
  assert.equal(press('Tab'),false);assert.equal(press('Escape'),false);
  for(const extra of [{ctrlKey:true},{shiftKey:true},{altKey:true},{metaKey:true},{isComposing:true}]){
    assert.equal(press('ArrowDown',extra),false);assert.equal(press('Enter',extra),false);
  }
  confirm.disabled=false;dialog.open=false;assert.equal(press('Enter'),false);
  dialog.open=true;ctx.desktopKeyboard=false;assert.equal(press('ArrowDown'),false);
  assert.equal(cancels,1);assert.equal(confirms,1);
});

test('Ctrl hints are separate keycaps and Tab is isolated in the RTL placeholder on desktop only',()=>{
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const css=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');
  assert.match(html,/id="new-transfer"[^>]*>\+<\/button>\s*<kbd id="new-transfer-shortcut"[^>]*dir="ltr"[^>]*hidden>Ctrl<\/kbd>/);
  assert.match(html,/<kbd id="new-contact-shortcut"[^>]*dir="ltr"[^>]*hidden>Ctrl<\/kbd><button id="new-contact"[^>]*>＋ افزودن مخاطب<\/button>/);
  assert.match(source,/if \(desktopKeyboard\) \{\s*\$\('#new-transfer-shortcut'\)\.hidden = false;\s*\$\('#new-contact-shortcut'\)\.hidden = false;/);
  assert.match(source,/input\.placeholder = desktopKeyboard && !useAmountKeypad \? 'مبلغ فیش — کلید Ctrl' : 'مبلغ فیش \(مثلاً ۱۲۵\.۵۰۰\)'/);
  assert.ok(source.includes("description.placeholder = desktopKeyboard ? 'توضیحات (اختیاری) — کلید \\u2066Tab\\u2069' : 'توضیحات (اختیاری)'"));
  assert.match(source,/if \(desktopKeyboard\) description\.classList\.add\('receipt-description-shortcut'\)/);
  assert.match(css,/\.receipt-description-shortcut:placeholder-shown \{ direction: rtl; text-align: right; \}/);
  assert.doesNotMatch(css,/\.add-transfer:has\(\.add-transfer-shortcut/);
});
