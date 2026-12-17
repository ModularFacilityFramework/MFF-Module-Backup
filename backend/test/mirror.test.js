// The second server's table and its Sync, on made-up folders: the real helper and the real
// rsync, with a folder that a made-up mountinfo file calls a mount.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const startDatabase = require('./throwawayDatabase');
const createStore = require('../homes/store');
const createShareStore = require('../shares/store');
const createMirrorService = require('../shares/mirrorService');
const createFileShareService = require('../shares/fileShareService');
const startSync = require('../shares/syncRunner');
const buildSharesRouter = require('../routes/sharesRoutes');

const HELPER = path.join(__dirname, '../../helper/mff-sbl01-sync');
const NIGHT = new Date(2026, 11, 14, 3, 0); // a Monday

let db;
let dir;
let homesBase;
let mount;
let copy;
let store;
let homesStore;
let now;
let mounted;
let rsync;
test.before(async () => { db = await startDatabase(); });
test.after(async () => { if (db) await db.stop(); });

const put = (file, text = 'x') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const ls = folder => {
  const found = [];
  const walk = (d, rel) => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
    if (e.isDirectory()) walk(path.join(d, e.name), path.join(rel, e.name));
    else found.push(path.join(rel, e.name));
  });
  walk(folder, '');
  return found.sort();
};

test.beforeEach(async t => {
  if (!db) return t.skip('MariaDB is not installed here');
  for (const table of ['settings', 'home_folders', 'share_items', 'share_counts', 'sbl01_folders', 'sync_queue']) {
    await db.pool.query(`TRUNCATE backup_${table}`);
  }
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-backup-mirror-'));
  homesBase = path.join(dir, 'homes');
  mount = path.join(dir, 'mirror');
  copy = path.join(mount, 'homes');
  fs.mkdirSync(copy, { recursive: true });
  put(path.join(homesBase, 'anna/a'), 'new');
  put(path.join(homesBase, 'anna/sub/b'), 'bbbb');
  put(path.join(homesBase, 'bo/f'));
  put(path.join(homesBase, 'cy/f'));
  put(path.join(copy, 'anna/stale'), 'old');
  put(path.join(copy, 'bo/keep-neighbour'), 'k');
  put(path.join(copy, 'oldtimer/f'), 'only up there');
  store = createShareStore(db.pool);
  homesStore = createStore(db.pool);
  now = NIGHT;
  mounted = true;
  rsync = '/usr/bin/rsync';
  await homesStore.saveSettings({ baseFolder: homesBase, days: [1], time: '02:00' }, new Date(2026, 11, 1));
  await homesStore.saveFolders(homesBase, ['anna', 'bo', 'cy'].map(name => ({ name, ownerUid: 1000, userName: `${name}1`, humanName: `${name} Person` })));
  await homesStore.saveFigures(homesBase, 'anna', { bytes: 4096, files: 2 }, NIGHT);
  await store.saveSettings({ fileShareBase: '', mirrorMount: mount, mirrorCopy: copy, days: [1], time: '03:00' }, new Date(2026, 11, 1));
});
test.afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

