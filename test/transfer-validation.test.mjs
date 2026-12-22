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
