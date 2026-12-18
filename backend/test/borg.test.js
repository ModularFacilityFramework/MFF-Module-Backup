// The Borg tab on made-up folders and made-up archives: the real helper, with a
// stand-in for the borg program. No real archive is read and no real Borg is run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const startDatabase = require('./throwawayDatabase');
const createBorgStore = require('../borg/store');
const createBorgService = require('../borg/borgService');
const startHelper = require('../borg/borgRunner');
const buildBorgRouter = require('../routes/borgRoutes');
const createPresetLoader = require('../borg/presets');

const HELPER = path.join(__dirname, '../../helper/mff-borg');
const FAKE = path.join(__dirname, '../../helper/test/fake_borg');
const NOW = new Date('2026-12-15T12:00:00');

let db;
let dir;
let src;
let arch;
let store;
let now;
let mountLines;
let extraConf;
let helperBroken;
test.before(async () => { db = await startDatabase(); });
test.after(async () => { if (db) await db.stop(); });

const make = (...parts) => { const p = path.join(dir, ...parts); fs.mkdirSync(p, { recursive: true }); return p; };
const repoAt = name => {
  const repo = path.join(arch, name);
  fs.mkdirSync(path.join(repo, 'data/0'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'data/0/1'), 'x'.repeat(500));
  fs.writeFileSync(path.join(repo, 'config'), '[repository]\nversion = 1\nid = abc\n');
  return repo;
};
const seed = (repo, items) => {
  fs.mkdirSync(path.join(repo, 'fake'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'fake/archives.json'), JSON.stringify(items.map(([name, time]) => ({ name, time }))));
};
const mode = (repo, text) => fs.writeFileSync(path.join(repo, 'fake/mode'), text);
const calls = repo => {
  try { return fs.readFileSync(path.join(repo, 'fake/calls.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch (e) { return []; }
};
const names = repo => JSON.parse(fs.readFileSync(path.join(repo, 'fake/archives.json'), 'utf8')).map(a => a.name);

test.beforeEach(async t => {
  if (!db) return t.skip('MariaDB is not installed here');
  for (const table of ['borgs', 'borg_status', 'borg_runs', 'borg_loaded']) await db.pool.query(`TRUNCATE backup_${table}`);
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mff-backup-borg-')));
  src = make('data');
  fs.writeFileSync(path.join(src, 'f'), 'data');
  arch = make('archives');
  store = createBorgStore(db.pool);
  now = NOW;
  mountLines = [];
  extraConf = '';
  helperBroken = false;
});
test.afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

function helperCommand() {
  if (helperBroken) return ['/nonexistent/mff-borg'];
  const conf = path.join(dir, 'conf');
  fs.writeFileSync(conf, `borg=${FAKE}\nsource_root=${src}\nrepo_root=${arch}\n${extraConf}`, { mode: 0o644 });
  const info = path.join(dir, 'mountinfo');
  fs.writeFileSync(info, `22 1 8:1 / / rw - ext4 /dev/sda1 rw\n${mountLines.map(m => `40 22 0:40 / ${m} rw - cifs //s/x rw`).join('\n')}\n`);
  const code = `
import importlib.util, sys
from importlib.machinery import SourceFileLoader
sys.dont_write_bytecode = True
l = SourceFileLoader('h', ${JSON.stringify(HELPER)})
m = importlib.util.module_from_spec(importlib.util.spec_from_loader('h', l)); l.exec_module(m)
sys.exit(m.run(${JSON.stringify(conf)}, ${JSON.stringify(path.join(dir, 'lock'))}, ${process.getuid()}, ${JSON.stringify(info)}, 0, priority=False, wait=5))`;
  return ['python3', '-c', code];
}
const runHelper = (request, onMessage) => startHelper(request, onMessage, helperCommand());

function service(options = {}) {
  return createBorgService({ store, runHelper, clock: () => now, timers: false, saveEveryMs: 0, ...options });
}
const settings = (repo, extra = {}) => ({
  name: 'Lab data', mode: 'active', sources: [src], excludes: ['*/.cache/*'], repo, compression: 'lz4', prefix: 'oldhost-',
  keepDaily: 7, keepWeekly: 4, keepMonthly: 6, ...extra
});
const find = async (s, name) => (await s.overview()).borgs.find(b => b.name === name);
const refusal = async promise => promise.then(() => null, err => [err.code, err.status]);

async function read(s, id) {
  s.reread(id);
  await s.idle();
}

test('a good archive is shown with its figures and the date they were read', async () => {
  const repo = repoAt('g5');
  seed(repo, [['oldhost-a', '2026-12-13T23:00:00'], ['oldhost-b', '2026-12-14T23:00:00']]);
  const s = service();
  const id = await store.addBorg(settings(repo));
  await read(s, id);
  const b = await find(s, 'Lab data');
  assert.equal(b.state, 'ok');
  assert.equal(b.status.archives.count, 2);
  assert.equal(b.status.archives.newest.name, 'oldhost-b');
  assert.equal(b.status.archives.oldest.name, 'oldhost-a');
  assert.equal(b.status.borgVersion, 'borg 1.4.0');
  assert.equal(calls(repo).some(c => c.argv.includes('--bypass-lock')), false); // an active archive is read with Borg's lock
  assert.equal(b.status.stored.bytes, 500);
  assert.ok(b.status.free.total > 0); // a local disc: free space is meaningful
  assert.deepEqual(b.readAt, NOW);
});

test('an old, an empty, a missing, a locked and an unmounted archive are each shown as exactly that', async () => {
  const s = service();
  const old = repoAt('old');
  seed(old, [['oldhost-a', '2026-12-01T23:00:00']]);
  const empty = repoAt('empty');
  seed(empty, []);
  const locked = repoAt('locked');
  seed(locked, [['oldhost-a', '2026-12-14T23:00:00']]);
  fs.mkdirSync(path.join(locked, 'lock.exclusive'));
  fs.writeFileSync(path.join(locked, 'lock.exclusive', 'host1@4242.7'), '');
  const notRepo = path.join(arch, 'plain');
  fs.mkdirSync(notRepo);
  const ids = {};
  for (const [name, repo] of [['old', old], ['empty', empty], ['locked', locked], ['missing', path.join(arch, 'nothing')], ['plain', notRepo]]) {
    ids[name] = await store.addBorg(settings(repo, { name, prefix: `${name}-` }));
  }
  extraConf = `repo_mount=${path.join(arch, 'share')}\n`;
  const share = repoAt('share/x');
  seed(share, [['oldhost-a', '2026-12-14T23:00:00']]);
  ids.share = await store.addBorg(settings(share, { name: 'share', prefix: 'share-' }));
  for (const id of Object.values(ids)) await read(s, id);
  const states = Object.fromEntries((await s.overview()).borgs.map(b => [b.name, b.state]));
  assert.deepEqual(states, { old: 'stale', empty: 'empty', locked: 'locked', missing: 'missing', plain: 'not_repo', share: 'not_mounted' });
  const lock = (await find(s, 'locked')).status.locks.exclusive[0];
  assert.equal(lock.host, 'host1');
  assert.equal(lock.pid, 4242);
  assert.ok(fs.existsSync(path.join(locked, 'lock.exclusive'))); // a lock is shown, never broken
  assert.equal((await find(s, 'empty')).status.archives.count, 0);
  assert.equal((await find(s, 'missing')).status.archives, null); // never "0"
  mountLines = [path.join(arch, 'share')];
  await read(s, ids.share);
  assert.equal((await find(s, 'share')).state, 'ok');
});

test('a read that cannot be made, or finds the archive gone, never wipes the last good figures', async () => {
  const repo = repoAt('g5');
  seed(repo, [['oldhost-a', '2026-12-14T23:00:00']]);
  const s = service();
  const id = await store.addBorg(settings(repo));
  await read(s, id);
  now = new Date('2026-12-15T13:00:00');
  helperBroken = true;
  await read(s, id);
  let b = await find(s, 'Lab data');
  assert.equal(b.state, 'ok'); // the saved read still stands...
  assert.equal(b.readError, 'helper_missing'); // ...and says that the newer one failed
  assert.equal(b.status.archives.count, 1);
  helperBroken = false;
  fs.renameSync(repo, `${repo}-away`);
  await read(s, id);
  b = await find(s, 'Lab data');
  assert.equal(b.state, 'missing');
  assert.equal(b.status.archives, null);
  assert.equal(b.lastGood.archives.count, 1); // shown beside, with its own date
  assert.deepEqual(b.lastGood.at, NOW);
  assert.equal(b.readError, null);
});

test('a run creates, then prunes only what starts with its prefix', async () => {
  const repo = repoAt('g5');
  seed(repo, [['oldhost-1', '2026-12-10T23:00:00'], ['oldhost-2', '2026-12-11T23:00:00'], ['other-1', '2026-12-01T23:00:00']]);
  const s = service();
  const id = await store.addBorg(settings(repo, { keepDaily: 2 }));
  await s.requestRun(id, 'staff');
  await s.idle();
  const b = await find(s, 'Lab data');
  assert.equal(b.lastRun.state, 'done');
  assert.equal(b.lastRun.files, 12);
  assert.equal(b.lastRun.original, 1500000);
  assert.equal(b.lastRun.createRc, 0);
  assert.deepEqual(names(repo).sort(), ['oldhost-2026-12-15T10:00:00', 'oldhost-2', 'other-1'].sort()); // other-1 is not ours
  assert.match(b.lastRun.log, /A \/src\/file0/);
  const prune = calls(repo).find(c => c.argv[0] === 'prune');
  assert.ok(prune.argv.includes('oldhost-*'));
  assert.equal(prune.argv.at(-1), repo);
  assert.equal(b.status.archives.count, 3); // read again after the run
  assert.equal(b.open, null);
});

test('warnings, a failed backup (no prune) and a failed prune are told apart', async () => {
  const repo = repoAt('g5');
  seed(repo, [['oldhost-1', '2026-12-10T23:00:00']]);
  const s = service();
  const id = await store.addBorg(settings(repo));
  for (const [text, state, reason] of [['warn', 'done_warnings', null], ['warn100', 'done_warnings', null], ['fail', 'failed', 'create_failed'], ['prunefail', 'failed', 'prune_failed']]) {
    mode(repo, text);
    await s.requestRun(id, 'staff');
    await s.idle();
    const run = (await find(s, 'Lab data')).lastRun;
    assert.equal(run.state, state, text);
    assert.equal(run.reason, reason, text);
  }
  assert.equal(calls(repo).filter(c => c.argv[0] === 'prune').length, 3); // not after the failed backup
});

test('a missing or unmounted archive, a missing source or a lock stops the run, and nothing is made or broken', async () => {
  const s = service();
  const gone = path.join(arch, 'gone');
  const idGone = await store.addBorg(settings(gone, { name: 'gone', prefix: 'gone-' }));
  await s.requestRun(idGone, 'staff');
  await s.idle();
  assert.deepEqual([(await find(s, 'gone')).lastRun.state, (await find(s, 'gone')).lastRun.reason], ['refused', 'repo_missing']);
  assert.equal(fs.existsSync(gone), false); // never made by a run

  extraConf = `repo_mount=${path.join(arch, 'share')}\n`;
  const share = repoAt('share/x');
  const idShare = await store.addBorg(settings(share, { name: 'share', prefix: 'share-' }));
  await s.requestRun(idShare, 'staff');
  await s.idle();
  assert.equal((await find(s, 'share')).lastRun.reason, 'not_mounted');
  assert.deepEqual(calls(share), []); // Borg was not even started

  const locked = repoAt('locked');
  fs.mkdirSync(path.join(locked, 'lock.exclusive'));
  fs.writeFileSync(path.join(locked, 'lock.exclusive', 'other@99.1'), '');
  const idLock = await store.addBorg(settings(locked, { name: 'locked', prefix: 'lock-' }));
  await s.requestRun(idLock, 'staff');
  await s.idle();
  assert.equal((await find(s, 'locked')).lastRun.reason, 'locked');
  assert.match((await find(s, 'locked')).lastRun.log, /other:99/);
  assert.equal(fs.existsSync(path.join(locked, 'lock.exclusive', 'other@99.1')), true);
  assert.equal(calls(locked).some(c => ['create', 'prune', 'break-lock'].includes(c.argv[0])), false);

  const empty = make('data2');
  const repo = repoAt('g5');
  const idEmpty = await store.addBorg(settings(repo, { name: 'noSource', prefix: 'n-', sources: [empty] }));
  extraConf = `source_root=${dir}\n`;
  await s.requestRun(idEmpty, 'staff');
  await s.idle();
  assert.equal((await find(s, 'noSource')).lastRun.reason, 'source_empty');
});

test('an archive-only Borg is never run, even if it was waiting when it was changed', async () => {
  const repo = repoAt('retired');
  seed(repo, [['retired-a', '2026-01-01T23:00:00']]);
  const s = service();
  const id = await store.addBorg(settings(repo, { name: 'Retired', mode: 'archive_only', prefix: 'retired-' }));
  assert.deepEqual(await refusal(s.requestRun(id, 'staff')), ['archive_only', 409]);
  await read(s, id);
  const b = await find(s, 'Retired');
  assert.equal(b.state, 'ok'); // an old archive that is only kept is not "stale"
  assert.equal(b.status.archives.count, 1);
  assert.equal(calls(repo).some(c => ['create', 'prune'].includes(c.argv[0])), false);
  assert.ok(calls(repo).some(c => c.argv.includes('--bypass-lock'))); // read without writing lock files into it

  await store.updateBorg(id, { ...settings(repo, { name: 'Retired', prefix: 'retired-' }) });
  // Queued straight into the database: requestRun would wake the loop, which
  // could start the run before the Borg is changed.
  await store.enqueue(id, 'staff', now);
  await store.updateBorg(id, { ...settings(repo, { name: 'Retired', mode: 'archive_only', prefix: 'retired-' }) });
  await s.tick();
  await s.idle();
  assert.equal((await find(s, 'Retired')).lastRun.reason, 'archive_only');
  assert.equal(calls(repo).some(c => ['create', 'prune'].includes(c.argv[0])), false);
});

test('one Borg at a time, in the order asked; a cancel stops the running one and the next goes on', async () => {
  const a = repoAt('a');
  const b = repoAt('b');
  seed(a, [['a-1', '2026-12-14T23:00:00']]);
  seed(b, [['b-1', '2026-12-14T23:00:00']]);
  mode(a, 'sleep');
  const s = service();
  const idA = await store.addBorg(settings(a, { name: 'A', prefix: 'a-' }));
  const idB = await store.addBorg(settings(b, { name: 'B', prefix: 'b-' }));
  await s.requestRun(idA, 'staff');
  await s.requestRun(idB, 'staff');
  assert.deepEqual(await refusal(s.requestRun(idA, 'staff')), ['already_waiting', 409]);
  for (let i = 0; i < 100; i += 1) {
    const open = (await find(s, 'A')).open;
    if (open && open.state === 'running') break;
    await new Promise(r => { setTimeout(r, 50); });
  }
  const during = await s.overview();
  assert.equal(during.borgs.find(x => x.name === 'A').open.state, 'running');
  assert.deepEqual([during.borgs.find(x => x.name === 'B').open.state, during.borgs.find(x => x.name === 'B').open.position], ['queued', 1]);
  assert.equal(calls(b).length, 0); // B has not started
  assert.equal(await s.cancel(idA), true);
  await s.idle();
  assert.equal((await find(s, 'A')).lastRun.state, 'cancelled');
  assert.equal((await find(s, 'B')).lastRun.state, 'done');
  assert.equal(await s.cancel(idA), false); // nothing left to cancel
});

test('a waiting run leaves the queue when cancelled', async () => {
  const repo = repoAt('g5');
  const s = service();
  const id = await store.addBorg(settings(repo));
  await store.enqueue(id, 'staff', NOW); // waiting, as after a click while another Borg runs
  assert.equal(await s.cancel(id), true);
  assert.equal(await store.nextQueued(), null);
});

test('waiting runs survive a restart; a run that was running is shown as interrupted, and its archive is read again', async () => {
  const repo = repoAt('g5');
  seed(repo, [['oldhost-1', '2026-12-14T23:00:00']]);
  const other = repoAt('o');
  seed(other, [['o-1', '2026-12-14T23:00:00']]);
  const id = await store.addBorg(settings(repo));
  const idOther = await store.addBorg(settings(other, { name: 'O', prefix: 'o-' }));
  await store.enqueue(id, 'staff', NOW);
  const [job] = await db.pool.query('SELECT id FROM backup_borg_runs');
  await store.markRunning(job.id, NOW); // the backend died here
  await store.enqueue(idOther, 'staff', NOW);
  const s = service(); // the new backend
  await s.start();
  assert.equal((await find(s, 'Lab data')).lastRun.state, 'interrupted');
  assert.equal((await find(s, 'Lab data')).open, null);
  await s.tick();
  await s.idle();
  assert.equal((await find(s, 'O')).lastRun.state, 'done');
  assert.equal((await find(s, 'Lab data')).status.archives.count, 1);
  assert.deepEqual(names(other).length, 2);
});

test('the helper gets a fixed environment and no free options from a run', async () => {
  const repo = repoAt('g5');
  seed(repo, []);
  const s = service();
  const id = await store.addBorg(settings(repo, { excludes: ['--evil', '*/.cache/*'], prefix: 'oldhost-' }));
  await s.requestRun(id, 'staff');
  await s.idle();
  const create = calls(repo).find(c => c.argv[0] === 'create');
  assert.ok(create.argv.includes('--exclude=--evil')); // an exclusion is only ever the value of --exclude=
  assert.equal(create.env.BORG_RELOCATED_REPO_ACCESS_IS_OK, 'no');
  assert.ok(create.argv.includes(`${repo}::oldhost-{now}`));
});

async function api(t, { allowed = ['borg'], write = true } = {}) {
  const state = { allowed, write };
  const coreApi = {
    authenticateToken: (req, res, next) => { req.user = { id: 7, username: 'staff' }; next(); },
    requirePage: (key, opts) => (req, res, next) => {
      const needs = (opts && opts.level === 'write') || req.method !== 'GET';
      return state.allowed.includes(key) && (!needs || state.write) ? next() : res.status(403).json({ error: 'no' });
    },
    hasPage: async () => state.write
  };
  const s = service();
  const server = express().use(express.json()).use(buildBorgRouter(coreApi, store, s, runHelper)).listen(0);
  t.after(() => server.close());
  const call = async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
    });
    return [res.status, await res.json().catch(() => null)];
  };
  return { s, state, call };
}

test('the API: settings are checked by the helper, access is by level, and paths stay from people who may only look', async t => {
  const repo = repoAt('g5');
  seed(repo, [['oldhost-a', '2026-12-14T23:00:00']]);
  const { s, state, call } = await api(t);
  const good = settings(repo);
  const [created, body] = await call('POST', '/borg', good);
  assert.equal(created, 201);
  await s.idle();
  assert.deepEqual((await call('POST', '/borg', good))[0], 409); // the same name
  assert.equal((await call('POST', '/borg', { ...good, name: 'Other' }))[0], 409); // same archive, same prefix: they would prune each other
  assert.equal((await call('POST', '/borg', { ...good, name: 'Other', prefix: 'oldhost-x-' }))[0], 409);
  assert.equal((await call('POST', '/borg', { ...good, name: 'Other', prefix: 'other-' }))[0], 201);
  await s.idle();

  const wrong = [
    [{ repo: '/etc' }, 400, 'repo_not_allowed'], [{ repo: path.join(dir, 'x') }, 400, 'repo_not_allowed'],
    [{ sources: ['/etc'] }, 400, 'source_not_allowed'], [{ sources: [`${src}/../..`] }, 400, 'source_not_allowed'],
    [{ compression: 'lz4; rm -rf /' }, 400, 'bad_compression'], [{ prefix: '-x' }, 400, 'bad_prefix'], [{ prefix: 'a b' }, 400, 'bad_prefix'],
    [{ keepDaily: 0, keepWeekly: 0, keepMonthly: 0 }, 400], [{ keepDaily: -1 }, 400], [{ keepDaily: '7' }, 400],
    [{ name: '' }, 400], [{ sources: [] }, 400], [{ mode: 'x' }, 400]
  ];
  for (const [change, status, code] of wrong) {
    const [got, answer] = await call('PUT', `/borg/${body.id}`, { ...good, ...change });
    assert.equal(got, status, JSON.stringify(change));
    if (code) assert.equal(answer.code, code, JSON.stringify(change));
  }
  assert.equal((await call('PUT', `/borg/${body.id}`, { ...good, keepDaily: 3 }))[0], 200);
  assert.equal((await call('PUT', '/borg/999', good))[0], 404);
  assert.equal((await store.getBorg(body.id)).keepDaily, 3);

  const [, allowed] = await call('GET', '/borg/allowed');
  assert.deepEqual(allowed, { sourceRoots: [src], repoRoots: [arch] });

  const [, page] = await call('GET', '/borg');
  assert.ok(JSON.stringify(page).includes(repo));
  assert.equal((await call('POST', '/borg/run', { id: body.id }))[0], 202);
  assert.equal((await call('POST', '/borg/run', { id: body.id }))[0], 409);
  assert.equal((await call('POST', '/borg/run', {}))[0], 400);
  assert.equal((await call('POST', '/borg/cancel', { id: 999 }))[0], 404);
  await s.idle();

  state.write = false; // may look, not change
  const [status, looked] = await call('GET', '/borg');
  assert.equal(status, 200);
  // The folders, the left-out patterns and the archive location are shown to readers; the log is not.
  assert.equal('log' in (looked.borgs[0].lastRun || {}), false);
  assert.deepEqual(looked.borgs[0].sources, [src]);
  assert.equal(looked.borgs[0].repoPath, repo);
  assert.equal(looked.borgs[0].state !== undefined, true);
  for (const [method, url] of [['POST', '/borg'], ['PUT', `/borg/${body.id}`], ['POST', '/borg/run'], ['POST', '/borg/cancel'], ['GET', '/borg/allowed']]) {
    assert.equal((await call(method, url, method === 'GET' ? undefined : good))[0], 403, url);
  }
  state.allowed = [];
  assert.equal((await call('GET', '/borg'))[0], 403);
});

test('the API: without the helper, settings cannot be saved and the reason is plain', async t => {
  const repo = repoAt('g5');
  const { call } = await api(t);
  helperBroken = true;
  const [status, answer] = await call('POST', '/borg', settings(repo));
  assert.equal(status, 503);
  assert.equal(answer.code, 'helper');
  assert.equal((await call('GET', '/borg/allowed'))[0], 503);
  assert.deepEqual(await store.listBorgs(), []);
});

// ---- the presets file ----
function presetFile(list, mode = 0o644) {
  const file = path.join(dir, 'presets.json');
  fs.writeFileSync(file, JSON.stringify(list), { mode });
  fs.chmodSync(file, mode);
  return file;
}
const loader = (file, options = {}) => createPresetLoader({
  store, runHelper, file, ownerUid: process.getuid(), clock: () => now, log: { error: () => {} }, ...options
});
const preset = (repo, extra = {}) => ({ ...settings(repo), ...extra });

test('presets: the Borgs in the file are added once, checked by the helper, and read at once', async () => {
  const a = repoAt('a');
  const b = repoAt('b');
  seed(a, [['oldhost-1', '2026-12-14T23:00:00']]);
  seed(b, [['retired-1', '2026-01-01T23:00:00']]);
  const file = presetFile([preset(a), preset(b, { name: 'Retired', mode: 'archive_only', prefix: 'retired-' })]);
  const s = service({ presets: loader(file) });
  await s.tick();
  const borgs = (await s.overview()).borgs;
  assert.deepEqual(borgs.map(x => [x.name, x.mode, x.state]), [['Lab data', 'active', 'ok'], ['Retired', 'archive_only', 'ok']]);
  assert.deepEqual(borgs[0].excludes, ['*/.cache/*']);
  await s.tick();
  assert.equal((await store.listBorgs()).length, 2); // not added twice
});

test('presets: a Borg that was edited or removed is not overwritten and does not come back', async () => {
  const a = repoAt('a');
  const file = presetFile([preset(a)]);
  let s = service({ presets: loader(file) });
  await s.tick();
  const [borg] = await store.listBorgs();
  await store.updateBorg(borg.id, { ...settings(a), keepDaily: 2, prefix: 'mine-' });
  presetFile([preset(a), preset(repoAt('c'), { name: 'Other', prefix: 'other-' })]); // the file changes
  s = service({ presets: loader(file) }); // a new backend
  await s.tick();
  assert.equal((await store.getBorg(borg.id)).keepDaily, 2);
  assert.equal((await store.getBorg(borg.id)).prefix, 'mine-');
  assert.deepEqual((await store.listBorgs()).map(x => x.name), ['Lab data', 'Other']);
  await db.pool.query('DELETE FROM backup_borgs WHERE id = ?', [borg.id]);
  s = service({ presets: loader(file) });
  await s.tick();
  assert.deepEqual((await store.listBorgs()).map(x => x.name), ['Other']); // removed, so it stays removed
});

test('presets: a name or an archive someone already uses is left alone', async () => {
  const a = repoAt('a');
  await store.addBorg(settings(a, { name: 'Mine' }));
  const file = presetFile([preset(a, { name: 'Preset' }), preset(repoAt('b'), { name: 'Mine', prefix: 'x-' })]);
  const s = service({ presets: loader(file) });
  await s.tick();
  assert.deepEqual((await store.listBorgs()).map(x => x.name), ['Mine']); // same prefix on the same archive; same name
});

test('presets: what the helper refuses, a file anyone can write, a wrong owner or bad text load nothing', async () => {
  const a = repoAt('a');
  const s = service();
  for (const file of [
    presetFile([preset('/etc/elsewhere')]), presetFile([preset(a, { sources: ['/etc'] })]), presetFile([preset(a, { keepDaily: 'x' })]),
    presetFile([preset(a)], 0o666), presetFile('not a list')
  ]) {
    assert.equal((await loader(file).load()).length, 0);
  }
  assert.equal((await loader(presetFile([preset(a)]), { ownerUid: process.getuid() + 1 }).load()).length, 0);
  assert.equal((await loader(path.join(dir, 'nothing.json')).load()).length, 0);
  assert.deepEqual(await store.listBorgs(), []);
  assert.ok(s);
});

test('presets: with the helper missing nothing is loaded, and it is loaded when the helper is there', async () => {
  const a = repoAt('a');
  const file = presetFile([preset(a)]);
  const l = loader(file);
  helperBroken = true;
  assert.equal((await l.load()).length, 0);
  assert.deepEqual(await store.listBorgs(), []);
  helperBroken = false;
  assert.equal((await l.load()).length, 1); // tried again, though the file did not change
  assert.equal((await l.load()).length, 0);
});
