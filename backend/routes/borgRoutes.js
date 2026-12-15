// The Borg tab. One page of core's Access page, "borg": reading the cards needs
// read access, Run, Cancel and the settings need write access (administrators
// and developers, unless granted to others). Paths and log lines are only sent
// to people who may change the settings.
const express = require('express');
const fail = require('../utils/fail');
const startHelper = require('../borg/borgRunner');
const { Refusal } = require('../borg/borgService');
const { readSettings, validateSettings, clash } = require('../borg/settings');

const REFUSALS = {
  unknown: 'This Borg does not exist.',
  archive_only: 'This archive is kept, not backed up any more: it is never run.',
  already_waiting: 'This Borg is already waiting or running.'
};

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

  const validate = settings => validateSettings(runHelper, settings);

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