// The real helper, with its settings, lock and mount list in the test folder.
function helperCommand(settings = {}) {
  const conf = path.join(dir, 'conf');
  fs.writeFileSync(conf, `source=${settings.source || homesBase}\nmount=${mount}\ncopy=${settings.copy || copy}\n`, { mode: 0o644 });
  const info = path.join(dir, 'mountinfo');
  fs.writeFileSync(info, `22 1 8:1 / / rw - ext4 /dev/sda1 rw\n${settings.unmounted ? '' : `40 22 0:40 / ${mount} rw - cifs //s/x rw\n`}`);
  const code = `
import importlib.util, sys
from importlib.machinery import SourceFileLoader
sys.dont_write_bytecode = True
l = SourceFileLoader('h', ${JSON.stringify(HELPER)})
m = importlib.util.module_from_spec(importlib.util.spec_from_loader('h', l)); l.exec_module(m)
sys.exit(m.run(${JSON.stringify(conf)}, ${JSON.stringify(path.join(dir, 'lock'))}, ${process.getuid()}, ${JSON.stringify(info)}, 0, ${JSON.stringify(rsync)}, priority=False, tmpdir=${JSON.stringify(dir)}))`;
  return ['python3', '-c', code];
}

function fakeRsync(body) {
  const file = path.join(dir, 'fake-rsync');
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  rsync = file;
}

function service(options = {}) {
  return createMirrorService({
    store, homesStore, clock: () => now, pauseMs: 0,
    mountedType: () => (mounted ? 'cifs' : null),
    startSync: (folder, handlers) => startSync(folder, handlers, helperCommand(options.helper)),
    ...options.service
  });
}

const row = async (s, folder) => (await s.overview()).rows.find(r => r.folder === folder);
const refusal = async promise => promise.then(() => null, err => [err.code, err.status]);

test('sync copies new and changed files, deletes only inside that folder, then measures it', async () => {
  const s = service();
  await s.requestSync('anna', 'someone');
  await s.idle();
  assert.deepEqual(ls(path.join(copy, 'anna')), ['a', 'sub/b']);
  assert.deepEqual(ls(path.join(copy, 'bo')), ['keep-neighbour']); // another folder: untouched
  assert.deepEqual(ls(path.join(copy, 'oldtimer')), ['f']);
  assert.deepEqual(ls(path.join(homesBase, 'anna')), ['a', 'sub/b']); // the source is only read
  const anna = await row(s, 'anna');
  assert.equal(anna.run.state, 'done');
  assert.deepEqual(anna.lastSyncAt, now);
  assert.deepEqual([anna.targetBytes, anna.targetFiles], [7, 2]); // file length of what is there now
  assert.equal(anna.queue, null);
  assert.equal(anna.sourceBytes, 4096);
  assert.deepEqual([anna.userName, anna.humanName], ['anna1', 'anna Person']);
});

test('the rows: homes, folders only on mirror, and the ones not copied yet', async () => {
  const s = service();
  await s.tick(); // reads the copy
  await s.idle();
  const rows = (await s.overview()).rows;
  assert.deepEqual(rows.map(r => [r.folder, r.kind, r.onTarget]), [
    ['anna', 'home', true], ['bo', 'home', true], ['cy', 'home', false], ['oldtimer', 'only_target', true]
  ]);
  assert.equal(rows[2].targetBytes, null); // not on the mirror: no size, not 0
});

test('an empty source never deletes anything on the mirror', async () => {
  fs.rmSync(path.join(homesBase, 'bo/f'));
  const s = service();
  await s.requestSync('bo', 'someone');
  await s.idle();
  const bo = await row(s, 'bo');
  assert.deepEqual([bo.run.state, bo.run.reason, bo.lastSyncAt], ['failed', 'source_empty', null]);
  assert.deepEqual(ls(path.join(copy, 'bo')), ['keep-neighbour']);
});

test('a source that went missing after the list was made', async () => {
  const s = service();
  fs.rmSync(path.join(homesBase, 'cy'), { recursive: true });
  await s.requestSync('cy', 'someone'); // still in the saved list
  await s.idle();
  assert.deepEqual((await row(s, 'cy')).run.reason, 'source_missing');
  assert.equal(fs.existsSync(path.join(copy, 'cy')), false);
});

test('an unreadable source stops before anything is deleted', async t => {
  if (process.getuid() === 0) return t.skip('root reads everything');
  const closed = path.join(homesBase, 'bo');
  fs.chmodSync(closed, 0);
  try {
    const s = service();
    await s.requestSync('bo', 'someone');
    await s.idle();
    assert.equal((await row(s, 'bo')).run.reason, 'source_unreadable');
    assert.deepEqual(ls(path.join(copy, 'bo')), ['keep-neighbour']);
  } finally {
    fs.chmodSync(closed, 0o755);
  }
});

test('an unmounted target: no click is queued, and the helper refuses too', async () => {
  const s = service();
  mounted = false;
  assert.deepEqual(await refusal(s.requestSync('anna', 'someone')), ['not_mounted', 409]);
  assert.deepEqual((await store.listQueue()), []);
  mounted = true; // the backend believes it, the kernel does not
  const s2 = service({ helper: { unmounted: true } });
  await s2.requestSync('anna', 'someone');
  await s2.idle();
  assert.equal((await row(s2, 'anna')).run.reason, 'not_mounted');
  assert.deepEqual(ls(path.join(copy, 'anna')), ['stale']);
  assert.equal((await s2.overview()).mounted, true);
  mounted = false;
  const o = await s2.overview();
  assert.equal(o.mounted, false);
  assert.equal(o.rows.length, 3); // the saved list stays
});

test('an empty mount point (the share is mounted but its folder is gone)', async () => {
  fs.rmSync(copy, { recursive: true });
  const s = service();
  await s.requestSync('anna', 'someone');
  await s.idle();
  assert.equal((await row(s, 'anna')).run.reason, 'target_missing');
  assert.deepEqual(fs.readdirSync(mount), []);
});

test('names that differ only by case: the conflict is shown, nothing is synced', async () => {
  put(path.join(homesBase, 'software/f'));
  put(path.join(copy, 'Software/theirs'), 'different things');
  await homesStore.saveFolders(homesBase, ['anna', 'bo', 'cy', 'software'].map(name => ({ name, ownerUid: 1000, userName: null, humanName: null })));
  const s = service();
  await s.tick();
  await s.idle();
  const { rows } = await s.overview();
  const conflicts = rows.filter(r => r.kind === 'conflict');
  assert.deepEqual(conflicts.map(r => [r.folder, r.conflictWith]), [['Software', ['software']], ['software', ['Software']]]);
  assert.deepEqual(await refusal(s.requestSync('software', 'someone')), ['case_conflict', 409]);
  assert.deepEqual(ls(path.join(copy, 'Software')), ['theirs']);
  assert.equal(fs.existsSync(path.join(copy, 'software')), false);
});

test('folder names that are not Linux homes are refused', async () => {
  const s = service();
  for (const name of ['../x', '..', '.', '', 'oldtimer', 'anna/..', '/etc', 5, null, 'ANNA']) {
    const refused = await refusal(s.requestSync(name, 'someone'));
    assert.ok(refused && [400, 404].includes(refused[1]), String(name));
  }
  assert.deepEqual(await refusal(s.requestSync('back\\slash', 'someone')), ['name_not_storable', 400]);
  assert.deepEqual(await store.listQueue(), []);
  assert.equal(fs.existsSync(path.join(dir, 'x')), false);
});

test('two clicks at once: one rsync at a time, the rest wait in a visible queue', async () => {
  const log = path.join(dir, 'log');
  fakeRsync(`echo "start $(date +%s%N)" >> ${log}\nsleep 0.5\necho "end $(date +%s%N)" >> ${log}`);
  const s = service();
  for (const [folder, user] of [['anna', 'u1'], ['bo', 'u2'], ['cy', 'u3']]) await s.requestSync(folder, user);
  assert.deepEqual(await refusal(s.requestSync('bo', 'u2')), ['already_waiting', 409]); // a second click on the same folder
  const during = await s.overview();
  assert.equal(during.queued, 2);
  assert.deepEqual(during.rows.map(r => r.queue && [r.queue.state, r.queue.position]).slice(0, 3), [['running', 0], ['queued', 1], ['queued', 2]]);
  await s.idle();
  const events = fs.readFileSync(log, 'utf8').trim().split('\n').map(l => l.split(' ')[0]);
  assert.deepEqual(events, ['start', 'end', 'start', 'end', 'start', 'end']); // never two together
  assert.deepEqual(await store.listQueue(), []);
});

test('the helper itself refuses a second run while one is going', async () => {
  fakeRsync('sleep 1');
  const first = startSync('anna', { begin: () => true, progress() {}, problem() {} }, helperCommand());
  await new Promise(resolve => { setTimeout(resolve, 400); });
  const second = await startSync('bo', { begin: () => true, progress() {}, problem() {} }, helperCommand()).result;
  assert.deepEqual(second, { outcome: 'refused', reason: 'busy' });
  assert.equal((await first.result).outcome, 'end');
});

test('cancel: a waiting one leaves, the running one stops', async () => {
  fakeRsync('exec sleep 30');
  const s = service();
  await s.requestSync('anna', 'u');
  await s.requestSync('bo', 'u');
  while (!(await store.listQueue()).some(q => q.state === 'running')) await new Promise(resolve => { setTimeout(resolve, 20); });
  await new Promise(resolve => { setTimeout(resolve, 300); }); // rsync has started
  assert.equal(await s.cancel('bo'), true); // waiting
  assert.equal(await s.cancel('cy'), false);
  const started = Date.now();
  assert.equal(await s.cancel('anna'), true); // running
  await s.idle();
  assert.ok(Date.now() - started < 15000);
  const anna = await row(s, 'anna');
  assert.deepEqual([anna.run.state, anna.lastSyncAt], ['cancelled', null]);
  assert.equal((await row(s, 'bo')).run, null);
  assert.deepEqual(await store.listQueue(), []);
});

test('files the share cannot store are counted; names go to the log, not the row', async () => {
  fakeRsync(`printf "%s\\n" 'rsync: [receiver] mkstemp "/x/anna/bad\\name.XYZ" failed: Invalid argument (22)' >&2
printf "%s\\n" 'rsync: [receiver] mkstemp "/x/anna/bad\\two.XYZ" failed: Invalid argument (22)' >&2
printf "%s\\n" 'rsync error: some files/attrs were not transferred (see previous errors) (code 23) at main.c(1) [sender=3.5.0]' >&2
exit 23`);
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const s = service();
    await s.requestSync('anna', 'u');
    await s.idle();
    const anna = await row(s, 'anna');
    assert.deepEqual([anna.run.state, anna.run.notCopied, anna.run.deletesSkipped], ['done_notcopied', 2, false]);
    assert.deepEqual(anna.lastSyncAt, now);
    assert.equal(logged.filter(l => l.includes('bad\\name') || l.includes('bad\\two')).length, 2);
    assert.equal(JSON.stringify(anna).includes('bad'), false);
  } finally {
    console.error = original;
  }
});

