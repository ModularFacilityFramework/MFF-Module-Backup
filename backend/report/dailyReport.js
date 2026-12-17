// Backup's part of core's daily report (coreApi.registerDailyReport, core
// v0.1.379). It covers only what was done in MFF and is recorded in this
// module's database: Borg runs and copies to the second server. It opens, lists and checks
// no Borg archive and no disc, and starts no read for the report. Backups made
// outside MFF (cron) are not covered, and the sentence says "in MFF".
//
// MFF has no Borg schedule. A run "did not start" when it was asked for and was
// refused, or was still waiting in the queue at the end of the day. A Borg that
// nobody ran is named, but is not a problem. "Archive only" Borgs are left out.
// A day with nothing run at all is "ok": a warning every day teaches people to
// ignore it.
const placeName = require('../shares/placeName');

const NIGHTS = 7;
const RUN_OK = ['done', 'done_warnings'];
const RUN_FAILED = ['failed', 'interrupted'];
const SYNC_OK = ['done', 'done_notcopied'];
const SYNC_BAD = ['failed', 'read_error', 'interrupted'];
const link = { label: 'Open Backup', path: '/dashboard?tab=backup' };

const RUN_REASONS = {
  create_failed: 'Borg stopped with an error while backing up',
  prune_failed: 'the backup was made but the prune failed',
  repo_missing: 'the archive folder is not there',
  not_a_repo: 'the archive folder is not a Borg archive',
  not_mounted: 'a disc or share is not mounted',
  source_missing: 'a source folder is not there',
  source_empty: 'a source folder is empty',
  source_unreadable: 'a source folder could not be read',
  locked: 'the archive is locked',
  borg_missing: 'the Borg program is not installed',
  busy: 'another Borg run was still going',
  helper_missing: 'the Borg helper could not be started',
  helper_setup: 'the Borg helper is not set up correctly',
  repo_not_allowed: 'the archive location is not allowed by the server',
  source_not_allowed: 'a source folder is not allowed by the server'
};

const runReason = run => {
  if (run.state === 'interrupted') return 'it stopped before the end';
  return RUN_REASONS[run.reason] || 'unknown reason';
};
const syncReason = (sync, place) => {
  if (sync.run_state === 'interrupted') return 'it stopped before the end';
  if (sync.run_state === 'read_error') return 'some files could not be read';
  const code = /^rsync_(\d+)$/.exec(sync.run_reason || '');
  if (code) return `rsync stopped with an error (code ${code[1]})`;
  if (sync.run_reason === 'target_missing') return `the copy folder on ${place} is missing`;
  return RUN_REASONS[sync.run_reason] || 'unknown reason';
};

const joined = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const cut = (text, length) => (text.length <= length ? text : `${text.slice(0, length - 1)}…`);

// The calendar day `offset` days before `from`.
function dayOf(from, offset) {
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate() - offset);
  const pad = n => String(n).padStart(2, '0');
  return {
    label: `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`,
    start,
    end: new Date(from.getFullYear(), from.getMonth(), from.getDate() - offset + 1)
  };
}

// What happened to one Borg in the day [from, to). The last thing counts: a
// good run after a failed one clears it.
function judgeBorg({ runs, open, from, to }) {
  const today = runs.filter(r => r.finished_at >= from && r.finished_at < to).sort((a, b) => b.finished_at - a.finished_at);
  const last = today[0];
  if (last && RUN_FAILED.includes(last.state)) return { outcome: 'failed', why: runReason(last) };
  if (last && last.state === 'refused') return { outcome: 'notStarted', why: runReason(last) };
  if (open && open.requested_at < to) {
    if (open.state === 'running') return { outcome: 'running' };
    return { outcome: 'notStarted', why: 'it was still waiting in the queue' };
  }
  if (last && RUN_OK.includes(last.state)) return { outcome: 'finished' };
  return { outcome: 'none' };
}

