// The sbl-data and sbl01 tables, and the settings of the two shares. Access is
// core's, set on its Access page: "homes" to look, "setup" (administrators and
// developers, unless granted to others) to change settings and to press Sync.
const express = require('express');
const fail = require('../utils/fail');
const { Refusal } = require('../shares/sbl01Service');

const REFUSALS = {
  not_set: 'Set the Linux homes folder and the sbl01 folders on the Setup tab first.',
  unknown_folder: 'This folder is not in the list of Linux home folders.',
  name_not_storable: 'sbl01 cannot store a folder name that has a backslash in it.',
  case_conflict: 'sbl01 treats this name as the same as another folder that differs only in upper and lower case. Sort that out first.',
  not_mounted: 'sbl01 is not mounted on the server at the moment.',
  already_waiting: 'This folder is already waiting or running.'
};

const isFolderText = value => typeof value === 'string' && value.length <= 255;

module.exports = function buildRouter(coreApi, store, sbldata, sbl01) {
  const router = express.Router();
  const homes = [coreApi.authenticateToken, coreApi.requirePage('homes')];
  const setup = [coreApi.authenticateToken, coreApi.requirePage('setup')];

  router.get('/sbldata', homes, async (req, res) => {
    try {
      res.json(await sbldata.overview());
    } catch (err) {
      fail(res, 'Failed to read sbl-data', err);
    }
  });

  router.get('/sbl01', homes, async (req, res) => {
    try {
      res.json(await sbl01.overview());
    } catch (err) {
      fail(res, 'Failed to read sbl01', err);
    }
  });

  // POST /api/backup/sbl01/sync - { folder }. Puts the folder in the queue.
  router.post('/sbl01/sync', setup, async (req, res) => {
    const who = (req.user && (req.user.username || String(req.user.id))) || null;
    try {
      await sbl01.requestSync((req.body || {}).folder, who);
      res.status(202).json({ queued: true });
    } catch (err) {
      if (err instanceof Refusal) return res.status(err.status).json({ error: REFUSALS[err.code], code: err.code });
      fail(res, 'Failed to start the sync', err);
    }
  });

  // POST /api/backup/sbl01/cancel - { folder }. A waiting sync leaves the queue; the running one stops.
  router.post('/sbl01/cancel', setup, async (req, res) => {
    const { folder } = req.body || {};
    if (typeof folder !== 'string' || !folder) return res.status(400).json({ error: 'folder is missing' });
    try {
      if (!await sbl01.cancel(folder)) return res.status(404).json({ error: 'This folder is neither waiting nor running' });
      res.json({ cancelled: true });
    } catch (err) {
      fail(res, 'Failed to cancel the sync', err);
    }
  });

  router.get('/shares/setup', setup, async (req, res) => {
    try {
      const { sbldataBase, sbl01Mount, sbl01Copy, days, time } = await store.getSettings();
      res.json({ sbldataBase, sbl01Mount, sbl01Copy, days, time });
    } catch (err) {
      fail(res, 'Failed to read the settings', err);
    }
  });

  // PUT /api/backup/shares/setup - { sbldataBase, sbl01Mount, sbl01Copy, days: [1..7], time: 'HH:MM' }
  // A folder may be empty: that share is then left alone.
  router.put('/shares/setup', setup, async (req, res) => {
    const { sbldataBase, sbl01Mount, sbl01Copy, days, time } = req.body || {};
    if (!Array.isArray(days) || !days.every(d => Number.isInteger(d) && d >= 1 && d <= 7)) {
      return res.status(400).json({ error: 'days must be a list of weekdays, 1 to 7' });
    }
    if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      return res.status(400).json({ error: 'time must be like 03:00' });
    }
    if (![sbldataBase, sbl01Mount, sbl01Copy].every(isFolderText)) return res.status(400).json({ error: 'The folders must be text' });
    try {
      const checked = {};
      for (const [key, value] of Object.entries({ sbldataBase, sbl01Mount, sbl01Copy })) {
        checked[key] = '';
        if (!value) continue;
        const result = await coreApi.serverFolders.check(value);
        if (!result.ok) return res.status(400).json({ error: result.error });
        if (result.path.length > 255) return res.status(400).json({ error: 'The folder path is too long' });
        checked[key] = result.path;
      }
      if (checked.sbl01Copy && !checked.sbl01Copy.startsWith(`${checked.sbl01Mount}/`)) {
        return res.status(400).json({ error: 'The copy folder must be inside the sbl01 mount folder' });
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
