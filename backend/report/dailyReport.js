// Backup's part of core's daily report (coreApi.registerDailyReport, core
// v0.1.379). It reads this module's own database and nothing else: it never
// opens, lists or checks a Borg archive or a disc. What is not recorded is
// reported as "No backup recorded".
//
// What counts as a backup:
// * each Borg that is not "archive only" is expected to back up every night. The
//   night of a day runs from noon the day before to noon of that day, so a
//   backup made at 23:00 or after midnight belongs to the morning it ends in.
//   One is recorded either as a run started in MFF, or as an archive that a
//   saved read of the Borg showed (nightly jobs outside MFF).
// * a copy to sbl01 (Sync button). Nothing plans those, so none can be missed.
const NIGHTS = 7;
const RUN_OK = ['done', 'done_warnings'];
const RUN_BAD = ['failed', 'interrupted', 'refused'];
const SYNC_OK = ['done', 'done_notcopied'];
const SYNC_BAD = ['failed', 'read_error', 'interrupted'];
const PATH = '/dashboard?tab=backup';
const link = { label: 'Open Backup', path: PATH };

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
  archive_only: 'this archive is only kept',
  helper_missing: 'the Borg helper could not be started',
  helper_setup: 'the Borg helper is not set up correctly',
  repo_not_allowed: 'the archive location is not allowed by the server',
  source_not_allowed: 'a source folder is not allowed by the server'
};
const CONDITIONS = {
  missing: 'the archive folder is missing', not_mounted: 'the archive is not mounted', not_repo: 'it is not a Borg archive',
  empty: 'the archive is empty', locked: 'the archive is locked', unreadable: 'the archive could not be read',
  no_borg: 'Borg is not installed'
};

const runReason = run => {
  if (run.state === 'interrupted') return 'it stopped before the end';
  return RUN_REASONS[run.reason] || 'unknown reason';
};
const syncReason = sync => {
  if (sync.run_state === 'interrupted') return 'it stopped before the end';
  if (sync.run_state === 'read_error') return 'some files could not be read';
  const code = /^rsync_(\d+)$/.exec(sync.run_reason || '');
  if (code) return `rsync stopped with an error (code ${code[1]})`;
  return RUN_REASONS[sync.run_reason] || (sync.run_reason === 'target_missing' ? 'the copy folder on sbl01 is missing' : 'unknown reason');
};

const joined = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const cut = (text, length) => (text.length <= length ? text : `${text.slice(0, length - 1)}…`);

// The noon-to-noon window that ends on the day `offset` days before `from`.
function nightOf(from, offset) {
  const y = from.getFullYear();
  const m = from.getMonth();
  const d = from.getDate() - offset;
  const pad = n => String(n).padStart(2, '0');
  const day = new Date(y, m, d);
  return {
    label: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
    start: new Date(y, m, d - 1, 12),
    end: new Date(y, m, d, 12)
  };
}

const within = (times, start, end) => times.filter(t => t >= start && t < end);
const latest = times => times.reduce((a, b) => (a === null || b > a ? b : a), null);

// What one Borg did in the day [from, to).
function judgeBorg({ borg, status, seen, runs, open, from, to }) {
  const night = nightOf(from, 0);
  const good = runs.filter(r => RUN_OK.includes(r.state)).map(r => r.finished_at);
  const times = [...seen, ...good];
  const lastOk = latest(within(times, night.start, to));
  const bad = runs.filter(r => RUN_BAD.includes(r.state) && r.finished_at >= night.start && r.finished_at < to)
    .sort((a, b) => b.finished_at - a.finished_at)[0];
  const last = latest(times.filter(t => t < to));
  if (bad && (!lastOk || bad.finished_at > lastOk)) return { outcome: 'failed', why: runReason(bad), last };
  if (lastOk) return { outcome: 'finished', last };
  if (open && open.state === 'running' && open.started_at < to) return { outcome: 'running', last };
  const condition = status && status.data && status.data.condition;
  if (condition && condition !== 'ok') return { outcome: 'unrecorded', why: CONDITIONS[condition] || null, last };
  // Missed only if the archive was read after the night was over and showed none.
  if (last && status && status.goodAt && status.goodAt >= night.end) return { outcome: 'missed', last };
  return { outcome: 'unrecorded', last };
}

// One mark per night, oldest first: ✓ recorded, ✕ failed or none, – before any record.
function marksOf({ seen, runs, from, to }) {
  const times = [...seen, ...runs.filter(r => RUN_OK.includes(r.state)).map(r => r.finished_at)];
  const all = [...times, ...runs.map(r => r.finished_at)].filter(Boolean);
  const first = all.reduce((a, b) => (a === null || b < a ? b : a), null);
  return Array.from({ length: NIGHTS }, (_, i) => {
    const offset = NIGHTS - 1 - i;
    const night = nightOf(from, offset);
    // The reported day also counts what ran during it, after noon.
    if (within(times, night.start, offset === 0 ? to : night.end).length) return '✓';
    return !first || first >= night.end ? '–' : '✕';
  });
}

