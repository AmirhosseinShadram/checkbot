import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatRefreshDelay } from '../public/chat.js';

test('chat polls promptly while open, less often in the background, and backs off on errors', () => {
  assert.equal(chatRefreshDelay(true), 2000);
  assert.equal(chatRefreshDelay(false), 8000);
  assert.ok(chatRefreshDelay(true, 1) >= 8000);
  assert.equal(chatRefreshDelay(false, 2), 30000);
  assert.equal(chatRefreshDelay(true, 100), 30000);
  assert.equal(chatRefreshDelay(true, 0), 2000);
});
