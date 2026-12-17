// The second storage server's table: the copy of the Linux homes, its sizes, and the syncs.
//
// Everything that touches that server goes through ONE loop (pump), so there is only
// ever one rsync, for one folder, and sizes are measured only between syncs.
// Waiting syncs are in the database, so they survive a restart of the backend.
const fs = require('fs/promises');
const path = require('path');
const { nextCount, isDue } = require('../homes/schedule');
const walker = require('./walker');
const mounts = require('./mounts');
const startHelper = require('./syncRunner');
const placeName = require('./placeName');
const { sameToShare } = require('./names');

const AREA = 'sbl01';
const TICK_MS = 60 * 1000;
const LIST_EVERY_MS = 60 * 60 * 1000;
const PAUSE_MS = 1000; // between two measured folders

const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });

// The folders in the copy. Quick, and never looks inside them. An empty copy is
// a copy that is not really there.
async function listTargetFolders(copy) {
  const entries = await fs.readdir(copy, { withFileTypes: true });
  const names = entries.filter(e => e.isDirectory()).map(e => e.name).sort();
  if (names.length === 0) throw new Error('no folder found in the copy');
  return names;
}

class Refusal extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

// What the table shows for every folder name, grouped by how the share sees it.
function buildRows({ homes, targets, runs, queue }) {
  const groups = new Map();
  const group = name => {
    const key = name.toLowerCase();
    if (!groups.has(key)) groups.set(key, { sources: [], targets: [] });
    return groups.get(key);
  };
  homes.forEach(h => group(h.folder_name).sources.push(h));
  targets.forEach(t => group(t.folder_name).targets.push(t));

  const waiting = queue.filter(q => q.state === 'queued');
  const rows = [];
  for (const { sources, targets: copies } of groups.values()) {
    const names = new Set([...sources.map(s => s.folder_name), ...copies.map(c => c.folder_name)]);
    const conflict = names.size > 1;
    const emit = (name, home, copy) => {
      const run = runs.get(name);
      const job = queue.find(q => q.folder_name === name);
      rows.push({
        folder: name,
        kind: conflict ? 'conflict' : (home ? 'home' : 'only_target'),
        conflictWith: conflict ? [...names].filter(n => n !== name) : [],
        userName: home && home.user_name ? home.user_name : null,
        humanName: home && home.user_name ? home.human_name : null,
        sourceBytes: home ? home.size_bytes : null,
        sourceMeasuredAt: home ? home.measured_at : null,
        onTarget: Boolean(copy),
        targetBytes: copy ? copy.size_bytes : null,
        targetFiles: copy ? copy.file_count : null,
        targetMeasuredAt: copy ? copy.measured_at : null,
        countProblem: copy ? copy.count_problem : null,
        lastSyncAt: run ? run.last_sync_at : null,
        run: run && run.run_state ? {
          state: run.run_state, reason: run.run_reason, at: run.run_at, notCopied: run.not_copied,
          readErrors: run.read_errors, deletesSkipped: Boolean(run.deletes_skipped)
        } : null,
        queue: job ? {
          state: job.state, position: job.state === 'queued' ? waiting.indexOf(job) + 1 : 0,
          bytes: job.progress_bytes, files: job.progress_files, percent: job.progress_percent
        } : null
      });
    };
    for (const home of sources) emit(home.folder_name, home, copies.find(c => c.folder_name === home.folder_name));
    for (const copy of copies) {
      if (!sources.some(s => s.folder_name === copy.folder_name)) emit(copy.folder_name, null, copy);
    }
  }
  return rows.sort((a, b) => (a.folder < b.folder ? -1 : 1));
}

