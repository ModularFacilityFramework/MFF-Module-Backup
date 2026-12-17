// The daily report, from made-up records in a throwaway database. Nothing else
// is read: there is no helper, no archive and no folder in this test.
const test = require('node:test');
const assert = require('node:assert');
const startDatabase = require('./throwawayDatabase');
const createBorgStore = require('../borg/store');
const createShareStore = require('../shares/store');
const createDailyReport = require('../report/dailyReport');

const at = (day, hour) => new Date(2026, 11, day, hour, 0);
// The report on 16/12/2026.
const DAY = { day: '2026-12-16', from: at(16, 0), to: at(17, 0) };

let db;
let borgStore;
let shareStore;
let build;
test.before(async () => { db = await startDatabase(); });
test.after(async () => { if (db) await db.stop(); });
test.beforeEach(async t => {
  if (!db) return t.skip('MariaDB is not installed here');
  for (const table of ['settings', 'borgs', 'borg_status', 'borg_runs', 'sbl01_folders']) await db.pool.query(`TRUNCATE backup_${table}`);
  borgStore = createBorgStore(db.pool);
  shareStore = createShareStore(db.pool);
  build = createDailyReport({ borgStore, shareStore });
});

const addBorg = (name, mode = 'active') => borgStore.addBorg({
  name, mode, sources: ['/made/up'], excludes: [], repo: `/made/up/${name}`, compression: 'lz4', prefix: 'x-',
  keepDaily: 7, keepWeekly: 4, keepMonthly: 6
});
const run = async (id, state, finishedAt, reason = null) => {
  await borgStore.enqueue(id, 'someone', finishedAt);
  const job = await borgStore.nextQueued();
  await borgStore.markRunning(job.id, finishedAt);
  await borgStore.finishRun(job.id, { state, reason }, finishedAt);
};

test('nothing recorded in MFF, even with an archive seen by a read', async () => {
  const empty = await build(DAY);
  assert.deepEqual([empty.sentence, empty.light, empty.needs], ['No backup run from MFF.', 'ok', []]);
  const id = await addBorg('Homes');
  // A cron backup that a saved read saw: not covered.
  await borgStore.saveStatus(id, { condition: 'ok', archives: { count: 1, newest: { name: 'a', time: '2026-12-16T02:00:00' } } }, at(16, 3));
  const report = await build(DAY);
  assert.deepEqual([report.sentence, report.light], ['No backup run from MFF.', 'ok']);
  assert.equal(report.graph, undefined);
});

test('finished, failed, did not start, and not run', async () => {
  const fine = await addBorg('Homes');
  const failed = await addBorg('Databases');
  const refused = await addBorg('GPU');
  const queued = await addBorg('Web');
  await addBorg('Idle');
  const kept = await addBorg('Old', 'archive_only');
  await run(fine, 'done', at(14, 23));
  await run(fine, 'done_warnings', at(16, 11));
  await run(failed, 'done', at(15, 9));
  await run(failed, 'failed', at(16, 10), 'create_failed');
  await run(refused, 'refused', at(16, 12), 'not_mounted');
  await run(kept, 'failed', at(16, 12), 'locked');
  await borgStore.enqueue(queued, 'someone', at(16, 20));

  const report = await build(DAY);
  assert.equal(report.sentence, 'In MFF: Homes finished; Databases failed; GPU and Web did not start; no run of Idle.');
  assert.equal(report.light, 'problem');
  assert.deepEqual(report.needs.map(n => n.text), [
    'Databases: the backup failed: Borg stopped with an error while backing up.',
    'GPU: the backup did not start: a disc or share is not mounted.',
    'Web: the backup did not start: it was still waiting in the queue.'
  ]);
  assert.equal(report.needs[0].link.path, '/dashboard?tab=backup');
  assert.equal(report.graph.type, 'nights');
  assert.deepEqual(report.graph.labels, ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16']);
  assert.deepEqual(report.graph.lights.slice(3), ['watch', 'ok', 'ok', 'problem']);
  assert.equal(report.figures.length, 4);
  assert.deepEqual(report.figures.map(f => [f.label, f.value]).slice(0, 2),
    [['Databases', '– – – – – ✓ ✕'], ['GPU', '– – – – – – ✕']]);
  assert.equal(JSON.stringify(report).includes('/made/up'), false);
});

test('a later good run clears a failed one; a run still going is said so', async () => {
  const a = await addBorg('A');
  const b = await addBorg('B');
  await run(a, 'failed', at(16, 9), 'locked');
  await run(a, 'done', at(16, 11));
  await borgStore.enqueue(b, 'someone', at(16, 23));
  await borgStore.markRunning((await borgStore.nextQueued()).id, at(16, 23));
  const report = await build(DAY);
  assert.equal(report.sentence, 'In MFF: A finished; B still running.');
  assert.deepEqual([report.light, report.needs], ['watch', []]);
});

test('copies to the second server', async () => {
  await shareStore.saveRun('anna', { state: 'done', complete: true }, at(16, 9));
  await shareStore.saveRun('bo', { state: 'failed', reason: 'rsync_12', complete: false }, at(16, 10));
  await shareStore.saveRun('cy', { state: 'cancelled', complete: false }, at(16, 11));
  await shareStore.saveRun('di', { state: 'done', complete: true }, at(15, 9));
  const report = await build(DAY);
  assert.equal(report.sentence, 'In MFF: copies of home folders to the second storage server: 1 finished, 1 failed.');
  assert.deepEqual(report.needs.map(n => n.text), ['Copy of bo to the second storage server failed: rsync stopped with an error (code 12).']);
  assert.equal(report.graph, undefined);

  // The name shown is the chosen folder's own name, from Setup.
  await shareStore.saveSettings({ fileShareBase: '', mirrorMount: '/mnt/mirror7', mirrorCopy: '/mnt/mirror7/homes', days: [], time: '03:00' }, at(1, 0));
  assert.equal((await build(DAY)).sentence, 'In MFF: copies of home folders to mirror7: 1 finished, 1 failed.');
});
