// The daily report, from made-up records in a throwaway database. Nothing else
// is read: there is no helper, no archive and no folder in this test.
const test = require('node:test');
const assert = require('node:assert');
const startDatabase = require('./throwawayDatabase');
const createBorgStore = require('../borg/store');
const createShareStore = require('../shares/store');
const createDailyReport = require('../report/dailyReport');

const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute);
// The report on 16/12/2026.
const DAY = { day: '2026-12-16', from: at(16, 0), to: at(17, 0) };
const dates = { formatDateTime: d => `<${d.getDate()}/${d.getMonth() + 1} ${d.getHours()}:00>` };
const local = d => {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00.000000`;
};

let db;
let borgStore;
let shareStore;
let build;
test.before(async () => { db = await startDatabase(); });
test.after(async () => { if (db) await db.stop(); });
test.beforeEach(async t => {
  if (!db) return t.skip('MariaDB is not installed here');
  for (const table of ['borgs', 'borg_status', 'borg_runs', 'borg_seen', 'sbl01_folders']) {
    await db.pool.query(`TRUNCATE backup_${table}`);
  }
  borgStore = createBorgStore(db.pool);
  shareStore = createShareStore(db.pool);
  build = createDailyReport({ borgStore, shareStore, dates });
});

const addBorg = (name, mode = 'active') => borgStore.addBorg({
  name, mode, sources: ['/made/up'], excludes: [], repo: `/made/up/${name}`, compression: 'lz4', prefix: 'x-',
  keepDaily: 7, keepWeekly: 4, keepMonthly: 6
});
// What a read of a Borg saves: its newest archive, and when it was read.
const read = (id, newest, readAt, condition = 'ok') => borgStore.saveStatus(id, {
  condition, ...(condition === 'ok' ? { archives: { count: 1, newest: { name: 'a', time: local(newest) } } } : {})
}, readAt);
const run = async (id, state, finishedAt, reason = null) => {
  await borgStore.enqueue(id, 'someone', finishedAt);
  const job = await borgStore.nextQueued();
  await borgStore.markRunning(job.id, finishedAt);
  await borgStore.finishRun(job.id, { state, reason }, finishedAt);
};

test('nothing recorded at all', async () => {
  const report = await build(DAY);
  assert.equal(report.sentence, 'No backup recorded.');
  assert.equal(report.light, 'watch');
  await addBorg('Homes');
  const one = await build(DAY);
  assert.equal(one.sentence, 'No backup recorded for Homes.');
  assert.deepEqual([one.light, one.needs, one.graph.lights[6]], ['watch', [], 'watch']);
  assert.equal(one.figures[0].value, '– – – – – – –');
});

test('finished, failed, did not run, and what is not known', async () => {
  const fine = await addBorg('Homes');
  const failed = await addBorg('Databases');
  const missed = await addBorg('GPU');
  const unread = await addBorg('Web');
  const kept = await addBorg('Old', 'archive_only');
  // Homes: a nightly job outside MFF, at 23:00, seen by reads the next morning.
  for (let day = 12; day <= 15; day += 1) await read(fine, at(day, 23), at(day + 1, 5));
  await run(failed, 'done', at(14, 23));
  await run(failed, 'failed', at(16, 10), 'create_failed');
  // GPU: the last archive is from the 14th; read again after the night of the 16th.
  await read(missed, at(14, 23), at(16, 18));
  // Web: not read since before the night ended, so nobody knows.
  await read(unread, at(14, 23), at(15, 5));
  await read(kept, at(1, 1), at(16, 18));

  const report = await build(DAY);
  assert.equal(report.sentence, 'Homes finished; Databases failed; GPU did not run; no backup recorded for Web.');
  assert.equal(report.light, 'problem');
  assert.deepEqual(report.needs.map(n => n.text), [
    'Databases: the backup failed: Borg stopped with an error while backing up.',
    'GPU: the planned backup did not run (last one <14/12 23:00>).'
  ]);
  assert.equal(report.needs[0].link.path, '/dashboard?tab=backup');
  assert.deepEqual(report.graph.labels, ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16']);
  assert.equal(report.graph.type, 'nights');
  const marks = Object.fromEntries(report.figures.map(f => [f.label, f.value]));
  assert.equal(marks.Homes, '– – – ✓ ✓ ✓ ✓');
  assert.equal(marks.GPU, '– – – – – ✓ ✕');
  assert.equal(report.figures.length, 4);
  assert.equal(JSON.stringify(report).includes('/made/up'), false);
});

test('a later good run clears a failed one; a run still going is said so', async () => {
  const a = await addBorg('A');
  const b = await addBorg('B');
  await run(a, 'failed', at(16, 9), 'locked');
  await run(a, 'done_warnings', at(16, 11));
  await borgStore.enqueue(b, 'someone', at(16, 23));
  await borgStore.markRunning((await borgStore.nextQueued()).id, at(16, 23));
  const report = await build(DAY);
  assert.equal(report.sentence, 'A finished; B still running.');
  assert.deepEqual([report.light, report.needs], ['watch', []]);
});

test('an archive read as not mounted, and no backup since', async () => {
  const id = await addBorg('Homes');
  await read(id, at(10, 23), at(11, 5));
  await read(id, at(10, 23), at(16, 18), 'not_mounted');
  const report = await build(DAY);
  assert.equal(report.light, 'problem');
  assert.equal(report.needs[0].text, 'Homes: no backup recorded, the archive is not mounted (last one <10/12 23:00>).');
});

test('copies to sbl01 are reported, and none is ever missed', async () => {
  await shareStore.saveRun('anna', { state: 'done', complete: true }, at(16, 9));
  await shareStore.saveRun('bo', { state: 'failed', reason: 'rsync_12', complete: false }, at(16, 10));
  await shareStore.saveRun('cy', { state: 'cancelled', complete: false }, at(16, 11));
  await shareStore.saveRun('di', { state: 'done', complete: true }, at(15, 9));
  const report = await build(DAY);
  assert.equal(report.sentence, 'Copies of home folders to sbl01: 1 finished, 1 failed.');
  assert.deepEqual(report.needs.map(n => n.text), ['Copy of bo to sbl01 failed: rsync stopped with an error (code 12).']);
  assert.equal(report.graph, undefined);
});
