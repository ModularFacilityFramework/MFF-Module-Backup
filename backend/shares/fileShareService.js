// Keeps the list of what is on the file share fresh and measures it on the schedule,
// one folder at a time and gently. Pages only read what is saved here.
const path = require('path');
const { nextCount, isDue } = require('../homes/schedule');
const walker = require('./walker');
const mounts = require('./mounts');
const { listShare } = require('./listing');
const placeName = require('./placeName');

const AREA = 'sbldata';
const TICK_MS = 60 * 1000;
const LIST_EVERY_MS = 60 * 60 * 1000;
const PAUSE_MS = 1000; // between two folders

const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });

module.exports = function createFileShareService({
  store, measure = walker.measure, list = listShare, mountedType = mounts.mountedType,
  clock = () => new Date(), isShuttingDown = () => false, pauseMs = PAUSE_MS, afterCount = () => {}
}) {
  let running = null; // { stopped, walk }
  let starting = false;
  let listing = null;
  let listed = { base: null, at: 0, ok: true };
  let closedOld = false;
  let lastError = '';

  const isMounted = base => Boolean(base) && mountedType(base) !== null;

  function refreshList(base) {
    if (!listing) {
      listing = (async () => {
        try {
          if (!isMounted(base)) throw new Error('the share is not mounted');
          await store.saveItems(base, await list(base));
          listed = { base, at: clock().getTime(), ok: true };
        } catch (err) {
          console.error('[backup] Could not read the list of the file share:', err.message);
          listed = { base, at: clock().getTime(), ok: false };
        }
        return listed.ok;
      })().finally(() => { listing = null; });
    }
    return listing;
  }

  // Resolves when the count has ended. One at a time.
  async function count(base) {
    if (running || starting || isShuttingDown()) return;
    starting = true;
    let id;
    const run = { stopped: false, walk: null };
    try {
      id = await store.startCount(AREA, clock());
      const progress = { total: null, done: 0, failed: 0 };
      let result = { state: 'done' };
      if (!await refreshList(base)) {
        result = { state: 'failed', reason: isMounted(base) ? 'list_failed' : 'not_mounted' };
      } else {
        running = run;
        const items = await store.itemsToCount(base);
        progress.total = items.length;
        await store.saveCountProgress(id, progress);
        for (const item of items) {
          if (run.stopped || isShuttingDown()) { result = { state: 'interrupted' }; break; }
          if (!isMounted(base)) { result = { state: 'failed', reason: 'not_mounted' }; break; }
          run.walk = measure(path.join(base, item.rel_path), { flat: item.kind === 'loose' });
          const found = await run.walk.result;
          run.walk = null;
          if (run.stopped) { result = { state: 'interrupted' }; break; }
          // An unmounted share looks empty: never save what it says.
          if (!isMounted(base)) { result = { state: 'failed', reason: 'not_mounted' }; break; }
          if (found.ok) {
            await store.saveItemFigures(item.id, found, clock());
            progress.done += 1;
          } else {
            await store.saveItemProblem(item.id, found.reason);
            progress.failed += 1;
          }
          await store.saveCountProgress(id, progress);
          if (pauseMs) await sleep(pauseMs);
        }
      }
      await store.finishCount(id, result, clock());
    } finally {
      running = null;
      starting = false;
    }
    afterCount();
  }

  async function tick() {
    if (isShuttingDown()) return;
    if (!closedOld) {
      await store.closeInterruptedCounts();
      closedOld = true;
    }
    const settings = await store.getSettings();
    if (!settings.fileShareBase) return;
    const now = clock();
    if (!running && !starting && (listed.base !== settings.fileShareBase || now - listed.at >= LIST_EVERY_MS)) {
      await refreshList(settings.fileShareBase);
    }
    if (running || starting) return;
    const last = await store.lastCount(AREA);
    if (isDue(settings, now, last && last.started_at)) await count(settings.fileShareBase);
  }

  function safeTick() {
    return tick().then(() => { lastError = ''; }, err => {
      if (err.message !== lastError) console.error('[backup] file share:', err);
      lastError = err.message;
    });
  }

  return {
    tick,
    isCounting: () => Boolean(running || starting),

    start() {
      setTimeout(safeTick, 7000).unref();
      setInterval(safeTick, TICK_MS).unref();
    },

    async stop() {
      if (!running) return;
      running.stopped = true;
      if (running.walk) running.walk.stop();
    },

    async overview() {
      const settings = await store.getSettings();
      const base = settings.fileShareBase;
      const [items, last] = await Promise.all([base ? store.listItems(base) : [], store.lastCount(AREA)]);
      if (last && last.state === 'running' && !running && !starting) last.state = 'interrupted';
      return {
        baseFolderSet: Boolean(base),
        name: placeName(base),
        mounted: isMounted(base),
        listOk: listed.ok || listed.base !== base,
        nextCount: base ? nextCount(settings, clock()) : null,
        lastCount: last,
        items
      };
    },

    refreshList
  };
};
