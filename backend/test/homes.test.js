// The Home folders tab from the database to the API, on made-up folders.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const startDatabase = require('./throwawayDatabase');
const createStore = require('../homes/store');
const createHomesService = require('../homes/service');
const startCounter = require('../homes/counter');
const { listFolders, parsePasswd } = require('../homes/folders');
const buildRouter = require('../routes/homesRoutes');

const HELPER = path.join(__dirname, '../../helper/mff-home-usage');
const NIGHT = new Date(2026, 11, 14, 2, 0); // a Monday
const MINE = process.getuid();

let db;
let dir;
let base;
let store;
let now;
test.before(async () => { db = await startDatabase(); });
test.after(async () => { if (db) await db.stop(); });

test.beforeEach(async t => {
  if (!db) return t.skip('MariaDB is not installed here');
  for (const table of ['settings', 'home_folders', 'home_counts']) await db.pool.query(`TRUNCATE backup_${table}`);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-backup-'));
  base = path.join(dir, 'homes');
  for (const name of ['anna', 'tools']) {
    fs.mkdirSync(path.join(base, name), { recursive: true });
    fs.writeFileSync(path.join(base, name, 'f'), 'x'.repeat(5000));
  }
  store = createStore(db.pool);
  now = NIGHT;
  await store.saveSettings({ baseFolder: base, days: [1], time: '02:00' }, new Date(2026, 11, 1));
});
test.afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

// The real helper, with its settings file and lock in the test folder.
function realHelper() {
  const conf = path.join(dir, 'conf');
  fs.writeFileSync(conf, `${base}\n`, { mode: 0o644 });
  const code = `
import importlib.util, sys
from importlib.machinery import SourceFileLoader
sys.dont_write_bytecode = True
l = SourceFileLoader('h', ${JSON.stringify(HELPER)})
m = importlib.util.module_from_spec(importlib.util.spec_from_loader('h', l)); l.exec_module(m)
sys.exit(m.run(${JSON.stringify(conf)}, ${JSON.stringify(path.join(dir, 'lock'))}, ${MINE}, 0))`;
  return ['python3', '-c', code];
}

// A helper that prints these messages, then ends with `code` or waits to be stopped.
function fakeHelper(messages, { code = 0, wait = false } = {}) {
  const text = messages.map(m => `${JSON.stringify(m)}\n`).join('');
  return [process.execPath, '-e', `process.stdout.write(${JSON.stringify(text)});
    ${wait ? "process.stdin.resume().on('end', () => process.exit(1))" : `process.exitCode = ${code}`}`];
}

const accounts = async uids => new Map(uids.map(uid => [uid, { userName: 'anna1', humanName: 'Anna Example' }]));

function serviceWith(command, options = {}) {
  return createHomesService({
    store,
    clock: () => now,
    listFolders: folder => listFolders(folder, accounts),
    startCounter: (folder, handlers) => startCounter(folder, handlers, command),
    ...options
  });
}

const byName = async service => Object.fromEntries((await service.overview()).folders.map(f => [f.folder_name, f]));
const begin = folders => ({ type: 'begin', base, folders });

test('a scheduled count with the real helper', async () => {
  const service = serviceWith(realHelper());
  await service.tick();
  const { lastCount, folders, nextCount } = await service.overview();
  assert.equal(lastCount.state, 'done');
  assert.equal(lastCount.folders_done, 2);
  assert.deepEqual(nextCount, new Date(2026, 11, 21, 2, 0));
  assert.deepEqual(folders.map(f => [f.folder_name, f.file_count, f.human_name, f.owner_uid]),
    [['anna', 1, 'Anna Example', MINE], ['tools', 1, 'Anna Example', MINE]]);
  const block = fs.statSync(path.join(base, 'anna/f')).blocks + fs.statSync(path.join(base, 'anna')).blocks;
  assert.equal(folders[0].size_bytes, block * 512);
  assert.deepEqual(folders[0].measured_at, NIGHT);

  // Not twice for the same moment, and never from reading the page.
  now = new Date(2026, 11, 14, 2, 10);
  await service.tick();
  assert.deepEqual((await service.overview()).lastCount.started_at, NIGHT);
});

