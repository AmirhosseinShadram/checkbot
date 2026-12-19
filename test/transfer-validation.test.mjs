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
