// Runs the root helper (helper/mff-sbl01-sync) for one folder and hands over
// what it prints.
const { spawn } = require('child_process');
const readline = require('readline');

// No arguments: the folder name goes in on standard input, the base folders are
// in the helper's own root-owned file, and the sudoers line allows nothing else.
const COMMAND = ['sudo', '-n', '/usr/local/sbin/mff-sbl01-sync'];

const EXIT_REASONS = { 75: 'busy', 78: 'helper_setup' };

// handlers: begin({ source, copy }) -> true to go on, anything else to stop
// before a file is touched; progress({ bytes, files, percent }); problem(line).
// Returns { stop(), result }. result resolves to one of
//   { outcome: 'refused', reason }
//   { outcome: 'end', code, cancelled, notCopied, readErrors, deletesSkipped }
//   { outcome: 'cancelled' }          stopped before rsync ended
//   { outcome: 'interrupted' }        the helper vanished in the middle
//   { outcome: 'failed', reason }     it could not run at all
// and never rejects. stop() closes the helper's input, which is how it is told
// to stop: a root process cannot be killed from here.
module.exports = function startSync(folder, handlers, command = COMMAND) {
  const child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
  let stopped = false;
  let answer = null; // refused, or end
  let wrong = null;
  let began = false;
  let errorText = '';

  const halt = () => child.stdin.end();
  child.stdin.on('error', () => {}); // it had already gone
  child.stdin.write(`${folder}\n`);

  child.stderr.on('data', chunk => { errorText = (errorText + chunk).slice(-2000); });
  const exited = new Promise(resolve => {
    child.on('error', err => { errorText = err.message; resolve(null); });
    child.on('close', resolve);
  });

  async function readOutput() {
    for await (const line of readline.createInterface({ input: child.stdout })) {
      if (wrong) continue;
      try {
        const message = JSON.parse(line);
        if (message.type === 'begin') {
          began = true;
          if (stopped || await handlers.begin(message) !== true) {
            if (!stopped) wrong = 'other_base';
            halt();
          } else {
            child.stdin.write('go\n');
          }
        } else if (message.type === 'progress' && began) await handlers.progress(message);
        else if (message.type === 'problem' && began) handlers.problem(message.line);
        else if (message.type === 'refused') answer = { outcome: 'refused', reason: String(message.reason) };
        else if (message.type === 'end' && began) {
          answer = {
            outcome: 'end', code: Number(message.code), cancelled: Boolean(message.cancelled),
            notCopied: Number(message.notCopied) || 0, readErrors: Number(message.readErrors) || 0,
            deletesSkipped: Boolean(message.deletesSkipped)
          };
        }
      } catch (err) {
        console.error('[backup] The sync stopped:', err);
        wrong = 'not_saved';
        halt();
      }
    }
  }

  const result = Promise.all([exited, readOutput().catch(() => {})]).then(([code]) => {
    if (answer && answer.outcome === 'refused') return answer;
    if (answer) return stopped ? { ...answer, cancelled: true } : answer;
    if (wrong) return { outcome: 'failed', reason: wrong };
    if (stopped) return { outcome: 'cancelled' };
    if (began) return { outcome: 'interrupted' };
    if (errorText) console.error('[backup] The sync helper did not start:', errorText.trim());
    return { outcome: 'failed', reason: EXIT_REASONS[code] || 'helper_missing' };
  });

  return { stop() { stopped = true; halt(); }, result };
};
