// Measures one folder on a share with walk.py, at the lowest priority. It reads
// only, as the backend's own user.
const { spawn } = require('child_process');
const path = require('path');

const WALK = path.join(__dirname, 'walk.py');
const COMMAND = ['nice', '-n', '19', 'ionice', '-c', '3', 'python3', '-I', WALK];

const REASONS = { unreadable: 'unreadable', gone: 'gone' };

// measure(folder, { flat }) -> { stop(), result }. result resolves to
// { ok: true, bytes, files } or { ok: false, reason } and never rejects.
// Nothing is returned for a folder that was only partly counted.
function measure(folder, { flat = false, command = COMMAND } = {}) {
  const child = spawn(command[0], [...command.slice(1), ...(flat ? ['--flat'] : []), folder], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stopped = false;
  let out = '';
  let errorText = '';
  child.stdin.on('error', () => {});
  child.stdout.on('data', chunk => { out = (out + chunk).slice(-4000); });
  child.stderr.on('data', chunk => { errorText = (errorText + chunk).slice(-2000); });

  const result = new Promise(resolve => {
    child.on('error', err => { errorText = err.message; resolve({ ok: false, reason: 'helper_missing' }); });
    child.on('close', code => {
      if (stopped) return resolve({ ok: false, reason: 'stopped' });
      const last = out.trim().split('\n').pop();
      let message = null;
      try { message = JSON.parse(last); } catch (err) { /* no valid answer */ }
      if (code === 0 && message && message.type === 'done' && Number.isSafeInteger(message.bytes) && Number.isSafeInteger(message.files)) {
        return resolve({ ok: true, bytes: message.bytes, files: message.files });
      }
      if (message && message.type === 'failed') return resolve({ ok: false, reason: REASONS[message.reason] || 'unreadable' });
      if (errorText) console.error('[backup] The share counter did not run:', errorText.trim());
      return resolve({ ok: false, reason: 'helper_missing' });
    });
  });

  return {
    stop() {
      stopped = true;
      child.kill('SIGTERM');
    },
    result
  };
}

module.exports = { measure };
