// The file share and second server tables, and the settings of the two shares. Access is
// core's, set on its Access page: "homes" to look, "setup" (administrators and
// developers, unless granted to others) to change settings and to press Sync.
const express = require('express');
const fail = require('../utils/fail');
const { Refusal } = require('../shares/mirrorService');

const REFUSALS = {
  not_set: 'Set the Linux homes folder and the folders of the second storage server on the Setup tab first.',
  unknown_folder: 'This folder is not in the list of Linux home folders.',
  name_not_storable: 'The second storage server cannot store a folder name that has a backslash in it.',
  case_conflict: 'The second storage server treats this name as the same as another folder that differs only in upper and lower case. Sort that out first.',
  not_mounted: 'The second storage server is not mounted on this server at the moment.',
  already_waiting: 'This folder is already waiting or running.'
};

const isFolderText = value => typeof value === 'string' && value.length <= 255;

module.exports = function buildRouter(coreApi, store, fileShare, mirror) {
  const router = express.Router();
  const homes = [coreApi.authenticateToken, coreApi.requirePage('homes')];
  const setup = [coreApi.authenticateToken, coreApi.requirePage('setup')];

  router.get('/fileshare', homes, async (req, res) => {
    try {
      res.json(await fileShare.overview());
    } catch (err) {
      fail(res, 'Failed to read the file share', err);
    }
  });

  router.get('/mirror', homes, async (req, res) => {
    try {
      res.json(await mirror.overview());
    } catch (err) {
      fail(res, 'Failed to read the second storage server', err);
    }
  });

  // POST /api/backup/mirror/sync - { folder }. Puts the folder in the queue.
  router.post('/mirror/sync', setup, async (req, res) => {
    const who = (req.user && (req.user.username || String(req.user.id))) || null;
    try {
      await mirror.requestSync((req.body || {}).folder, who);
      res.status(202).json({ queued: true });
    } catch (err) {
      if (err instanceof Refusal) return res.status(err.status).json({ error: REFUSALS[err.code], code: err.code });
      fail(res, 'Failed to start the sync', err);
    }
  });

  // POST /api/backup/mirror/cancel - { folder }. A waiting sync leaves the queue; the running one stops.
  router.post('/mirror/cancel', setup, async (req, res) => {
    const { folder } = req.body || {};
    if (typeof folder !== 'string' || !folder) return res.status(400).json({ error: 'folder is missing' });
    try {
      if (!await mirror.cancel(folder)) return res.status(404).json({ error: 'This folder is neither waiting nor running' });
      res.json({ cancelled: true });
    } catch (err) {
      fail(res, 'Failed to cancel the sync', err);
    }
  });

  router.get('/shares/setup', setup, async (req, res) => {
    try {
      const { fileShareBase, mirrorMount, mirrorCopy, days, time } = await store.getSettings();
      res.json({ fileShareBase, mirrorMount, mirrorCopy, days, time });
    } catch (err) {
      fail(res, 'Failed to read the settings', err);
    }
  });

  // PUT /api/backup/shares/setup - { fileShareBase, mirrorMount, mirrorCopy, days: [1..7], time: 'HH:MM' }
  // A folder may be empty: that share is then left alone.
  router.put('/shares/setup', setup, async (req, res) => {
    const { fileShareBase, mirrorMount, mirrorCopy, days, time } = req.body || {};
    if (!Array.isArray(days) || !days.every(d => Number.isInteger(d) && d >= 1 && d <= 7)) {
      return res.status(400).json({ error: 'days must be a list of weekdays, 1 to 7' });
    }
    if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      return res.status(400).json({ error: 'time must be like 03:00' });
    }
    if (![fileShareBase, mirrorMount, mirrorCopy].every(isFolderText)) return res.status(400).json({ error: 'The folders must be text' });
    try {
      const checked = {};
      for (const [key, value] of Object.entries({ fileShareBase, mirrorMount, mirrorCopy })) {
        checked[key] = '';
        if (!value) continue;
        const result = await coreApi.serverFolders.check(value);
        if (!result.ok) return res.status(400).json({ error: result.error });
        if (result.path.length > 255) return res.status(400).json({ error: 'The folder path is too long' });
        checked[key] = result.path;
      }
      if (checked.mirrorCopy && !checked.mirrorCopy.startsWith(`${checked.mirrorMount}/`)) {
        return res.status(400).json({ error: 'The copy folder must be inside the mount folder of the second storage server' });
      }
      const settings = { ...checked, days: [...new Set(days)].sort(), time };
      await store.saveSettings(settings, new Date());
      res.json(settings);
    } catch (err) {
      fail(res, 'Failed to save the settings', err);
    }
  });

  return router;
};
