// How every route answers an unexpected error: the caller gets a short fixed
// message, the details go to the server log only. Error text from the database
// or the system can name hosts, users, tables and queries, so it is never sent
// back - not as `message`, not as `details`.
const manifest = require('../../module.manifest.json');

function fail(res, what, err) {
  console.error(`[${manifest.id}] ${what}:`, err);
  res.status(500).json({ error: what });
}

module.exports = fail;
