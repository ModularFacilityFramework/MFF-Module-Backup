// Keeps the list of home folders fresh and counts them: on the schedule, if one
// is set, and whenever someone asks (requestCount). Pages only ever read what is
// saved here; opening one starts nothing.
//
// The base folder is the one the counting helper is set to (its own file, read
// by configuredBase). The folder saved in Setup is only used when that file
// cannot be read.
const { nextCount, isDue } = require('./schedule');
const folderReader = require('./folders');
const startHelper = require('./counter');
const { readConfiguredBase } = require('./configuredBase');

const TICK_MS = 60 * 1000;
const LIST_EVERY_MS = 60 * 60 * 1000;

module.exports = function createHomesService({
  store, startCounter = startHelper, listFolders = folderReader.listFolders,
  clock = () => new Date(), isShuttingDown = () => false, configuredBase = readConfiguredBase
}) {
  let counting = null; // the running helper
  let starting = false;
  let listing = null; // the running refresh, so that a disc that hangs is asked once
  let listed = { baseFolder: null, at: 0, ok: true };
  let closedOld = false;
  let lastError = '';

  const baseOf = settings => configuredBase() || settings.baseFolder;

  function refreshFolders(baseFolder) {
    if (!listing) {
      listing = (async () => {
        try {
          await store.saveFolders(baseFolder, await listFolders(baseFolder));
          listed = { baseFolder, at: clock().getTime(), ok: true };
        } catch (err) {
          console.error('[backup] Could not read the home folders:', err);
          listed = { baseFolder, at: clock().getTime(), ok: false };
        }
        return listed.ok;
      })().finally(() => { listing = null; });
    }
    return listing;
  }

  // Resolves when the count has ended. One at a time. `started` is called once
  // the count is saved as running.
  async function count(baseFolder, started = () => {}) {
    if (counting || starting || isShuttingDown()) return;
    starting = true;
    let id;
    try {
      id = await store.startCount(clock());
      started();
      await refreshFolders(baseFolder);
      const progress = { total: null, done: 0, failed: 0 };
      counting = startCounter(baseFolder, {
        async begin({ folders }) {
          progress.total = folders;
          await store.saveProgress(id, progress);
        },
        async folder({ name, bytes, files }) {
          await store.saveFigures(baseFolder, name, { bytes, files }, clock());
          progress.done += 1;
          await store.saveProgress(id, progress);
        },
        async failed({ name, reason }) {
          await store.saveProblem(baseFolder, name, reason);
          progress.failed += 1;
          await store.saveProgress(id, progress);
        }
      });
      const result = await counting.result;
      await store.finishCount(id, result, clock());
    } finally {
      counting = null;
      starting = false;
    }
  }

  async function tick() {
    if (isShuttingDown()) return;
    if (!closedOld) {
      await store.closeInterruptedCounts();
      closedOld = true;
    }
    const settings = await store.getSettings();
    const base = baseOf(settings);
    if (!base) return;
    const now = clock();
    if (listed.baseFolder !== base || now - listed.at >= LIST_EVERY_MS) await refreshFolders(base);
    if (counting || starting) return;
    const last = await store.lastCount();
    if (isDue(settings, now, last && last.started_at)) await count(base);
  }

  // The same error every minute is logged once.
  function safeTick() {
    return tick().then(() => { lastError = ''; }, err => {
      if (err.message !== lastError) console.error('[backup] Home folders:', err);
      lastError = err.message;
    });
  }

  return {
    tick,

    start() {
      setTimeout(safeTick, 5000).unref();
      setInterval(safeTick, TICK_MS).unref();
    },

    async stop() {
      if (!counting) return;
      const { result } = counting;
      counting.stop();
      await result;
    },

    // Starts a count now, unless one is running. Resolves when it is saved as
    // running, not when it ends: a count takes hours.
    async requestCount() {
      if (counting || starting || isShuttingDown()) return { state: 'running' };
      const base = baseOf(await store.getSettings());
      if (!base) return { state: 'no_base' };
      if (counting || starting) return { state: 'running' }; // another click got there first
      let begun;
      const saved = new Promise(resolve => { begun = resolve; });
      count(base, begun)
        .catch(err => console.error('[backup] The count of the home folders failed:', err))
        .finally(begun);
      await saved;
      return { state: 'started' };
    },

    async overview() {
      const settings = await store.getSettings();
      const base = baseOf(settings);
      if (base && listed.baseFolder !== base) refreshFolders(base); // the list is there on the next look
      const [folders, last] = await Promise.all([store.listFolders(base), store.lastCount()]);
      // Saved as running, but nothing is: the backend stopped in the middle.
      if (last && last.state === 'running' && !starting) last.state = 'interrupted';
      return {
        baseFolderSet: Boolean(base),
        listOk: listed.ok || listed.baseFolder !== base,
        nextCount: base ? nextCount(settings, clock()) : null,
        lastCount: last,
        folders: folders.map(f => ({ ...f, housekeeping: Boolean(f.housekeeping) }))
      };
    },

    // The base folder the counting helper is set to, or null.
    configuredBase,

    async saveSettings(settings) {
      await store.saveSettings(settings, clock());
      if (settings.baseFolder) refreshFolders(settings.baseFolder);
    }
  };
};
