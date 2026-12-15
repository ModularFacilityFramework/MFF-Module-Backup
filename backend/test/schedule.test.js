const test = require('node:test');
const assert = require('node:assert');
const { nextCount, isDue } = require('../homes/schedule');

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m); // 14/12/2026 is a Monday
const settings = { days: [1, 4], time: '02:30', savedAt: null };

test('the next count is on the next chosen day', () => {
  assert.deepEqual(nextCount(settings, at(14, 2, 0)), at(14, 2, 30));
  assert.deepEqual(nextCount(settings, at(14, 2, 30)), at(17, 2, 30));
  assert.deepEqual(nextCount(settings, at(18, 9)), at(21, 2, 30));
  assert.deepEqual(nextCount({ days: [7], time: '02:30' }, at(14, 9)), at(20, 2, 30));
  assert.equal(nextCount({ days: [], time: '02:30' }, at(14, 9)), null);
});

test('due once, for an hour', () => {
  assert.equal(isDue(settings, at(14, 2, 29), null), false);
  assert.equal(isDue(settings, at(14, 2, 30), null), true);
  assert.equal(isDue(settings, at(14, 2, 35), at(14, 2, 30)), false);
  assert.equal(isDue(settings, at(14, 2, 35), at(10, 2, 30)), true);
  assert.equal(isDue(settings, at(14, 9), null), false);
  assert.equal(isDue(settings, at(15, 2, 30), null), false);
});

test('due just after midnight for a time just before it', () => {
  assert.equal(isDue({ days: [1], time: '23:45' }, at(15, 0, 10), null), true);
});

test('saving a schedule does not start the count of a moment already past', () => {
  assert.equal(isDue({ ...settings, savedAt: at(14, 2, 40) }, at(14, 2, 41), null), false);
});