test('names that differ only by case inside a home: one wins every time, the other is counted and logged', async () => {
  put(path.join(homesBase, 'anna/Case'), 'one');
  put(path.join(homesBase, 'anna/case'), 'two');
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const s = service();
    for (let i = 0; i < 2; i += 1) { // twice: the same one wins
      await s.requestSync('anna', 'u');
      await s.idle();
      const anna = await row(s, 'anna');
      assert.deepEqual([anna.run.state, anna.run.notCopied], ['done_notcopied', 1]);
      assert.deepEqual(anna.lastSyncAt, now);
      assert.deepEqual(ls(path.join(copy, 'anna')), ['Case', 'a', 'sub/b']);
      assert.equal(fs.readFileSync(path.join(copy, 'anna/Case'), 'utf8'), 'one');
    }
    assert.equal(logged.filter(l => l.includes('copied "Case", not copied "case"')).length, 2);
  } finally {
    console.error = original;
  }
});

test('a read error: rsync skipped its deletes, and the row says so; it is not a full sync', async () => {
  fakeRsync(`printf "%s\\n" 'rsync: [sender] opendir "/h/anna/z" failed: Permission denied (13)' >&2
printf "%s\\n" 'IO error encountered -- skipping file deletion' >&2
exit 23`);
  const s = service();
  await s.requestSync('anna', 'u');
  await s.idle();
  const anna = await row(s, 'anna');
  assert.deepEqual([anna.run.state, anna.run.readErrors, anna.run.deletesSkipped, anna.lastSyncAt], ['read_error', 1, true, null]);
});