test('an unfinished or failed count leaves good figures alone', async () => {
  const good = { bytes: 1000, files: 10 };
  const service = serviceWith(fakeHelper([begin(2),
    { type: 'folder', name: 'anna', ...good }, { type: 'folder', name: 'tools', ...good }, { type: 'end' }]));
  await service.tick();

  const bad = serviceWith(fakeHelper([begin(2), { type: 'failed', name: 'anna', reason: 'unreadable' }], { code: 1 }));
  now = new Date(2026, 11, 21, 2, 0);
  await bad.tick();
  assert.equal((await bad.overview()).lastCount.state, 'interrupted');
  const { anna, tools } = await byName(bad);
  assert.deepEqual([anna.size_bytes, anna.file_count, anna.measured_at, anna.count_problem], [1000, 10, NIGHT, 'unreadable']);
  assert.deepEqual([tools.size_bytes, tools.measured_at, tools.count_problem], [1000, NIGHT, null]);
});

test('why a count could not run', async () => {
  const cases = [
    [fakeHelper([], { code: 75 }), 'busy'],
    [fakeHelper([], { code: 78 }), 'helper_setup'],
    [fakeHelper([], { code: 1 }), 'helper_missing'],
    [['/no/such/program'], 'helper_missing'],
    [fakeHelper([{ type: 'begin', base: '/elsewhere', folders: 1 }, { type: 'folder', name: 'anna', bytes: 1, files: 1 }, { type: 'end' }]), 'other_base']
  ];
  for (const [command, reason] of cases) {
    await db.pool.query('TRUNCATE backup_home_counts');
    const service = serviceWith(command);
    await service.tick();
    const { lastCount, folders } = await service.overview();
    assert.deepEqual([lastCount.state, lastCount.reason], ['failed', reason]);
    assert.equal(folders[0].size_bytes, null);
  }
});

test('the backend stops during a count', async () => {
  const service = serviceWith(fakeHelper([begin(2), { type: 'folder', name: 'anna', bytes: 7, files: 1 }], { wait: true }));
  const running = service.tick();
  while ((await store.lastCount())?.folders_done !== 1) await new Promise(resolve => { setTimeout(resolve, 20); });
  assert.equal((await service.overview()).lastCount.state, 'running');
  await service.tick(); // a second one does not start
  assert.equal((await db.pool.query('SELECT COUNT(*) n FROM backup_home_counts'))[0].n, 1);
  await service.stop();
  await running;
  assert.equal((await service.overview()).lastCount.state, 'interrupted');
});

test('a count cut off with the backend is not shown as running', async () => {
  await store.startCount(NIGHT);
  now = new Date(2026, 11, 14, 12, 0);
  const service = serviceWith(fakeHelper([]));
  assert.equal((await service.overview()).lastCount.state, 'interrupted');
  await service.tick();
  assert.equal((await store.lastCount()).state, 'interrupted');
});

test('folders come and go, and the house-keeping mark stays', async () => {
  now = new Date(2026, 11, 14, 12, 0); // not a time to count
  const service = serviceWith(fakeHelper([]));
  await service.tick();
  const { tools } = await byName(service);
  assert.equal(tools.housekeeping, false);
  await store.setHousekeeping(tools.id, true);
  await store.saveFigures(base, 'tools', { bytes: 5, files: 1 }, now);

  fs.renameSync(path.join(base, 'tools'), path.join(dir, 'away'));
  now = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  await service.tick();
  assert.deepEqual(Object.keys(await byName(service)), ['anna']);
  assert.equal(await store.setHousekeeping(tools.id, true), false);

  fs.renameSync(path.join(dir, 'away'), path.join(base, 'tools'));
  now = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  await service.tick();
  const back = (await byName(service)).tools;
  assert.deepEqual([back.housekeeping, back.size_bytes], [true, null]);
});