module.exports = function createMirrorService({
  store, homesStore, startSync = startHelper, measure = walker.measure, listTarget = listTargetFolders,
  mountedType = mounts.mountedType, clock = () => new Date(), isShuttingDown = () => false,
  isFileShareCounting = () => false, pauseMs = PAUSE_MS
}) {
  let pumping = false;
  let current = null; // { id, folder, stop() } the running sync
  let measuring = null; // the running walker
  let plan = []; // folders still to measure: { name, counted }
  let planRun = null; // { id, progress } for a scheduled count
  let waitingForFileShare = false;
  let listed = { key: null, at: 0, ok: true };
  let listing = null;
  let closedOld = false;
  let stopping = false;
  let lastError = '';

  const isMounted = mount => Boolean(mount) && mountedType(mount) !== null;
  const inside = (mount, copy) => Boolean(mount) && Boolean(copy) && copy.startsWith(`${mount}/`);

  async function settings() {
    const [shares, homes] = await Promise.all([store.getSettings(), homesStore.getSettings()]);
    return {
      ...shares, homesBase: homes.baseFolder,
      configured: Boolean(homes.baseFolder && shares.mirrorMount && inside(shares.mirrorMount, shares.mirrorCopy))
    };
  }

  function refreshTarget(s) {
    if (!listing) {
      listing = (async () => {
        try {
          if (!isMounted(s.mirrorMount)) throw new Error('the second storage server is not mounted');
          await store.saveTargetFolders(await listTarget(s.mirrorCopy));
          listed = { key: s.mirrorCopy, at: clock().getTime(), ok: true };
        } catch (err) {
          console.error('[backup] Could not read the copy on the second storage server:', err.message);
          listed = { key: s.mirrorCopy, at: clock().getTime(), ok: false };
        }
        return listed.ok;
      })().finally(() => { listing = null; });
    }
    return listing;
  }

  // ---- syncing ----
  function judge(result) {
    if (result.outcome === 'refused') return { state: 'failed', reason: result.reason, complete: false };
    if (result.outcome === 'failed') return { state: 'failed', reason: result.reason, complete: false };
    if (result.outcome === 'cancelled') return { state: 'cancelled', complete: false };
    if (result.outcome === 'interrupted') return { state: 'interrupted', complete: false };
    const { code, cancelled, notCopied, readErrors, deletesSkipped } = result;
    const counts = { notCopied, readErrors, deletesSkipped };
    if (cancelled) return { state: 'cancelled', ...counts, complete: false };
    if (deletesSkipped || readErrors > 0) return { state: 'read_error', ...counts, complete: false };
    if ((code === 0 || code === 24) && notCopied === 0) return { state: 'done', ...counts, complete: true };
    if ((code === 0 || code === 24 || code === 23) && notCopied > 0) return { state: 'done_notcopied', ...counts, complete: true };
    return { state: 'failed', reason: `rsync_${code}`, ...counts, complete: false };
  }

  async function runSync(job) {
    const s = await settings();
    await store.markRunning(job.id, clock());
    const names = [];
    let progress = Promise.resolve();
    const started = startSync(job.folder_name, {
      begin: ({ source, copy }) => source === s.homesBase && copy === s.mirrorCopy,
      progress: message => {
        progress = progress.then(() => store.saveSyncProgress(job.id, {
          bytes: message.bytes, files: message.files, percent: message.percent
        })).catch(() => {});
      },
      problem: line => { names.push(line); console.error(`[backup] sync of "${job.folder_name}": ${line}`); }
    });
    current = { id: job.id, folder: job.folder_name, stop: started.stop };
    let result;
    try {
      result = await started.result;
    } finally {
      current = null;
    }
    await progress;
    const run = judge(result);
    // Stopped because the backend is stopping: not the user's cancel.
    if (stopping && run.state === 'cancelled') run.state = 'interrupted';
    try {
      if (run.notCopied) console.error(`[backup] sync of "${job.folder_name}": ${run.notCopied} file(s) could not be stored on the second storage server`);
      await store.saveRun(job.folder_name, run, clock());
    } finally {
      await store.leaveQueue(job.id);
    }
    // Its size on the second server is measured when nothing is waiting.
    if (!stopping && ['done', 'done_notcopied', 'read_error', 'cancelled', 'interrupted'].includes(run.state)) {
      plan = [{ name: job.folder_name, counted: false }, ...plan.filter(p => p.name !== job.folder_name)];
    }
  }

  // ---- measuring ----
  async function measureNext() {
    const s = await settings();
    const { name, counted } = plan.shift();
    if (!s.configured || !isMounted(s.mirrorMount)) {
      plan = plan.filter(p => !p.counted);
      if (planRun) await endPlan({ state: 'failed', reason: 'not_mounted' });
      return;
    }
    measuring = measure(path.join(s.mirrorCopy, name));
    const found = await measuring.result;
    measuring = null;
    if (found.reason === 'stopped') return;
    // An unmounted share looks empty: never save what it says.
    if (!isMounted(s.mirrorMount)) {
      plan = [];
      if (planRun) await endPlan({ state: 'failed', reason: 'not_mounted' });
      return;
    }
    if (found.ok) await store.saveMirrorFigures(name, found, clock());
    else await store.saveMirrorProblem(name, found.reason);
    if (counted && planRun) {
      planRun.progress[found.ok ? 'done' : 'failed'] += 1;
      await store.saveCountProgress(planRun.id, planRun.progress);
      if (!plan.some(p => p.counted)) await endPlan({ state: 'done' });
    }
    if (pauseMs && plan.length) await sleep(pauseMs);
  }

  async function endPlan(result) {
    const run = planRun;
    planRun = null;
    await store.finishCount(run.id, result, clock());
  }

  async function startPlan(s) {
    if (planRun) return;
    const id = await store.startCount(AREA, clock());
    planRun = { id, progress: { total: null, done: 0, failed: 0 } };
    if (!isMounted(s.mirrorMount)) return endPlan({ state: 'failed', reason: 'not_mounted' });
    if (!await refreshTarget(s)) return endPlan({ state: 'failed', reason: 'list_failed' });
    const names = (await store.listMirror()).filter(f => f.on_target).map(f => f.folder_name);
    const counted = names.map(name => ({ name, counted: true }));
    plan = [...plan.filter(p => !p.counted), ...counted];
    planRun.progress.total = names.length;
    await store.saveCountProgress(id, planRun.progress);
    if (names.length === 0) await endPlan({ state: 'done' });
    return undefined;
  }

  async function pump() {
    if (pumping || isShuttingDown()) return;
    pumping = true;
    try {
      for (;;) {
        if (isShuttingDown()) break;
        const job = await store.nextQueued();
        if (job) await runSync(job);
        else if (plan.length) await measureNext();
        else break;
      }
    } catch (err) {
      console.error('[backup] second storage server:', err);
    } finally {
      pumping = false;
    }
    // Something may have been added while the loop was ending.
    if (!isShuttingDown() && (plan.length || await store.nextQueued().catch(() => null))) setImmediate(pump);
  }

  async function startUp() {
    if (closedOld) return;
    for (const job of await store.takeInterruptedSyncs()) {
      await store.saveRun(job.folder_name, { state: 'interrupted', complete: false }, clock());
    }
    await store.closeInterruptedCounts();
    closedOld = true;
  }

  async function tick() {
    if (isShuttingDown()) return;
    await startUp();
    const s = await settings();
    if (s.configured) {
      if (!pumping && (listed.key !== s.mirrorCopy || clock().getTime() - listed.at >= LIST_EVERY_MS)) await refreshTarget(s);
      const last = await store.lastCount(AREA);
      if (!planRun && isDue(s, clock(), last && last.started_at)) {
        if (isFileShareCounting()) waitingForFileShare = true; // one share at a time
        else await startPlan(s);
      }
    }
    pump();
  }

  function safeTick() {
    return tick().then(() => { lastError = ''; }, err => {
      if (err.message !== lastError) console.error('[backup] second storage server:', err);
      lastError = err.message;
    });
  }

  return {
    tick,

    start() {
      setTimeout(safeTick, 9000).unref();
      setInterval(safeTick, TICK_MS).unref();
    },

    // Called when a count of the file share has ended.
    async fileShareCountEnded() {
      if (!waitingForFileShare) return;
      waitingForFileShare = false;
      const s = await settings();
      if (s.configured) await startPlan(s);
      pump();
    },

    // Resolves when nothing is running, waiting or left to measure.
    async idle() {
      for (;;) {
        if (!pumping && plan.length === 0 && !(await store.nextQueued())) return;
        await sleep(20);
      }
    },

    async stop() {
      stopping = true;
      plan = [];
      if (current) current.stop();
      if (measuring) measuring.stop();
    },

    // Puts one folder in the queue. Throws Refusal: code and HTTP status.
    async requestSync(folder, user) {
      const s = await settings();
      if (!s.configured) throw new Refusal('not_set', 409);
      if (typeof folder !== 'string' || !folder || folder.length > 255) throw new Refusal('unknown_folder', 400);
      if (folder.includes('\\')) throw new Refusal('name_not_storable', 400);
      const [homes, targets] = await Promise.all([homesStore.listFolders(s.homesBase), store.listMirror()]);
      if (!homes.some(h => h.folder_name === folder)) throw new Refusal('unknown_folder', 404);
      const same = [...homes.map(h => h.folder_name), ...targets.filter(t => t.on_target).map(t => t.folder_name)]
        .filter(n => n !== folder && sameToShare(n, folder));
      if (same.length) throw new Refusal('case_conflict', 409);
      if (!isMounted(s.mirrorMount)) throw new Refusal('not_mounted', 409);
      if (!await store.enqueue(folder, user, clock())) throw new Refusal('already_waiting', 409);
      pump();
    },

    // A waiting sync is taken out; the running one is told to stop (the helper
    // stops rsync). false: that folder is neither waiting nor running.
    async cancel(folder) {
      if (await store.cancelWaiting(folder)) return true;
      if (current && current.folder === folder) {
        current.stop();
        return true;
      }
      return false;
    },

    async overview() {
      const s = await settings();
      const [homes, targets, queue, last] = await Promise.all([
        s.homesBase ? homesStore.listFolders(s.homesBase) : [], store.listMirror(), store.listQueue(), store.lastCount(AREA)
      ]);
      if (last && last.state === 'running' && !planRun) last.state = 'interrupted';
      const runs = new Map(targets.map(t => [t.folder_name, t]));
      return {
        configured: s.configured,
        name: placeName(s.mirrorMount),
        mounted: s.configured && isMounted(s.mirrorMount),
        listOk: listed.ok || listed.key !== s.mirrorCopy,
        nextCount: s.configured ? nextCount(s, clock()) : null,
        lastCount: last,
        queued: queue.filter(q => q.state === 'queued').length,
        rows: buildRows({ homes, targets: targets.filter(t => t.on_target), runs, queue })
      };
    }
  };
};

module.exports.Refusal = Refusal;
module.exports.buildRows = buildRows;