module.exports = function createDailyReport({ borgStore, shareStore, dates }) {
  return async function build({ from, to }) {
    const since = nightOf(from, NIGHTS - 1).start;
    const [borgs, seen, runs, open, folders] = await Promise.all([
      borgStore.listBorgs(), borgStore.seenSince(since), borgStore.finishedRuns(since, to),
      borgStore.runsOverview().then(r => r.open), shareStore.listSbl01()
    ]);

    const results = [];
    for (const borg of borgs.filter(b => b.mode === 'active')) {
      const status = await borgStore.getStatus(borg.id);
      // The saved read's newest archive counts too (a read made before this record began).
      const read = new Date((status && status.good && status.good.archives && status.good.archives.newest
        && status.good.archives.newest.time) || NaN);
      const records = {
        borg, from, to, status,
        seen: [...seen.filter(s => s.borg_id === borg.id).map(s => s.archive_time), ...(Number.isNaN(read.getTime()) ? [] : [read])],
        runs: runs.filter(r => r.borg_id === borg.id),
        open: open.find(r => r.borg_id === borg.id)
      };
      results.push({ name: borg.name, ...judgeBorg(records), marks: marksOf(records) });
    }
    const syncs = folders.filter(f => f.run_at && f.run_at >= from && f.run_at < to);
    const copied = syncs.filter(f => SYNC_OK.includes(f.run_state));
    const notCopied = syncs.filter(f => SYNC_BAD.includes(f.run_state));

    if (!results.length && !copied.length && !notCopied.length) {
      return { light: 'watch', sentence: 'No backup recorded.', links: [link] };
    }

    const named = outcome => results.filter(r => r.outcome === outcome).map(r => r.name);
    const parts = [];
    const say = (names, words) => { if (names.length) parts.push(words(joined(names))); };
    say(named('finished'), n => `${n} finished`);
    say(named('failed'), n => `${n} failed`);
    say(named('missed'), n => `${n} did not run`);
    say(named('running'), n => `${n} still running`);
    say(named('unrecorded'), n => `no backup recorded for ${n}`);
    if (copied.length || notCopied.length) {
      const words = [];
      if (copied.length) words.push(`${copied.length} finished`);
      if (notCopied.length) words.push(`${notCopied.length} failed`);
      parts.push(`copies of home folders to sbl01: ${words.join(', ')}`);
    }
    const text = parts.join('; ');
    const sentence = cut(`${text.charAt(0).toUpperCase()}${text.slice(1)}.`, 300);

    const lastText = r => (r.last ? ` (last one ${dates.formatDateTime(r.last)})` : '');
    const needs = [];
    for (const r of results) {
      if (r.outcome === 'failed') needs.push(`${r.name}: the backup failed: ${r.why}.`);
      else if (r.outcome === 'missed') needs.push(`${r.name}: the planned backup did not run${lastText(r)}.`);
      else if (r.outcome === 'unrecorded' && r.why) needs.push(`${r.name}: no backup recorded, ${r.why}${lastText(r)}.`);
    }
    for (const f of notCopied) needs.push(`Copy of ${f.folder_name} to sbl01 failed: ${syncReason(f)}.`);

    let light = 'ok';
    if (needs.length) light = 'problem';
    else if (named('unrecorded').length || named('running').length) light = 'watch';

    const report = { light, sentence, needs: needs.slice(0, 10).map(t => ({ text: cut(t, 300), link })), links: [link] };
    if (results.length) {
      // One row of marks for all, and one line of marks for each backup (at most 4, the worst first).
      const lights = Array.from({ length: NIGHTS }, (_, i) => {
        const marks = results.map(r => r.marks[i]);
        if (marks.includes('✕')) return 'problem';
        return marks.includes('–') ? 'watch' : 'ok';
      });
      report.graph = {
        type: 'nights', title: 'Backups, last 7 nights',
        labels: Array.from({ length: NIGHTS }, (_, i) => nightOf(from, NIGHTS - 1 - i).label), lights
      };
      const order = ['failed', 'missed', 'unrecorded', 'running', 'finished'];
      report.figures = [...results].sort((a, b) => order.indexOf(a.outcome) - order.indexOf(b.outcome)).slice(0, 4)
        .map(r => ({ label: r.name, value: r.marks.join(' ') }));
    }
    return report;
  };
};
