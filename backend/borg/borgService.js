// The Borg tab: what each archive looks like, and the runs.
//
// Everything that touches Borg goes through ONE loop (pump), so there is only
// ever one helper at a time on the machine: a run, or a read of an archive.
// Runs wait in the database, so they survive a restart of the backend. What is
// shown comes from a saved read with its date; a read that could not be made
// changes nothing that was saved.
const startHelper = require('./borgRunner');

const TICK_MS = 60 * 1000;
const READ_EVERY_MS = 6 * 60 * 60 * 1000;
const STALE_MS = 48 * 60 * 60 * 1000; // the nightly job runs once a day: two days is overdue
const SAVE_EVERY_MS = 3000;
const LOG_LINES = 300;

const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });

class Refusal extends Error {
  constructor(code, status, detail) {
    super(code);
    this.code = code;
    this.status = status;
    this.detail = detail || null;
  }
}

// Borg prints local time without a zone.
const toIso = text => {
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const archiveOf = a => (a ? { name: a.name, time: toIso(a.time) } : null);

const toSpec = b => ({
  repo: b.repo, sources: b.sources, excludes: b.excludes, compression: b.compression, prefix: b.prefix,
  keep_daily: b.keepDaily, keep_weekly: b.keepWeekly, keep_monthly: b.keepMonthly
});

// The words for the state of one archive. A saved read that says it is missing,
// empty, locked or unmounted is shown as exactly that, never as healthy.
function stateOf({ borg, status, open, lastRun, now }) {
  if (open) return open.state === 'running' ? 'running' : 'waiting';
  const data = status && status.data;
  if (!data) return 'not_read';
  if (data.condition !== 'ok') return data.condition;
  const newest = data.archives && data.archives.newest ? toIso(data.archives.newest.time) : null;
  if (borg.mode === 'archive_only') return 'ok';
  if (!newest || now - new Date(newest).getTime() > STALE_MS) return 'stale';
  if (lastRun && ['failed', 'interrupted', 'refused'].includes(lastRun.state) && lastRun.finishedAt
    && new Date(lastRun.finishedAt).getTime() > new Date(newest).getTime()) return 'last_run_failed';
  return 'ok';
}

const ownerText = owner => ({ host: owner.host || null, pid: owner.pid || null, since: owner.since ? new Date(owner.since * 1000).toISOString() : null });

function describeStatus(data) {
  if (!data) return null;
  return {
    condition: data.condition,
    fstype: data.fstype || null,
    borgVersion: data.borg || null,
    archives: data.archives ? { count: data.archives.count, newest: archiveOf(data.archives.newest), oldest: archiveOf(data.archives.oldest) } : null,
    partial: Array.isArray(data.partial) ? data.partial.length : 0,
    stored: data.repo ? { bytes: data.repo.size, segments: data.repo.segments, lastWritten: data.repo.last_written ? new Date(data.repo.last_written * 1000).toISOString() : null } : null,
    free: data.free ? { free: data.free.free, total: data.free.total } : null,
    locks: data.locks ? { exclusive: data.locks.exclusive.map(ownerText), shared: data.locks.shared.map(ownerText) } : null
  };
}

module.exports = function createBorgService({
  store, runHelper = startHelper, clock = () => new Date(), isShuttingDown = () => false, pauseMs = 0, saveEveryMs = SAVE_EVERY_MS,
  timers = true, presets = null
}) {
  let pumping = false;
  let current = null; // { id, borgId, stop(), log: [], phase, files, original }
  let stopping = false;
  let lastError = '';
  const dirty = new Set(); // borgs whose archive should be read again now

  const nowMs = () => clock().getTime();

  // ---- reading an archive ----
  async function readOne(borg) {
    const answer = await runHelper({ action: 'status', repo: borg.repo, bypass_lock: borg.mode === 'archive_only' }).result;
    const status = answer.messages.find(m => m.type === 'status');
    if (status) {
      await store.saveStatus(borg.id, status, clock());
    } else {
      const refused = answer.messages.find(m => m.type === 'refused');
      await store.saveReadError(borg.id, refused ? refused.reason : (answer.reason || 'helper_missing'), clock());
    }
  }

  async function dueForReading() {
    const borgs = await store.listBorgs();
    const due = [];
    for (const b of borgs) {
      if (dirty.has(b.id)) { due.push(b); continue; }
      const st = await store.getStatus(b.id);
      const at = st && (st.readAt || st.readErrorAt);
      const last = [st && st.readAt, st && st.readErrorAt].filter(Boolean).map(d => new Date(d).getTime());
      if (!st || !at || nowMs() - Math.max(...last) > READ_EVERY_MS) due.push(b);
    }
    return due;
  }

  // ---- running ----
  async function runOne(job) {
    const borg = await store.getBorg(job.borg_id);
    if (!borg || borg.mode !== 'active') { // changed to archive only while it waited
      await store.finishRun(job.id, { state: 'refused', reason: 'archive_only' }, clock());
      return;
    }
    await store.markRunning(job.id, clock());
    const state = { id: job.id, borgId: job.borg_id, log: [], phase: 'create', files: null, original: null, stop: null };
    current = state;
    let lastSave = 0;
    let createResult = null;
    let end = null;
    let refused = null;
    const save = async (force) => {
      if (!force && Date.now() - lastSave < saveEveryMs) return;
      lastSave = Date.now();
      await store.saveProgress(job.id, { phase: state.phase, files: state.files, original: state.original, log: state.log.join('\n') });
    };
    const handle = async message => {
      if (message.type === 'phase') { state.phase = String(message.phase); await save(true); }
      else if (message.type === 'progress') {
        state.files = Number.isFinite(message.files) ? message.files : state.files;
        state.original = Number.isFinite(message.original) ? message.original : state.original;
        await save(false);
      } else if (message.type === 'log') {
        state.log.push(String(message.line).slice(0, 500));
        if (state.log.length > LOG_LINES) state.log.splice(0, state.log.length - LOG_LINES);
      } else if (message.type === 'result' && message.phase === 'create') createResult = message;
      else if (message.type === 'refused') refused = message;
      else if (message.type === 'end') end = message;
    };

    const helper = runHelper({ action: 'run', spec: toSpec(borg) }, handle);
    state.stop = helper.stop;
    if (stopping) helper.stop();
    let answer;
    try {
      answer = await helper.result;
    } finally {
      current = null;
    }

    const out = { state: 'interrupted', reason: null, log: state.log.join('\n') };
    if (end) {
      out.createRc = end.createRc;
      out.pruneRc = end.pruneRc;
      if (createResult) Object.assign(out, { files: createResult.files, original: createResult.original, compressed: createResult.compressed, dedup: createResult.dedup });
      if (end.state === 'cancelled') out.state = 'cancelled';
      else if (end.state === 'failed') { out.state = 'failed'; out.reason = end.pruneRc != null && end.pruneRc > 1 ? 'prune_failed' : 'create_failed'; }
      else out.state = end.warnings ? 'done_warnings' : 'done';
    } else if (refused) {
      out.state = 'refused';
      out.reason = refused.reason;
      out.detail = refused.detail || null;
      if (refused.detail) out.log = `${refused.reason}: ${refused.detail}`;
    } else if (!answer.started) {
      out.state = 'failed';
      out.reason = answer.reason || 'helper_missing';
    }
    await store.finishRun(job.id, out, clock());
    dirty.add(job.borg_id);
  }

  async function pump() {
    if (pumping || stopping) return;
    pumping = true;
    try {
      if (presets) (await presets.load()).forEach(id => dirty.add(id));
      for (;;) {
        if (stopping || isShuttingDown()) break;
        const job = await store.nextQueued();
        if (job) { await runOne(job); if (pauseMs) await sleep(pauseMs); continue; }
        const due = await dueForReading();
        if (!due.length) break;
        const borg = due[0];
        dirty.delete(borg.id);
        // A run asked for while this archive is read waits for the read to end.
        await readOne(borg);
      }
    } catch (err) {
      lastError = String(err && err.message);
      console.error('[backup] The Borg loop stopped:', err);
    } finally {
      pumping = false;
    }
  }

  const safeTick = () => pump().catch(err => console.error('[backup] The Borg loop failed:', err));

  async function overview() {
    const [borgs, runs] = await Promise.all([store.listBorgs(), store.runsOverview()]);
    const waiting = runs.open.filter(r => r.state === 'queued');
    const now = nowMs();
    const items = [];
    for (const b of borgs) {
      const status = await store.getStatus(b.id);
      const o = runs.open.find(r => r.borg_id === b.id);
      const l = runs.last.find(r => r.borg_id === b.id);
      const live = current && current.borgId === b.id ? current : null;
      const open = o ? {
        state: o.state, position: o.state === 'queued' ? waiting.indexOf(o) + 1 : 0, requestedAt: o.requested_at, startedAt: o.started_at,
        phase: live ? live.phase : o.phase, files: live && live.files != null ? live.files : o.progress_files,
        original: live && live.original != null ? live.original : o.progress_original,
        log: live ? live.log.join('\n') : (o.log_tail || '')
      } : null;
      const lastRun = l ? {
        state: l.state, reason: l.reason, startedAt: l.started_at, finishedAt: l.finished_at, createRc: l.create_rc, pruneRc: l.prune_rc,
        files: l.files, original: l.original_bytes, compressed: l.compressed_bytes, dedup: l.dedup_bytes, log: l.log_tail || ''
      } : null;
      const data = status && status.data;
      const good = status && status.good;
      items.push({
        id: b.id, name: b.name, mode: b.mode, sources: b.sources, excludes: b.excludes, repoPath: b.repo, compression: b.compression,
        prefix: b.prefix, keepDaily: b.keepDaily, keepWeekly: b.keepWeekly, keepMonthly: b.keepMonthly,
        state: stateOf({ borg: b, status, open: o, lastRun, now }),
        readAt: status ? status.readAt : null, readError: status ? status.readError : null, readErrorAt: status ? status.readErrorAt : null,
        status: describeStatus(data),
        // The last read that could list the archives, shown beside a read that could not.
        lastGood: good && data && data.condition !== 'ok' ? { at: status.goodAt, ...describeStatus(good) } : null,
        open, lastRun,
        lastCheck: null
      });
    }
    return { borgs: items, lastError };
  }

  return {
    tick: pump,

    async start() {
      const interrupted = await store.interruptRunning(clock());
      interrupted.forEach(r => dirty.add(r.borg_id));
      if (presets) presets.retry();
      if (!timers) return;
      setTimeout(safeTick, 5000).unref();
      setInterval(safeTick, TICK_MS).unref();
    },

    // Resolves when nothing is running, waiting or due for reading.
    async idle() {
      for (;;) {
        if (!pumping && !(await store.nextQueued())) return;
        await sleep(20);
      }
    },

    async stop() {
      stopping = true;
      if (current) current.stop();
    },

    // The archive is read again soon (after a change of its settings).
    reread(borgId) {
      dirty.add(borgId);
      safeTick();
    },

    overview,

    // Puts one run in the queue. Throws Refusal.
    async requestRun(borgId, user) {
      const borg = await store.getBorg(borgId);
      if (!borg) throw new Refusal('unknown', 404);
      if (borg.mode !== 'active') throw new Refusal('archive_only', 409);
      if (!await store.enqueue(borgId, user, clock())) throw new Refusal('already_waiting', 409);
      safeTick();
    },

    // A waiting run leaves the queue; the running one is told to stop.
    async cancel(borgId) {
      if (await store.cancelWaiting(borgId)) return true;
      if (current && current.borgId === borgId && current.stop) { current.stop(); return true; }
      return false;
    },

    isBusyWith(borgId) {
      return Boolean(current && current.borgId === borgId);
    }
  };
};
module.exports.Refusal = Refusal;
module.exports.stateOf = stateOf;
