const mariadb = require('mariadb');

// This module's own database, with its own credentials. mff-core provisions
// both at Install/Update time and hands them to the module through
// coreApi.getModuleConfig() (MODULE_<ID>_ prefix already stripped) - see
// docs/MFF-Core_module-core-api.md. A module never reads an env file itself.
//
// coreApi only exists once core calls register(coreApi), so backend/index.js
// builds the pool there; nothing is created when this file is required.
const REQUIRED_KEYS = ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];

function createPool(config) {
  const missing = REQUIRED_KEYS.filter(key => !config[key]);
  if (missing.length > 0) {
    const message = `Module database is not configured: missing ${missing.join(', ')} from coreApi.getModuleConfig()`;
    console.error(message);
    // No fallback of any kind (never core's own pool): every attempt to use
    // the database fails with the reason instead (routes log it and answer
    // with a short message, see ../utils/fail.js).
    return { getConnection: () => Promise.reject(new Error(message)) };
  }

  return mariadb.createPool({
    host: config.DB_HOST,
    // Core writes no port or connection limit, so both have defaults.
    port: Number(config.DB_PORT) || 3306,
    user: config.DB_USER,
    password: config.DB_PASSWORD,
    database: config.DB_NAME,
    connectionLimit: Number(config.DB_CONNECTION_LIMIT) || 5,
    bigIntAsNumber: true,
    insertIdAsNumber: true
  });
}

module.exports = { createPool };