// One mark per day, oldest first: ✓ a run finished, ✕ failed or did not start, – no run.
function marksOf(runs, from) {
  return Array.from({ length: NIGHTS }, (_, i) => {
    const { start, end } = dayOf(from, NIGHTS - 1 - i);
    const day = runs.filter(r => r.finished_at >= start && r.finished_at < end).sort((a, b) => b.finished_at - a.finished_at);
    if (!day.length || day[0].state === 'cancelled') return '–';
    return RUN_OK.includes(day[0].state) ? '✓' : '✕';
  });
}

module.exports = function createDailyReport({ borgStore, shareStore }) {
  return async function build({ from, to }) {
    const [borgs, runs, open, folders, shares] = await Promise.all([
      borgStore.listBorgs(), borgStore.finishedRuns(dayOf(from, NIGHTS - 1).start, to),
      borgStore.runsOverview().then(r => r.open), shareStore.listMirror(), shareStore.getSettings()
    ]);
    const results = borgs.filter(b => b.mode === 'active').map(borg => {
      const own = runs.filter(r => r.borg_id === borg.id);
      return {
        name: borg.name,
        ...judgeBorg({ runs: own, open: open.find(r => r.borg_id === borg.id), from, to }),
        marks: marksOf(own, from)
      };
    });
    const place = placeName(shares.mirrorMount) || 'the second storage server';
    const syncs = folders.filter(f => f.run_at && f.run_at >= from && f.run_at < to);
    const copied = syncs.filter(f => SYNC_OK.includes(f.run_state));
    const notCopied = syncs.filter(f => SYNC_BAD.includes(f.run_state));

    const named = outcome => results.filter(r => r.outcome === outcome).map(r => r.name);
    const parts = [];
    const say = (names, words) => { if (names.length) parts.push(words(joined(names))); };
    say(named('finished'), n => `${n} finished`);
    say(named('failed'), n => `${n} failed`);
    say(named('notStarted'), n => `${n} did not start`);
    say(named('running'), n => `${n} still running`);
    if (copied.length || notCopied.length) {
      const words = [];
      if (copied.length) words.push(`${copied.length} finished`);
      if (notCopied.length) words.push(`${notCopied.length} failed`);
      parts.push(`copies of home folders to ${place}: ${words.join(', ')}`);
    }
    const recorded = parts.length > 0;
    if (recorded) say(named('none'), n => `no run of ${n}`);
    const sentence = recorded ? cut(`In MFF: ${parts.join('; ')}.`, 300) : 'No backup run from MFF.';

    const needs = [];
    for (const r of results) {
      if (r.outcome === 'failed') needs.push(`${r.name}: the backup failed: ${r.why}.`);
      else if (r.outcome === 'notStarted') needs.push(`${r.name}: the backup did not start: ${r.why}.`);
    }
    for (const f of notCopied) needs.push(`Copy of ${f.folder_name} to ${place} failed: ${syncReason(f, place)}.`);

    let light = 'ok';
    if (needs.length) light = 'problem';
    else if (named('running').length) light = 'watch';

    const report = { light, sentence, needs: needs.slice(0, 10).map(t => ({ text: cut(t, 200), link })), links: [link] };
    // Marks only when there is a run to show in the 7 days.
    if (results.some(r => r.marks.some(m => m !== '–'))) {
      const lights = Array.from({ length: NIGHTS }, (_, i) => {
        const marks = results.map(r => r.marks[i]);
        if (marks.includes('✕')) return 'problem';
        return marks.includes('✓') ? 'ok' : 'watch';
      });
      report.graph = {
        type: 'nights', title: 'Backups run in MFF, last 7 days',
        labels: Array.from({ length: NIGHTS }, (_, i) => dayOf(from, NIGHTS - 1 - i).label), lights
      };
      // One line of marks for each backup, at most 4, those that need someone first.
      const order = ['failed', 'notStarted', 'running', 'finished', 'none'];
      report.figures = [...results].sort((a, b) => order.indexOf(a.outcome) - order.indexOf(b.outcome)).slice(0, 4)
        .map(r => ({ label: r.name, value: r.marks.join(' ') }));
    }
    return report;
  };
};
