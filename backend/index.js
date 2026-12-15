// Module entry point. mff-core's auto-loader (App_backend/src/core/services/moduleLoader.js)
// requires this file and calls register(coreApi) once at startup - see docs/MFF-Core_module-core-api.md
// for the full coreApi contract. This file is the ONLY place this module talks to core.
const express = require('express');
const manifest = require('../module.manifest.json');
const { createPool } = require('./config/database');
const buildExampleRouter = require('./routes/exampleRoutes');

module.exports = function register(coreApi) {
  // This module's own pool replaces core's, built from the credentials core
  // holds for this module (see ./config/database.js).
  const moduleApi = { ...coreApi, pool: createPool(coreApi.getModuleConfig()) };
  const router = express.Router();
  router.use(buildExampleRouter(moduleApi));
  return {
    router,
    moduleId: manifest.id,
    label: manifest.label,
    version: manifest.version
  };
};
