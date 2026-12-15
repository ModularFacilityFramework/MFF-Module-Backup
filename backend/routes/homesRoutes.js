// The Home folders tab and the Setup page. Access is core's, set on its Access
// page: "homes" to look, "setup" (administrators and developers, unless granted
// to others) to change anything.
const express = require('express');
const fail = require('../utils/fail');

module.exports = function buildRouter(coreApi, store, service) {
  const router = express.Router();
  const homes = [coreApi.authenticateToken, coreApi.requirePage('homes')];
  const setup = [coreApi.authenticateToken, coreApi.requirePage('setup')];

  // GET /api/backup/homes - the saved figures. Counts nothing.
  router.get('/homes', homes, async (req, res) => {
    try {
      res.json(await service.overview());
    } catch (err) {
      fail(res, 'Failed to read the home folders', err);
    }
  });

  // POST /api/backup/homes/update - starts a count now. Answers at once:
  // { state: 'started' | 'running' | 'no_base' }. A count already running is
  // not started again. Needs write access to the page (core's access levels).
  router.post('/homes/update', homes, async (req, res) => {
    try {
      const result = await service.requestCount();
      if (result.state === 'no_base') return res.status(409).json({ error: 'The server does not say which folder holds the home folders' });
      res.json(result);
    } catch (err) {
      fail(res, 'Failed to start the count', err);
    }
  });

  // PUT /api/backup/homes/:id/housekeeping - { housekeeping: true | false }
  router.put('/homes/:id/housekeeping', setup, async (req, res) => {
    const { housekeeping } = req.body || {};
    if (typeof housekeeping !== 'boolean') return res.status(400).json({ error: 'housekeeping must be true or false' });
    try {
      if (!await store.setHousekeeping(Number(req.params.id) || 0, housekeeping)) {
        return res.status(404).json({ error: 'This folder is not there any more' });
      }
      res.json({ housekeeping });
    } catch (err) {
      fail(res, 'Failed to save the house-keeping mark', err);
    }
  });

  router.get('/setup', setup, async (req, res) => {
    try {
      const { baseFolder, days, time } = await store.getSettings();
      const fromServer = service.configuredBase();
      res.json({ baseFolder: fromServer || baseFolder, baseFromServer: Boolean(fromServer), days, time });
    } catch (err) {
      fail(res, 'Failed to read the settings', err);
    }
  });

  // PUT /api/backup/setup - { baseFolder, days: [1..7], time: 'HH:MM' }. The
  // schedule is optional. baseFolder is not needed when the counting helper
  // already says which folder it counts: that one is used.
  router.put('/setup', setup, async (req, res) => {
    const { baseFolder, days, time } = req.body || {};
    if (!Array.isArray(days) || !days.every(d => Number.isInteger(d) && d >= 1 && d <= 7)) {
      return res.status(400).json({ error: 'days must be a list of weekdays, 1 to 7' });
    }
    if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      return res.status(400).json({ error: 'time must be like 02:00' });
    }
    try {
      const fromServer = service.configuredBase();
      let folder = fromServer;
      if (!folder) {
        const checked = await coreApi.serverFolders.check(baseFolder);
        if (!checked.ok) return res.status(400).json({ error: checked.error });
        if (checked.path.length > 255) return res.status(400).json({ error: 'The folder path is too long' });
        folder = checked.path;
      }
      const settings = { baseFolder: folder, days: [...new Set(days)].sort(), time };
      await service.saveSettings(settings);
      res.json({ ...settings, baseFromServer: Boolean(fromServer) });
    } catch (err) {
      fail(res, 'Failed to save the settings', err);
    }
  });

  // Folder names for core's folder picker on the Setup page.
  router.get('/server-folders', coreApi.serverFolders.route('setup'));

  return router;
};
