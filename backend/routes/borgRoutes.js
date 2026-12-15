// The Borg tab. One page of core's Access page, "borg": reading the cards needs
// read access, Run, Cancel and the settings need write access (administrators
// and developers, unless granted to others). Paths and log lines are only sent
// to people who may change the settings.
const express = require('express');
const fail = require('../utils/fail');
const startHelper = require('../borg/borgRunner');
const { Refusal } = require('../borg/borgService');

const REFUSALS = {
  unknown: 'This Borg does not exist.',
  archive_only: 'This archive is kept, not backed up any more: it is never run.',
  already_waiting: 'This Borg is already waiting or running.'
};

// What the helper says about a setting it will not accept.
const HELPER_WORDS = {
  repo_not_allowed: 'The archive location is not in the list the server allows.',
  source_not_allowed: 'A source folder is not in the list the server allows.',
  bad_exclude: 'An exclusion is empty, too long, or there are too many.',
  bad_compression: 'This compression is not one the server allows.',
  bad_prefix: 'The archive name prefix may only have letters, digits, dot, dash and underscore, and must start with a letter or digit.',
  bad_keep: 'How many to keep must be whole numbers, and not all zero.',
  bad_request: 'The settings are not complete.'
};

const MODES = ['active', 'archive_only'];
const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

// Cleans the body of a Borg's settings. Returns { value } or { error }.
function readSettings(body) {
  const b = body || {};
  if (!isText(b.name, 100)) return { error: 'The name is missing or too long.' };
  if (!MODES.includes(b.mode)) return { error: 'The mode must be active or archive only.' };
  if (!isText(b.repo, 500)) return { error: 'The archive location is missing.' };
  if (!Array.isArray(b.sources) || b.sources.length === 0 || !b.sources.every(s => isText(s, 500))) return { error: 'Give at least one source folder.' };
  if (!Array.isArray(b.excludes) || !b.excludes.every(s => isText(s, 300))) return { error: 'The exclusions must be a list of patterns.' };
  if (!isText(b.compression, 20)) return { error: 'The compression is missing.' };
  if (!isText(b.prefix, 64)) return { error: 'The archive name prefix is missing.' };
  const keeps = [b.keepDaily, b.keepWeekly, b.keepMonthly];
  if (!keeps.every(k => Number.isInteger(k) && k >= 0 && k <= 3650)) return { error: 'How many to keep must be whole numbers from 0 to 3650.' };
  if (b.mode === 'active' && keeps.every(k => k === 0)) return { error: 'Keep at least one archive, or the prune would remove them all.' };
  return {
    value: {
      name: b.name.trim(), mode: b.mode, repo: b.repo.trim(), sources: b.sources.map(s => s.trim()), excludes: b.excludes.map(s => s.trim()),
      compression: b.compression.trim(), prefix: b.prefix.trim(), keepDaily: b.keepDaily, keepWeekly: b.keepWeekly, keepMonthly: b.keepMonthly
    }
  };
}

const sameRepo = (a, b) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
// Two Borgs in one archive must never prune each other's archives: no name prefix may start with another.
const clash = (a, b) => sameRepo(a.repo, b.repo) && (a.prefix.startsWith(b.prefix) || b.prefix.startsWith(a.prefix));

