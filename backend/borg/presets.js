// Loads the Borgs named in an optional presets file, so that nobody has to type
// them in and no site path is in the repo. The file is written by root only
// (/etc/mff-borg-presets.json): a JSON list of Borgs, each with the same fields
// as the Setup window:
//   { "name", "mode", "sources": [], "excludes": [], "repo", "compression",
//     "prefix", "keepDaily", "keepWeekly", "keepMonthly" }
// Every Borg in it is checked by the helper like a Setup save. A name is loaded
// ONCE: a Borg that was changed or removed afterwards is not overwritten and does
// not come back, and a name that is already taken is left alone.
const fs = require('fs/promises');
const { readSettings, validateSettings, clash } = require('./settings');

const FILE = '/etc/mff-borg-presets.json';
const MAX_BYTES = 256 * 1024;
const MAX_PRESETS = 20;

module.exports = function createPresetLoader({ store, runHelper, file = FILE, ownerUid = 0, clock = () => new Date(), log = console }) {
  const loaded = []; // ids added, handed out by load()
  let seen = null; // the file's mtime and size when it was last handled
  let loading = null;

  async function readFile() {
    let st;
    try {
      st = await fs.lstat(file);
    } catch (err) {
      return null; // no file: nothing to load
    }
    if (!st.isFile() || st.uid !== ownerUid || (st.mode & 0o022) !== 0 || st.size > MAX_BYTES) {
      const key = `bad:${st.mtimeMs}`;
      if (seen !== key) log.error('[backup] The Borg presets file is ignored: it must be a plain file written only by root.');
      seen = key;
      return null;
    }
    return { st, text: await fs.readFile(file, 'utf8') };
  }

  async function loadOnce() {
    const found = await readFile();
    if (!found) return 0;
    const key = `${found.st.mtimeMs}:${found.st.size}`;
    if (seen === key) return 0; // handled; the helper being missing is retried by reset()
    let list;
    try {
      list = JSON.parse(found.text);
    } catch (err) {
      list = null;
    }
    if (!Array.isArray(list) || list.length > MAX_PRESETS) {
      log.error('[backup] The Borg presets file is not a list of Borgs.');
      seen = key;
      return 0;
    }
    let added = 0;
    let retry = false;
    for (const item of list) {
      const read = readSettings(item);
      if (read.error) { log.error(`[backup] A Borg in the presets file is not valid: ${read.error}`); continue; }
      const settings = read.value;
      if (await store.presetWasLoaded(settings.name)) continue;
      const all = await store.listBorgs();
      if (all.some(b => b.name === settings.name) || all.some(b => clash(b, settings))) {
        await store.claimPreset(settings.name, clock()); // someone made it first: it is theirs
        continue;
      }
      const refused = await validateSettings(runHelper, settings);
      if (refused) {
        if (refused.code === 'helper') retry = true; // the helper is not there yet: try again later
        else log.error(`[backup] The Borg "${settings.name}" in the presets file is refused by the server: ${refused.error}`);
        continue;
      }
      if (!await store.claimPreset(settings.name, clock())) continue;
      const id = await store.addBorg(settings);
      if (id !== false) { added += 1; loaded.push(id); }
    }
    if (!retry) seen = key;
    return added;
  }

  return {
    // Ids of the Borgs added since the last call.
    async load() {
      if (!loading) loading = loadOnce().finally(() => { loading = null; });
      await loading;
      return loaded.splice(0);
    },
    retry() { seen = null; }
  };
};
