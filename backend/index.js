// Module entry point. mff-core's auto-loader (App_backend/src/core/services/moduleLoader.js)
// requires this file and calls register(coreApi) once at startup - see docs/MFF-Core_module-core-api.md
// for the full coreApi contract. This file is the ONLY place this module talks to core.
const express = require('express');
const manifest = require('../module.manifest.json');
const { createPool } = require('./config/database');
const createStore = require('./homes/store');
const createHomesService = require('./homes/service');
const buildHomesRouter = require('./routes/homesRoutes');
const createShareStore = require('./shares/store');
const createFileShareService = require('./shares/fileShareService');
const createMirrorService = require('./shares/mirrorService');
const buildSharesRouter = require('./routes/sharesRoutes');
const createBorgStore = require('./borg/store');
const createBorgService = require('./borg/borgService');
const buildBorgRouter = require('./routes/borgRoutes');
const createPresetLoader = require('./borg/presets');
const startBorgHelper = require('./borg/borgRunner');
const createDailyReport = require('./report/dailyReport');

module.exports = function register(coreApi) {
  // This module's own pool, built from the credentials core holds for this
  // module (see ./config/database.js).
  const pool = createPool(coreApi.getModuleConfig());
  const store = createStore(pool);
  const shareStore = createShareStore(pool);
  const isShuttingDown = () => Boolean(coreApi.isShuttingDown && coreApi.isShuttingDown());
  const homes = createHomesService({ store, isShuttingDown });
  // One share at a time: the second server is measured after the file share, never beside it.
  let fileShare = null;
  const mirror = createMirrorService({
    store: shareStore, homesStore: store, isShuttingDown, isFileShareCounting: () => Boolean(fileShare && fileShare.isCounting())
  });
  fileShare = createFileShareService({ store: shareStore, isShuttingDown, afterCount: () => mirror.fileShareCountEnded() });
  homes.start();
  fileShare.start();
  mirror.start();
  const borgStore = createBorgStore(pool);
  const presets = createPresetLoader({ store: borgStore, runHelper: startBorgHelper });
  const borg = createBorgService({ store: borgStore, isShuttingDown, presets });
  borg.start().catch(err => console.error('[backup] The Borg loop did not start:', err));
  if (coreApi.onShutdown) coreApi.onShutdown(() => Promise.all([homes.stop(), fileShare.stop(), mirror.stop(), borg.stop()]));

  // Backup's part of core's daily report (core v0.1.379 and later).
  if (coreApi.registerDailyReport) {
    coreApi.registerDailyReport(createDailyReport({ borgStore, shareStore }), { area: 'data' });
  }

  const router = express.Router();
  router.use(buildHomesRouter(coreApi, store, homes));
  router.use(buildSharesRouter(coreApi, shareStore, fileShare, mirror));
  router.use(buildBorgRouter(coreApi, borgStore, borg));
  return {
    router,
    moduleId: manifest.id,
    label: manifest.label,
    version: manifest.version
  };
};
