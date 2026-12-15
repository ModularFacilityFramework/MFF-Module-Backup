// Module entry point. mff-core's auto-loader (App_backend/src/core/services/moduleLoader.js)
// requires this file and calls register(coreApi) once at startup - see docs/MFF-Core_module-core-api.md
// for the full coreApi contract. This file is the ONLY place this module talks to core.
const express = require('express');
const manifest = require('../module.manifest.json');
const { createPool } = require('./config/database');
const createStore = require('./homes/store');
const createHomesService = require('./homes/service');
const buildHomesRouter = require('./routes/homesRoutes');

module.exports = function register(coreApi) {
  // This module's own pool, built from the credentials core holds for this
  // module (see ./config/database.js).
  const store = createStore(createPool(coreApi.getModuleConfig()));
  const homes = createHomesService({
    store,
    isShuttingDown: () => Boolean(coreApi.isShuttingDown && coreApi.isShuttingDown())
  });
  homes.start();
  if (coreApi.onShutdown) coreApi.onShutdown(() => homes.stop());

  const router = express.Router();
  router.use(buildHomesRouter(coreApi, store, homes));
  return {
    router,
    moduleId: manifest.id,
    label: manifest.label,
    version: manifest.version
  };
};