test('an empty or missing base folder does not empty the list', async () => {
  now = new Date(2026, 11, 14, 12, 0);
  const service = serviceWith(fakeHelper([]));
  await service.tick();
  fs.renameSync(base, `${base}-gone`);
  for (const make of [() => {}, () => fs.mkdirSync(base)]) {
    make();
    now = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    await service.tick();
    const { folders, listOk } = await service.overview();
    assert.equal(folders.length, 2);
    assert.equal(listOk, false);
  }
});

test('accounts: names before the comma, and owners without an account', async () => {
  const found = parsePasswd('anna1:*:501:500:Anna Example,Room 2,,:/h/anna:/bin/bash\nbo:*:502:500::/h/bo:/bin/sh\n');
  assert.deepEqual([...found], [[501, { userName: 'anna1', humanName: 'Anna Example' }], [502, { userName: 'bo', humanName: null }]]);
  const folders = await listFolders(base, async () => new Map());
  assert.deepEqual(folders[0], { name: 'anna', ownerUid: MINE, userName: null, humanName: null });
  fs.symlinkSync('anna', path.join(base, 'link'));
  fs.writeFileSync(path.join(base, 'file'), '');
  const [real] = await listFolders(base); // the server's own accounts
  assert.equal(real.userName, os.userInfo().username);
  assert.equal((await listFolders(base)).length, 2);
});

test('the API', async t => {
  let allowed = ['homes', 'setup'];
  let checkedPath;
  const coreApi = {
    authenticateToken: (req, res, next) => next(),
    requirePage: key => (req, res, next) => (allowed.includes(key) ? next() : res.status(403).json({ error: 'no' })),
    serverFolders: {
      route: key => coreApi.requirePage(key),
      check: async folder => { checkedPath = folder; return folder === base ? { ok: true, path: base } : { ok: false, error: 'This folder is not there' }; }
    }
  };
  now = new Date(2026, 11, 14, 12, 0);
  const service = serviceWith(fakeHelper([]));
  await service.tick();
  const server = express().use(express.json()).use(buildRouter(coreApi, store, service)).listen(0);
  t.after(() => server.close());
  const call = async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
    });
    return [res.status, await res.json().catch(() => null)];
  };

  const [status, page] = await call('GET', '/homes');
  assert.equal(status, 200);
  assert.equal(JSON.stringify(page).includes(base), false); // no server path for people who may only look
  const { id } = page.folders[1];
  assert.deepEqual(await call('PUT', `/homes/${id}/housekeeping`, { housekeeping: true }), [200, { housekeeping: true }]);
  assert.equal((await byName(service)).tools.housekeeping, true);
  assert.equal((await call('PUT', `/homes/${id}/housekeeping`, {}))[0], 400);
  assert.equal((await call('PUT', '/homes/999/housekeeping', { housekeeping: true }))[0], 404);

  assert.deepEqual(await call('PUT', '/setup', { baseFolder: base, days: [7, 1, 7], time: '23:30' }), [200, { baseFolder: base, days: [1, 7], time: '23:30' }]);
  assert.equal(checkedPath, base);
  assert.deepEqual((await call('GET', '/setup'))[1], { baseFolder: base, days: [1, 7], time: '23:30' });
  for (const wrong of [{ days: [8] }, { days: 'x' }, { time: '24:00' }, { time: 5 }, { baseFolder: '/etc' }]) {
    assert.equal((await call('PUT', '/setup', { baseFolder: base, days: [1], time: '02:00', ...wrong }))[0], 400);
  }

  allowed = ['homes'];
  assert.equal((await call('GET', '/homes'))[0], 200);
  assert.equal((await call('PUT', `/homes/${id}/housekeeping`, { housekeeping: false }))[0], 403);
  assert.equal((await call('GET', '/setup'))[0], 403);
  assert.equal((await call('PUT', '/setup', { baseFolder: base, days: [1], time: '02:00' }))[0], 403);
  allowed = [];
  assert.equal((await call('GET', '/homes'))[0], 403);
});
