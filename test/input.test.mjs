import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDate, parseTime, parseRepeat, pickById, UsageError } from '../src/input.js';

const NOON = new Date(2026, 11, 5, 12).getTime(); // 5 December 2026, local

test('dates', () => {
  assert.equal(parseDate('today', NOON), '2026-12-05');
  assert.equal(parseDate('Tomorrow', NOON), '2026-12-06');
  assert.equal(parseDate('+30', NOON), '2027-01-04');
  assert.equal(parseDate('-1d', NOON), '2026-12-04');
  assert.equal(parseDate('2027-02-28', NOON), '2027-02-28');
  assert.equal(parseDate('none', NOON), null);
  for (const bad of ['2027-02-30', 'soon', '12/6/2026']) assert.throws(() => parseDate(bad, NOON), UsageError);
});

test('reminder times are local unless a zone is given', () => {
  assert.equal(parseTime('2026-12-06T09:30'), new Date(2026, 11, 6, 9, 30).getTime());
  assert.equal(parseTime('2026-12-06 9:30'), new Date(2026, 11, 6, 9, 30).getTime());
  assert.equal(parseTime('2026-12-06T09:30Z'), Date.UTC(2026, 11, 6, 9, 30));
  assert.equal(parseTime('2026-12-06T09:30:00+01:00'), Date.UTC(2026, 11, 6, 8, 30));
  assert.equal(parseTime('none'), null);
  assert.throws(() => parseTime('tomorrow'), UsageError);
});

test('repeat rules', () => {
  assert.deepEqual(parseRepeat('daily'), { every: 'day', interval: 1 });
  assert.deepEqual(parseRepeat('weekdays'), { every: 'week', interval: 1, weekdays: [1, 2, 3, 4, 5] });
  assert.deepEqual(parseRepeat('every 2 weeks'), { every: 'week', interval: 2 });
  assert.deepEqual(parseRepeat('every 3 months'), { every: 'month', interval: 3 });
  assert.deepEqual(parseRepeat('Weekly on mon, Thursday'), { every: 'week', interval: 1, weekdays: [1, 4] });
  assert.equal(parseRepeat('none'), null);
  for (const bad of ['fortnightly', 'monthly on mon', 'weekly on funday', 'every 0x days']) assert.throws(() => parseRepeat(bad), UsageError);
});

test('ids and their starts', () => {
  const items = [{ id: 'abcd-1' }, { id: 'abce-2' }, { id: 'f000-3' }];
  assert.equal(pickById(items, 'f', 'task').id, 'f000-3');
  assert.equal(pickById(items, 'ABCD', 'task').id, 'abcd-1');
  assert.throws(() => pickById(items, 'abc', 'task'), /more than one/i);
  assert.throws(() => pickById(items, 'z', 'task'), /no task/i);
});
