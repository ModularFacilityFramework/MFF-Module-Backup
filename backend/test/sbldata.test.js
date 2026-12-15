// The sbl-data table, on made-up folders. Nothing here ever writes to the "share".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const startDatabase = require('./throwawayDatabase');
const createShareStore = require('../shares/store');
const createSbldataService = require('../shares/sbldataService');
const walker = require('../shares/walker');
const { parsePersonFolder } = require('../shares/names');
const { listShare } = require('../shares/listing');
const { parseMountInfo } = require('../shares/mounts');

const NIGHT = new Date(2026, 11, 14, 3, 0); // a Monday

let db;
let dir;
let base;
let store;
let now;
let mounted;
test.before(async () => { db = await startDatabase(); });
test.after(async () => { if (db) await db.stop(); });

const put = (rel, text = 'x') => {
  const file = path.join(base, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test.beforeEach(async t => {
  if (!db) return t.skip('MariaDB is not installed here');
  for (const table of ['settings', 'share_items', 'share_counts']) await db.pool.query(`TRUNCATE backup_${table}`);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-backup-sbldata-'));
  base = path.join(dir, 'sbl-data');
  put('alumni/lewis/ab12_Anna_Example/f1', 'x'.repeat(100));
  put('alumni/lewis/ab12_Anna_Example/deep/f2', 'x'.repeat(2000));
  put('alumni/lewis/cd34_Bo_Li_predebian/f1', 'x'.repeat(30));
  put('alumni/lewis/not a pattern/f1', 'x'.repeat(5));
  put('alumni/lewis/loose.txt', 'x'.repeat(7));
  put('alumni/noble/ef56_Cy_Dee/f1', 'x'.repeat(11));
  put('os_backup/pc1/f', 'x'.repeat(4000));
  put('os_backup/pc2/g', 'x'.repeat(1));
  put('Leica Suite/x', 'x'.repeat(9));
  store = createShareStore(db.pool);
  now = NIGHT;
  mounted = true;
  await store.saveSettings({ sbldataBase: base, sbl01Mount: '', sbl01Copy: '', days: [1], time: '03:00' }, new Date(2026, 11, 1));
});
test.afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

function service(options = {}) {
  return createSbldataService({
    store, clock: () => now, mountedType: () => (mounted ? 'cifs' : null), pauseMs: 0, ...options
  });
}

const rows = async s => Object.fromEntries((await s.overview()).items.map(i => [i.rel_path + (i.kind === 'loose' ? ' (loose)' : ''), i]));

// A tree's names and times, to see that nothing was written.
function snapshot(folder) {
  const found = [];
  for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
    const p = path.join(folder, e.name);
    const st = fs.lstatSync(p);
    found.push([p, st.mtimeMs, st.size]);
    if (e.isDirectory()) found.push(...snapshot(p));
  }
  return found;
}

test('names: <user name>_<Human Name>, with or without _predebian, or no fit', () => {
  assert.deepEqual(parsePersonFolder('ab12_Anna_Example'), { userName: 'ab12', humanName: 'Anna Example' });
  assert.deepEqual(parsePersonFolder('cd34_JennRoss_predebian'), { userName: 'cd34', humanName: 'JennRoss' });
  for (const odd of ['nounderscore', '_nouser', 'user_', 'user__', 'x_predebian']) {
    assert.deepEqual(parsePersonFolder(odd), { userName: null, humanName: null }, odd);
  }
});

test('mountinfo: only an exact mount point counts', () => {
  const mounts = parseMountInfo('36 35 98:0 / /home/data/sbl-data rw,relatime shared:1 - cifs //srv/x rw\n40 1 8:1 / /with\\040space rw - ext4 /dev/x rw\n');
  assert.equal(mounts.get('/home/data/sbl-data'), 'cifs');
  assert.equal(mounts.get('/with space'), 'ext4');
  assert.equal(mounts.get('/home/data'), undefined);
});

test('what is listed: persons, loose files, os_backup folders, other top folders', async () => {
  const list = await listShare(base);
  const kinds = Object.fromEntries(list.map(i => [`${i.kind}:${i.relPath}`, [i.group, i.folder, i.userName, i.humanName]]));
  assert.deepEqual(kinds, {
    'person:alumni/lewis/ab12_Anna_Example': ['lewis', 'ab12_Anna_Example', 'ab12', 'Anna Example'],
    'person:alumni/lewis/cd34_Bo_Li_predebian': ['lewis', 'cd34_Bo_Li_predebian', 'cd34', 'Bo Li'],
    'person:alumni/lewis/not a pattern': ['lewis', 'not a pattern', null, null],
    'loose:alumni/lewis': ['lewis', '', null, null],
    'person:alumni/noble/ef56_Cy_Dee': ['noble', 'ef56_Cy_Dee', 'ef56', 'Cy Dee'],
    'os_backup:os_backup/pc1': [null, 'pc1', null, null],
    'os_backup:os_backup/pc2': [null, 'pc2', null, null],
    'top:Leica Suite': [null, 'Leica Suite', null, null]
  });
});

test('a scheduled count: file length, files, and nothing written to the share', async () => {
  fs.symlinkSync(path.join(base, 'os_backup'), path.join(base, 'alumni/lewis/ab12_Anna_Example/link')); // not followed
  const before = snapshot(base);
  const s = service();
  await s.tick();
  const { lastCount, nextCount } = await s.overview();
  assert.equal(lastCount.state, 'done');
  assert.equal(lastCount.folders_done, 8);
  assert.deepEqual(nextCount, new Date(2026, 11, 21, 3, 0));
  const r = await rows(s);
  const anna = r['alumni/lewis/ab12_Anna_Example'];
  assert.deepEqual([anna.size_bytes, anna.file_count], [100 + 2000 + fs.lstatSync(path.join(base, 'alumni/lewis/ab12_Anna_Example/link')).size, 3]);
  assert.deepEqual(anna.measured_at, NIGHT);
  assert.deepEqual([r['alumni/lewis (loose)'].size_bytes, r['alumni/lewis (loose)'].file_count], [7, 1]); // only the loose file
  assert.deepEqual([r['os_backup/pc1'].size_bytes, r['Leica Suite'].size_bytes], [4000, 9]);
  assert.deepEqual(snapshot(base), before);

  // Not twice for the same moment, and never from reading the page.
  now = new Date(2026, 11, 14, 3, 10);
  await s.tick();
  assert.deepEqual((await s.overview()).lastCount.started_at, NIGHT);
});

test('a new top-level folder and a new person appear by themselves', async () => {
  now = new Date(2026, 11, 14, 12, 0); // not a time to count
  const s = service();
  await s.tick();
  assert.equal(Object.keys(await rows(s)).length, 8);
  put('Brand New/x');
  put('alumni/noble/gh78_Di_Ex/x');
  now = new Date(2026, 11, 14, 14, 0);
  await s.tick();
  const r = await rows(s);
  assert.ok(r['Brand New'] && r['alumni/noble/gh78_Di_Ex']);
  assert.equal(r['Brand New'].size_bytes, null); // not measured yet, never shown as 0
});

test('a failed or partial count keeps the last good figures', async t => {
  if (process.getuid() === 0) return t.skip('root reads everything');
  const s = service();
  await s.tick();
  const before = (await rows(s))['alumni/lewis/ab12_Anna_Example'];
  assert.equal(before.size_bytes, 2100);

  put('alumni/lewis/ab12_Anna_Example/new', 'x'.repeat(50000));
  const closed = path.join(base, 'alumni/lewis/ab12_Anna_Example/deep');
  fs.chmodSync(closed, 0);
  now = new Date(2026, 11, 21, 3, 0);
  try {
    await s.tick();
  } finally {
    fs.chmodSync(closed, 0o755);
  }
  const after = (await rows(s))['alumni/lewis/ab12_Anna_Example'];
  assert.deepEqual([after.size_bytes, after.file_count, after.count_problem], [2100, 2, 'unreadable']);
  assert.deepEqual(after.measured_at, NIGHT);
});

test('a missing share keeps the last figures and says so; it never shows 0', async () => {
  const s = service();
  await s.tick();
  mounted = false;
  fs.rmSync(path.join(base, 'alumni'), { recursive: true }); // what an empty mount point looks like
  now = new Date(2026, 11, 21, 3, 0);
  await s.tick();
  const o = await s.overview();
  assert.equal(o.mounted, false);
  assert.equal(o.listOk, false);
  assert.equal(o.items.length, 8);
  assert.ok(o.items.every(i => i.size_bytes !== 0 && i.size_bytes !== null));
  assert.deepEqual([o.lastCount.state, o.lastCount.reason], ['failed', 'not_mounted']);
});

test('the share vanishes in the middle of a count', async () => {
  const s = service({
    measure: (folder, options) => {
      const run = walker.measure(folder, options);
      mounted = false; // gone after the first folder
      return run;
    }
  });
  await s.tick();
  const o = await s.overview();
  assert.deepEqual([o.lastCount.state, o.lastCount.reason], ['failed', 'not_mounted']);
  assert.ok(o.items.every(i => i.size_bytes === null && i.measured_at === null)); // nothing it said was saved
});

test('an empty share does not empty the list', async () => {
  const s = service();
  await s.tick();
  for (const sub of fs.readdirSync(base)) fs.rmSync(path.join(base, sub), { recursive: true });
  now = new Date(2026, 11, 21, 3, 0);
  await s.tick();
  const o = await s.overview();
  assert.equal(o.items.length, 8);
  assert.equal(o.listOk, false);
});

test('a folder that goes away is dropped and keeps no figures', async () => {
  now = new Date(2026, 11, 14, 12, 0);
  const s = service();
  await s.tick();
  fs.rmSync(path.join(base, 'os_backup/pc2'), { recursive: true });
  now = new Date(2026, 11, 14, 14, 0);
  await s.tick();
  assert.equal((await rows(s))['os_backup/pc2'], undefined);
});

test('the count stops with the backend', async () => {
  const s = service({
    measure: (folder, options) => {
      const run = walker.measure(folder, options);
      s.stop();
      return run;
    }
  });
  await s.tick();
  assert.equal((await s.overview()).lastCount.state, 'interrupted');
});

test('a count cut off with the backend is not shown as running', async () => {
  await store.startCount('sbldata', NIGHT);
  now = new Date(2026, 11, 14, 12, 0);
  const s = service();
  assert.equal((await s.overview()).lastCount.state, 'interrupted');
});

test('the walker: length of files, files, links not followed, flat, and what it cannot read', async () => {
  const result = await walker.measure(path.join(base, 'alumni/lewis/ab12_Anna_Example')).result;
  assert.deepEqual(result, { ok: true, bytes: 2100, files: 2 });
  const flat = await walker.measure(path.join(base, 'alumni/lewis'), { flat: true }).result;
  assert.deepEqual(flat, { ok: true, bytes: 7, files: 1 });
  assert.deepEqual(await walker.measure(path.join(base, 'nothing')).result, { ok: false, reason: 'gone' });
  assert.deepEqual(await walker.measure(path.join(base, 'Leica Suite'), { command: ['/no/such/program'] }).result, { ok: false, reason: 'helper_missing' });
  if (process.getuid() !== 0) {
    fs.chmodSync(path.join(base, 'os_backup/pc1'), 0);
    try {
      assert.deepEqual(await walker.measure(path.join(base, 'os_backup')).result, { ok: false, reason: 'unreadable' });
    } finally {
      fs.chmodSync(path.join(base, 'os_backup/pc1'), 0o755);
    }
  }
});
