// Runs the root helper (helper/mff-home-usage) and hands over what it prints.
const { spawn } = require('child_process');
const readline = require('readline');

// No arguments: the helper reads its base folder from its own root-owned file,
// and the sudoers line allows nothing else.
const COMMAND = ['sudo', '-n', '/usr/local/sbin/mff-home-usage'];

const EXIT_REASONS = { 75: 'busy', 78: 'helper_setup' };

// handlers: begin({ folders }), folder({ name, bytes, files }), failed({ name, reason }).
// Returns { stop(), result }. result resolves to { state, reason } and never
// rejects. stop() closes the helper's input, which is how it is told to stop: a
// root process cannot be killed from here.
module.exports = function startCounter(baseFolder, handlers, command = COMMAND) {
  const child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
  let stopped = false;
  let problem = null;
  let began = false;
  let ended = false;

  const halt = () => child.stdin.end();
  child.stdin.on('error', () => {}); // it had already gone

  let errorText = '';
  child.stderr.on('data', chunk => { errorText = (errorText + chunk).slice(-2000); });

  const exited = new Promise(resolve => {
    child.on('error', err => { errorText = err.message; resolve(null); });
    child.on('close', resolve);
  });

  async function readOutput() {
    for await (const line of readline.createInterface({ input: child.stdout })) {
      if (stopped || problem) continue; // let it finish writing
      try {
        const message = JSON.parse(line);
        if (message.type === 'begin') {
          if (message.base !== baseFolder) {
            problem = 'other_base';
            halt();
            continue;
          }
          began = true;
          await handlers.begin(message);
        } else if (began && message.type === 'folder') await handlers.folder(message);
        else if (began && message.type === 'failed') await handlers.failed(message);
        else if (began && message.type === 'end') ended = true;
      } catch (err) {
        console.error('[backup] The count of the home folders stopped:', err);
        problem = 'not_saved';
        halt();
      }
    }
  }

  const result = Promise.all([exited, readOutput().catch(() => {})]).then(([code]) => {
    if (stopped) return { state: 'interrupted' };
    if (problem) return { state: 'failed', reason: problem };
    if (ended && code === 0) return { state: 'done' };
    if (began) return { state: 'interrupted' };
    if (errorText) console.error('[backup] The counting helper did not start:', errorText.trim());
    return { state: 'failed', reason: EXIT_REASONS[code] || 'helper_missing' };
  });

  return { stop() { stopped = true; halt(); }, result };
};
