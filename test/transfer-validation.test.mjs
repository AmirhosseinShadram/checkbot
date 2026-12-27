import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transferValidation } from '../public/transfer-validation.js';

test('final transfer validation reports all missing required fields, but account name is optional', () => {
  const errors = transferValidation({ amount: '', sender: ' ', recipient: '\u200c', description: '' });
  assert.deepEqual(Object.keys(errors), ['amount', 'sender', 'recipient']);
  assert.match(errors.amount, /مبلغ/);
  assert.match(errors.sender, /طرف اول/);
  assert.match(errors.recipient, /طرف دوم/);
  assert.deepEqual(transferValidation({ amount: '۱۲۵٫۵۰۰', sender: 'رضا', recipient: 'علی', description: '' }), {});
});
test('transfer validation distinguishes invalid amounts from zero and catches long names', () => {
  const data = { amount: '۱۲.۳.۴', sender: 'الف'.repeat(101), recipient: 'علی', description: 'ب'.repeat(251) };
  assert.deepEqual(Object.keys(transferValidation(data)), ['amount', 'sender', 'description']);
  assert.match(transferValidation({ ...data, amount: '۰.۰۰۰' }).amount, /بیشتر از صفر/);
});

test('grouped amount entry preserves digits, decimals and cursor; malformed separators are rejected', async () => {
  const { formatAmountEntry, normalizeAmount } = await import('../public/transfer-validation.js');
  assert.deepEqual(formatAmountEntry('1000'), { value: '1,000', caret: 5 });
  assert.equal(formatAmountEntry('۱۲۳۴۵۶.۵۰۰').value, '۱۲۳,۴۵۶.۵۰۰');
  assert.equal(formatAmountEntry('123456.500', 4).caret, 5);
  assert.equal(normalizeAmount('۱۲۳٬۴۵۶٫۵۰۰'), '123456.500');
  assert.equal(normalizeAmount('1,5'), '1,5');
  assert.equal(transferValidation({ amount: '1,000.500', sender: 'a', recipient: 'b' }).amount, undefined);
  assert.ok(transferValidation({ amount: '1,5', sender: 'a', recipient: 'b' }).amount);
});

test('desktop amount drafts and pastes allow Persian, Arabic and English numbers, one decimal and valid grouping', async () => {
  const { isAmountDraft, isAmountPaste } = await import('../public/transfer-validation.js');
  for (const value of ['','۱۲۳','123.','١٢٣٫٥','۱۲۳,۴۵۶.۵۰۰']) assert.ok(isAmountDraft(value),value);
  for (const value of ['12a','الف','-1','1e3','1.2.3','1234567890123456789','1.1234567890']) assert.equal(isAmountDraft(value),false,value);
  for (const value of [' 1,000.5 ','۱۲۳٬۴۵۶٫۵۰۰','١٢٣','1.']) assert.ok(isAmountPaste(value),value);
  for (const value of ['abc123','1,5','1.5,000','-3','1e3','1..5','1 000',',','.']) assert.equal(isAmountPaste(value),false,value);
});

test('desktop transfer field rejects invalid typing, paste and fallback input without altering money or receipt formatting', async () => {
  const {readFile}=await import('node:fs/promises');
  const vm=await import('node:vm');
  const helpers=await import('../public/transfer-validation.js');
  const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const notifications=[];
  const ctx=vm.createContext({...helpers,Event,notify:msg=>notifications.push(msg)});
  vm.runInContext(source.slice(source.indexOf('function setupAmountFormatting('),source.indexOf('function setupAmountKeypad(')),ctx);
  function fixture(strict) {
    const listeners=new Map();
    const field={value:'',selectionStart:0,selectionEnd:0,
      addEventListener:(type,fn)=>listeners.set(type,fn),
      setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
      setRangeText(text,start,end){this.value=this.value.slice(0,start)+text+this.value.slice(end);this.setSelectionRange(start+text.length,start+text.length);},
      dispatchEvent(event){listeners.get(event.type)?.(event);}};
    ctx.setupAmountFormatting(field,strict);
    function fire(type,properties={}) {
      const event={...properties,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}};
      listeners.get(type)?.(event);return event;
    }
    function type(data) {
      if(fire('beforeinput',{data,inputType:'insertText'}).defaultPrevented)return false;
      field.setRangeText(data,field.selectionStart,field.selectionEnd);
      fire('input',{data,inputType:'insertText'});return true;
    }
    function paste(data){return fire('paste',{clipboardData:{getData:()=>data}}).defaultPrevented;}
    return {field,fire,type,paste};
  }
  const pc=fixture(true);
  for(const digit of '۱۲۳۴')assert.equal(pc.type(digit),true);
  assert.equal(pc.field.value,'۱,۲۳۴');
  assert.equal(pc.type('a'),false);assert.equal(pc.type('ب'),false);assert.equal(pc.type('-'),false);
  assert.equal(pc.type('.'),true);assert.equal(pc.type('5'),true);assert.equal(pc.type('٫'),false);
  assert.equal(pc.field.value,'۱,۲۳۴.5');
  pc.field.setSelectionRange(0,pc.field.value.length);
  assert.equal(pc.paste('1,5'),true);assert.equal(pc.field.value,'۱,۲۳۴.5');
  assert.equal(pc.paste('abc12'),true);assert.equal(pc.field.value,'۱,۲۳۴.5');
  assert.equal(pc.paste(' ۱۲٬۰۰۰٫۵۰۰ '),true);assert.equal(pc.field.value,'۱۲,۰۰۰٫۵۰۰');
  pc.field.value='12e3';pc.fire('input',{inputType:'insertReplacementText'});
  assert.equal(pc.field.value,'۱۲,۰۰۰٫۵۰۰');
  pc.field.value='1,5';pc.fire('input',{inputType:'insertFromDrop'});
  assert.equal(pc.field.value,'۱۲,۰۰۰٫۵۰۰');
  pc.field.value='3,000';pc.field.setSelectionRange(2,2);pc.fire('focus');
  pc.fire('beforeinput',{inputType:'deleteContentBackward'});
  assert.equal(pc.field.value,'000');
  const existing=fixture(false);
  assert.equal(existing.type('a'),true); // receipt/mobile validation remains unchanged
  assert.match(source,/setupAmountFormatting\(transferForm\.elements\.amount, desktopKeyboard && !useAmountKeypad\)/);
  assert.match(source,/setupAmountFormatting\(receiptEditForm\.elements\.amount\)/);
  assert.ok(notifications.length>=2);
});
