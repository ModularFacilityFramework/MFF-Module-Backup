// Talks to the root helper (helper/mff-borg): one request in, JSON lines out.
const { spawn } = require('child_process');
const readline = require('readline');

// No arguments: the request goes in on standard input, everything allowed is in
// the helper's own root-owned file, and the sudoers line allows nothing else.
const COMMAND = ['sudo', '-n', '/usr/local/sbin/mff-borg'];

const EXIT_REASONS = { 75: 'busy', 78: 'helper_setup' };

// request: { action, ... }. onMessage(message) is called for every line the
// helper prints. Returns { stop(), result }. result never rejects and resolves to
//   { code, messages: [...], errorText, started }
// where code is the helper's exit code (null: it could not be started).
// For a run, stop() closes the helper's input, which is how it is told to stop:
// a root process cannot be killed from here. The other requests close the input
// at once, they have nothing to stop.
module.exports = function startHelper(request, onMessage = () => {}, command = COMMAND) {
  const child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
  const messages = [];
  let errorText = '';
  child.stdin.on('error', () => {}); // it had already gone
  child.stdin.write(`${JSON.stringify(request)}\n`);
  if (request.action !== 'run') child.stdin.end();

  child.stderr.on('data', chunk => { errorText = (errorText + chunk).slice(-2000); });
  const exited = new Promise(resolve => {
    child.on('error', err => { errorText = err.message; resolve(null); });
    child.on('close', resolve);
  });

  async function readOutput() {
    for await (const line of readline.createInterface({ input: child.stdout })) {
      let message;
      try {
        message = JSON.parse(line);
      } catch (err) {
        continue;
      }
      if (!message || typeof message !== 'object') continue;
      if (message.type !== 'progress' && message.type !== 'log') messages.push(message); // those two come by the thousand
      try {
        await onMessage(message);
      } catch (err) {
        console.error('[backup] A Borg message could not be handled:', err);
      }
    }
  }

  const result = Promise.all([exited, readOutput().catch(() => {})]).then(([code]) => {
    if (!messages.length && errorText) console.error('[backup] The Borg helper did not answer:', errorText.trim());
    return { code, messages, errorText, started: messages.length > 0, reason: messages.length ? null : (EXIT_REASONS[code] || 'helper_missing') };
  });

  return { stop() { child.stdin.end(); }, result };
};
module.exports.COMMAND = COMMAND;