test('other rsync failures', async () => {
  fakeRsync('exit 12');
  const s = service();
  await s.requestSync('anna', 'u');
  await s.idle();
  const anna = await row(s, 'anna');
  assert.deepEqual([anna.run.state, anna.run.reason, anna.lastSyncAt], ['failed', 'rsync_12', null]);
});

test('the helper is set to other folders than the app: nothing is copied', async () => {
  const marker = path.join(dir, 'started');
  fakeRsync(`touch ${marker}`);
  const s = service({ helper: { source: path.join(dir, 'elsewhere') } });
  fs.mkdirSync(path.join(dir, 'elsewhere/anna'), { recursive: true });
  put(path.join(dir, 'elsewhere/anna/f'));
  await s.requestSync('anna', 'u');
  await s.idle();
  assert.deepEqual([(await row(s, 'anna')).run.state, (await row(s, 'anna')).run.reason], ['failed', 'other_base']);
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(ls(path.join(copy, 'anna')), ['stale']);
});

test('the helper is not installed', async () => {
  const s = createMirrorService({
    store, homesStore, clock: () => now, pauseMs: 0, mountedType: () => 'cifs',
    startSync: (folder, handlers) => startSync(folder, handlers, ['/no/such/program'])
  });
  await s.requestSync('anna', 'u');
  await s.idle();
  assert.equal((await row(s, 'anna')).run.reason, 'helper_missing');
});

test('the queue survives a restart of the backend, and a sync that was running is marked', async () => {
  await store.enqueue('anna', 'u', now);
  await store.enqueue('bo', 'u', now);
  await db.pool.query("UPDATE backup_sync_queue SET state = 'running' WHERE folder_name = 'anna'");
  const s = service(); // a fresh backend
  assert.equal((await s.overview()).queued, 1); // visible before it starts
  await s.tick();
  await s.idle();
  assert.equal((await row(s, 'anna')).run.state, 'interrupted');
  assert.deepEqual(ls(path.join(copy, 'anna')), ['stale']); // not started again by itself
  assert.equal((await row(s, 'bo')).run.state, 'done'); // the waiting one went on
  assert.deepEqual(ls(path.join(copy, 'bo')), ['f']);
});

test('the backend stops during a sync: the helper is told to stop, and the row says interrupted', async () => {
  fakeRsync('exec sleep 30');
  const s = service();
  await s.requestSync('anna', 'u');
  while (!(await store.listQueue()).some(q => q.state === 'running')) await new Promise(resolve => { setTimeout(resolve, 20); });
  await new Promise(resolve => { setTimeout(resolve, 300); });
  await s.stop();
  await s.idle();
  assert.equal((await row(s, 'anna')).run.state, 'interrupted');
});

