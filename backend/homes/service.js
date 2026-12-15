// Keeps the list of home folders fresh and counts them on the schedule. Pages
// only ever read what is saved here; opening one starts nothing.
const { nextCount, isDue } = require('./schedule');
const folderReader = require('./folders');
const startHelper = require('./counter');

const TICK_MS = 60 * 1000;
const LIST_EVERY_MS = 60 * 60 * 1000;

module.exports = function createHomesService({
  store, startCounter = startHelper, listFolders = folderReader.listFolders,
  clock = () => new Date(), isShuttingDown = () => false
}) {
  let counting = null; // the running helper
  let starting = false;
  let listing = null; // the running refresh, so that a disc that hangs is asked once
  let listed = { baseFolder: null, at: 0, ok: true };
  let closedOld = false;
  let lastError = '';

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

  // Resolves when the count has ended. One at a time.
  async function count(baseFolder) {
    if (counting || starting || isShuttingDown()) return;
    starting = true;
    let id;
    try {
      id = await store.startCount(clock());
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
    if (!settings.baseFolder) return;
    const now = clock();
    if (listed.baseFolder !== settings.baseFolder || now - listed.at >= LIST_EVERY_MS) {
      await refreshFolders(settings.baseFolder);
    }
    if (counting || starting) return;
    const last = await store.lastCount();
    if (isDue(settings, now, last && last.started_at)) await count(settings.baseFolder);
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

    async overview() {
      const settings = await store.getSettings();
      const [folders, last] = await Promise.all([store.listFolders(settings.baseFolder), store.lastCount()]);
      // Saved as running, but nothing is: the backend stopped in the middle.
      if (last && last.state === 'running' && !starting) last.state = 'interrupted';
      return {
        baseFolderSet: Boolean(settings.baseFolder),
        listOk: listed.ok || listed.baseFolder !== settings.baseFolder,
        nextCount: settings.baseFolder ? nextCount(settings, clock()) : null,
        lastCount: last,
        folders: folders.map(f => ({ ...f, housekeeping: Boolean(f.housekeeping) }))
      };
    },

    async saveSettings(settings) {
      await store.saveSettings(settings, clock());
      if (settings.baseFolder) refreshFolders(settings.baseFolder);
    }
  };
};
