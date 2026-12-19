import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatRefreshDelay, chatDayPlan } from '../public/chat.js';

test('chat polls promptly while open, less often in the background, and backs off on errors', () => {
  assert.equal(chatRefreshDelay(true), 2000);
  assert.equal(chatRefreshDelay(false), 8000);
  assert.ok(chatRefreshDelay(true, 1) >= 8000);
  assert.equal(chatRefreshDelay(false, 2), 30000);
  assert.equal(chatRefreshDelay(true, 100), 30000);
  assert.equal(chatRefreshDelay(true, 0), 2000);
});

test('chat day separators follow Tehran midnight, not UTC midnight', () => {
  const messages = ['2026-12-19T20:29:00.000Z', '2026-12-19T20:30:00.000Z', '2026-12-19T23:59:00.000Z',
    '2026-12-20T00:01:00.000Z'].map((created, id) => ({ id, created }));
  const plan = chatDayPlan(messages);
  assert.deepEqual(plan.entries.map(({ day, divider }) => [day, divider]), [
    ['2026-12-19', true], ['2026-12-20', true], ['2026-12-20', false], ['2026-12-20', false],
  ]);
  assert.equal(chatDayPlan(messages.slice(2), '2026-12-20').entries[0].divider, false);
  assert.equal(chatDayPlan(messages.slice(0, 1), '2026-12-18').entries[0].divider, true);
});

test('older chat pages join the existing same-day group without repeating the separator', () => {
  const older = [{ created: '2026-12-19T00:00:00Z' }, { created: '2026-12-19T20:31:00Z' }];
  const same = chatDayPlan(older, null, '2026-12-20');
  assert.equal(same.joinsFollowingDay, true);
  assert.deepEqual(same.entries.map(entry => entry.divider), [true, true]);
  assert.equal(chatDayPlan(older, null, '2026-12-21').joinsFollowingDay, false);
  assert.equal(chatDayPlan([], null, '2026-12-20').joinsFollowingDay, false);
});
