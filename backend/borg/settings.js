// The settings of one Borg: what the page may send, and what the helper says about them.
// What the helper says about a setting it will not accept.
const HELPER_WORDS = {
  repo_not_allowed: 'The archive location is not in the list the server allows.',
  source_not_allowed: 'A source folder is not in the list the server allows.',
  bad_exclude: 'An exclusion is empty, too long, or there are too many.',
  bad_compression: 'This compression is not one the server allows.',
  bad_prefix: 'The archive name prefix may only have letters, digits, dot, dash and underscore, and must start with a letter or digit.',
  bad_keep: 'How many to keep must be whole numbers, and not all zero.',
  bad_request: 'The settings are not complete.'
};

const MODES = ['active', 'archive_only'];
const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

// Cleans the body of a Borg's settings. Returns { value } or { error }.
function readSettings(body) {
  const b = body || {};
  if (!isText(b.name, 100)) return { error: 'The name is missing or too long.' };
  if (!MODES.includes(b.mode)) return { error: 'The mode must be active or archive only.' };
  if (!isText(b.repo, 500)) return { error: 'The archive location is missing.' };
  if (!Array.isArray(b.sources) || b.sources.length === 0 || !b.sources.every(s => isText(s, 500))) return { error: 'Give at least one source folder.' };
  if (!Array.isArray(b.excludes) || !b.excludes.every(s => isText(s, 300))) return { error: 'The exclusions must be a list of patterns.' };
  if (!isText(b.compression, 20)) return { error: 'The compression is missing.' };
  if (!isText(b.prefix, 64)) return { error: 'The archive name prefix is missing.' };
  const keeps = [b.keepDaily, b.keepWeekly, b.keepMonthly];
  if (!keeps.every(k => Number.isInteger(k) && k >= 0 && k <= 3650)) return { error: 'How many to keep must be whole numbers from 0 to 3650.' };
  if (b.mode === 'active' && keeps.every(k => k === 0)) return { error: 'Keep at least one archive, or the prune would remove them all.' };
  return {
    value: {
      name: b.name.trim(), mode: b.mode, repo: b.repo.trim(), sources: b.sources.map(s => s.trim()), excludes: b.excludes.map(s => s.trim()),
      compression: b.compression.trim(), prefix: b.prefix.trim(), keepDaily: b.keepDaily, keepWeekly: b.keepWeekly, keepMonthly: b.keepMonthly
    }
  };
}

const sameRepo = (a, b) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
// Two Borgs in one archive must never prune each other's archives: no name prefix may start with another.
const clash = (a, b) => sameRepo(a.repo, b.repo) && (a.prefix.startsWith(b.prefix) || b.prefix.startsWith(a.prefix));


// null when the helper accepts the settings; otherwise { status, error, code }.
async function validateSettings(runHelper, settings) {
  const answer = await runHelper({
    action: 'validate',
    spec: { repo: settings.repo, sources: settings.sources, excludes: settings.excludes, compression: settings.compression,
      prefix: settings.prefix, keep_daily: settings.keepDaily, keep_weekly: settings.keepWeekly, keep_monthly: settings.keepMonthly }
  }).result;
  if (answer.messages.some(m => m.type === 'ok')) return null;
  const refused = answer.messages.find(m => m.type === 'refused');
  if (!refused) return { status: 503, error: 'The Borg helper is not installed or not set up on the server.', code: 'helper' };
  return { status: 400, error: HELPER_WORDS[refused.reason] || 'The server does not accept these settings.', code: refused.reason };
}

module.exports = { readSettings, validateSettings, clash };