test('sizes on the mirror are measured on the schedule, only between syncs, and a missing share keeps them', async () => {
  const s = service();
  await s.tick(); // lists the copy; 03:00 on a Monday: also starts the count
  await s.idle();
  const o = await s.overview();
  assert.equal(o.lastCount.state, 'done');
  assert.deepEqual(o.rows.filter(r => r.onTarget).map(r => [r.folder, r.targetBytes, r.targetFiles]),
    [['anna', 3, 1], ['bo', 1, 1], ['oldtimer', 13, 1]]);

  mounted = false;
  now = new Date(2026, 11, 21, 3, 0);
  await s.tick();
  await s.idle();
  const after = await s.overview();
  assert.deepEqual(after.lastCount && [after.lastCount.state, after.lastCount.reason], ['failed', 'not_mounted']);
  assert.deepEqual(after.rows.filter(r => r.onTarget).map(r => r.targetBytes), [3, 1, 13]);
});

test('the mirror count waits for the file share count: one share at a time', async () => {
  let counting = true;
  const s = service({ service: { isFileShareCounting: () => counting } });
  await s.tick();
  await s.idle();
  assert.equal((await s.overview()).lastCount, null);
  counting = false;
  await s.fileShareCountEnded();
  await s.idle();
  assert.equal((await s.overview()).lastCount.state, 'done');
  assert.ok(createFileShareService); // the pair is wired together in backend/index.js
});

test('the API', async t => {
  let allowed = ['homes', 'setup'];
  const coreApi = {
    authenticateToken: (req, res, next) => { req.user = { id: 7, username: 'staff' }; next(); },
    requirePage: key => (req, res, next) => (allowed.includes(key) ? next() : res.status(403).json({ error: 'no' })),
    serverFolders: { check: async folder => (folder.startsWith(dir) ? { ok: true, path: folder } : { ok: false, error: 'This folder is not there' }) }
  };
  fakeRsync('sleep 0.2');
  const s = service();
  const fileShare = { overview: async () => ({ items: [] }) };
  const server = express().use(express.json()).use(buildSharesRouter(coreApi, store, fileShare, s)).listen(0);
  t.after(() => server.close());
  const call = async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
    });
    return [res.status, await res.json().catch(() => null)];
  };

  const [status, page] = await call('GET', '/mirror');
  assert.equal(status, 200);
  for (const text of [dir, mount, homesBase]) assert.equal(JSON.stringify(page).includes(text), false); // no server path for people who may only look
  assert.equal((await call('POST', '/mirror/sync', { folder: 'anna' }))[0], 202);
  assert.equal((await call('POST', '/mirror/sync', { folder: 'anna' }))[0], 409);
  assert.equal((await call('POST', '/mirror/sync', { folder: '../x' }))[0], 404);
  assert.equal((await call('POST', '/mirror/sync', {}))[0], 400);
  assert.equal((await call('POST', '/mirror/cancel', { folder: 'cy' }))[0], 404);
  await s.idle();

  allowed = ['homes']; // may look, not press
  assert.equal((await call('GET', '/mirror'))[0], 200);
  assert.equal((await call('POST', '/mirror/sync', { folder: 'bo' }))[0], 403);
  assert.equal((await call('POST', '/mirror/cancel', { folder: 'bo' }))[0], 403);
  assert.equal((await call('GET', '/shares/setup'))[0], 403);
  assert.deepEqual(await store.listQueue(), []);
  allowed = [];
  assert.equal((await call('GET', '/mirror'))[0], 403);

  allowed = ['homes', 'setup'];
  const good = { fileShareBase: dir, mirrorMount: mount, mirrorCopy: copy, days: [7, 1, 7], time: '23:30' };
  assert.deepEqual(await call('PUT', '/shares/setup', good), [200, { ...good, days: [1, 7] }]);
  assert.deepEqual((await call('GET', '/shares/setup'))[1], { ...good, days: [1, 7] });
  for (const wrong of [{ days: [8] }, { time: '24:00' }, { mirrorCopy: path.join(dir, 'other') }, { mirrorMount: '/etc' }, { fileShareBase: 5 }]) {
    assert.equal((await call('PUT', '/shares/setup', { ...good, ...wrong }))[0], 400, JSON.stringify(wrong));
  }
  assert.equal((await call('PUT', '/shares/setup', { ...good, fileShareBase: '' }))[0], 200); // a share may be left out
});