module.exports = function buildRouter(coreApi, store, borg, runHelper = startHelper) {
  const router = express.Router();
  const look = [coreApi.authenticateToken, coreApi.requirePage('borg')];
  const change = [coreApi.authenticateToken, coreApi.requirePage('borg', { level: 'write' })];
  const who = req => (req.user && (req.user.username || String(req.user.id))) || null;
  const mayChange = async req => (coreApi.hasPage ? Boolean(await coreApi.hasPage(req.user, 'borg', { level: 'write' })) : true);

  router.get('/borg', look, async (req, res) => {
    try {
      const { borgs } = await borg.overview();
      if (!await mayChange(req)) {
        borgs.forEach(b => {
          delete b.sources; delete b.excludes; delete b.repoPath;
          if (b.open) delete b.open.log;
          if (b.lastRun) delete b.lastRun.log;
        });
      }
      res.json({ borgs });
    } catch (err) {
      fail(res, 'Failed to read the Borg archives', err);
    }
  });

  // What the server allows for source folders and archive locations (the helper's own file).
  router.get('/borg/allowed', change, async (req, res) => {
    try {
      const answer = await runHelper({ action: 'allowed' }).result;
      const allowed = answer.messages.find(m => m.type === 'allowed');
      if (!allowed) return res.status(503).json({ error: 'The Borg helper is not installed or not set up on the server.', code: 'helper' });
      res.json({ sourceRoots: allowed.source_roots, repoRoots: allowed.repo_roots });
    } catch (err) {
      fail(res, 'Failed to read what is allowed', err);
    }
  });

  async function validate(settings) {
    const answer = await runHelper({
      action: 'validate',
      spec: { repo: settings.repo, sources: settings.sources, excludes: settings.excludes, compression: settings.compression,
        prefix: settings.prefix, keep_daily: settings.keepDaily, keep_weekly: settings.keepWeekly, keep_monthly: settings.keepMonthly }
    }).result;
    if (answer.messages.some(m => m.type === 'ok')) return null;
    const refused = answer.messages.find(m => m.type === 'refused');
    if (!refused) return { status: 503, error: 'The Borg helper is not installed or not set up on the server.', code: 'helper' };
    return { status: 400, error: HELPER_WORDS[refused.reason] || 'The server does not accept these settings.', code: refused.reason };
  }

  async function save(req, res, id) {
    const read = readSettings(req.body);
    if (read.error) return res.status(400).json({ error: read.error });
    const settings = read.value;
    try {
      const all = await store.listBorgs();
      if (id !== null && !all.some(b => b.id === id)) return res.status(404).json({ error: REFUSALS.unknown });
      const others = all.filter(b => b.id !== id);
      if (others.some(b => clash(b, settings))) {
        return res.status(409).json({ error: 'Another Borg uses this archive with an archive name prefix that starts the same way. Each would prune the other\'s archives.', code: 'prefix_clash' });
      }
      const old = all.find(b => b.id === id);
      if (old && borg.isBusyWith(id) && (old.repo !== settings.repo || old.prefix !== settings.prefix)) {
        return res.status(409).json({ error: 'This Borg is running: change its archive location or prefix when it has finished.', code: 'running' });
      }
      const refused = await validate(settings);
      if (refused) return res.status(refused.status).json({ error: refused.error, code: refused.code });
      const done = id === null ? await store.addBorg(settings) : await store.updateBorg(id, settings);
      if (done === false) return res.status(409).json({ error: 'A Borg with this name exists.', code: 'name_taken' });
      const savedId = id === null ? done : id;
      borg.reread(savedId);
      res.status(id === null ? 201 : 200).json({ id: savedId });
    } catch (err) {
      fail(res, 'Failed to save the Borg settings', err);
    }
  }

  router.post('/borg', change, (req, res) => save(req, res, null));
  router.put('/borg/:id', change, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'The id is not valid.' });
    return save(req, res, id);
  });

  // POST /api/backup/borg/run - { id }. Create, then prune, in the background.
  router.post('/borg/run', change, async (req, res) => {
    const id = Number((req.body || {}).id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'The id is not valid.' });
    try {
      await borg.requestRun(id, who(req));
      res.status(202).json({ queued: true });
    } catch (err) {
      if (err instanceof Refusal) return res.status(err.status).json({ error: REFUSALS[err.code], code: err.code });
      fail(res, 'Failed to start the Borg run', err);
    }
  });

  router.post('/borg/cancel', change, async (req, res) => {
    const id = Number((req.body || {}).id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'The id is not valid.' });
    try {
      if (!await borg.cancel(id)) return res.status(404).json({ error: 'This Borg is neither waiting nor running.' });
      res.json({ cancelled: true });
    } catch (err) {
      fail(res, 'Failed to cancel the Borg run', err);
    }
  });

  return router;
};
module.exports.readSettings = readSettings;
