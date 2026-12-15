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
const createSbldataService = require('./shares/sbldataService');
const createSbl01Service = require('./shares/sbl01Service');
const buildSharesRouter = require('./routes/sharesRoutes');

module.exports = function register(coreApi) {
  // This module's own pool, built from the credentials core holds for this
  // module (see ./config/database.js).
  const pool = createPool(coreApi.getModuleConfig());
  const store = createStore(pool);
  const shareStore = createShareStore(pool);
  const isShuttingDown = () => Boolean(coreApi.isShuttingDown && coreApi.isShuttingDown());
  const homes = createHomesService({ store, isShuttingDown });
  // One share at a time: sbl01 is measured after sbl-data, never beside it.
  let sbldata = null;
  const sbl01 = createSbl01Service({
    store: shareStore, homesStore: store, isShuttingDown, isSbldataCounting: () => Boolean(sbldata && sbldata.isCounting())
  });
  sbldata = createSbldataService({ store: shareStore, isShuttingDown, afterCount: () => sbl01.sbldataCountEnded() });
  homes.start();
  sbldata.start();
  sbl01.start();
  if (coreApi.onShutdown) coreApi.onShutdown(() => Promise.all([homes.stop(), sbldata.stop(), sbl01.stop()]));

  const router = express.Router();
  router.use(buildHomesRouter(coreApi, store, homes));
  router.use(buildSharesRouter(coreApi, shareStore, sbldata, sbl01));
  return {
    router,
    moduleId: manifest.id,
    label: manifest.label,
    version: manifest.version
  };
};
