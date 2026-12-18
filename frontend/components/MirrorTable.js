// The copy of the Linux home folders on the second storage server, with a Sync button for each home.
// It shows saved figures only; opening it measures nothing. One sync runs at a
// time; the others wait in the queue, which the server keeps.
import React, { useCallback, useEffect, useState } from 'react';
import manifest from '../../module.manifest.json';
import { formatSize, formatCount, serverError } from './format';

const REASONS = {
  source_missing: 'the folder is not on the Linux homes any more',
  source_empty: 'the Linux home is empty, so nothing was changed on the second server',
  source_unreadable: 'the Linux home could not be read, so nothing was changed on the second server',
  source_not_folder: 'it is not a folder on the Linux homes',
  not_mounted: 'the second storage server is not mounted',
  target_missing: 'the copy folder on the second server is missing',
  target_outside: 'the copy folder is not inside the second server',
  target_unreadable: 'the copy on the second server could not be read',
  target_not_folder: 'on the second server this name is a file or a link, not a folder',
  case_conflict: 'the second server has a name that differs only in upper and lower case',
  name_not_storable: 'the second server cannot store this folder name',
  bad_name: 'this is not a valid folder name',
  busy: 'another sync was already running on the server',
  helper_setup: 'the sync program on the server is not set up correctly',
  helper_missing: 'the sync program on the server could not be started',
  other_base: 'the sync program on the server is set to other folders than this page',
  not_saved: 'the result could not be saved'
};
const COUNT_PROBLEMS = {
  not_mounted: 'the second storage server was not mounted',
  list_failed: 'the list of folders could not be read'
};
const FOLDER_PROBLEMS = {
  unreadable: 'a part of it could not be read',
  gone: 'it was removed during the count',
  helper_missing: 'the counting program could not be started'
};

const reasonText = reason => {
  const code = /^rsync_(\d+)$/.exec(reason || '');
  if (code) return `rsync stopped with an error (code ${code[1]})`;
  return REASONS[reason] || 'unknown reason';
};

// { text, tone } for the State column. tone: 'error', 'warning' or undefined.
function stateOf(row) {
  if (row.queue && row.queue.state === 'running') {
    const q = row.queue;
    const parts = [];
    if (q.percent !== null && q.percent !== undefined) parts.push(`${q.percent}%`);
    if (q.bytes !== null && q.bytes !== undefined) parts.push(`${formatSize(q.bytes)} so far`);
    if (q.files) parts.push(`${formatCount(q.files)} files copied`);
    return { text: `Running${parts.length ? `: ${parts.join(', ')}` : ''}` };
  }
  if (row.queue) return { text: `Waiting, number ${row.queue.position} in the queue` };
  if (row.kind === 'conflict') {
    return { text: `Not synced: ${row.conflictWith.map(n => `"${n}"`).join(', ')} has the same name apart from upper and lower case`, tone: 'error' };
  }
  if (row.kind === 'only_target') return { text: 'Not on Linux homes' };
  const run = row.run;
  if (!run) return { text: row.onTarget ? 'Never synced from here' : 'Not synced yet' };
  switch (run.state) {
    case 'done': return { text: 'Done' };
    case 'done_notcopied':
      return { text: `Done, ${formatCount(run.notCopied)} file${run.notCopied === 1 ? '' : 's'} not copied`, tone: 'warning', hint: 'The second server cannot store these names. They are listed in the staff log.' };
    case 'read_error':
      return {
        text: `Some files on the Linux home could not be read${run.deletesSkipped ? '; nothing was deleted from the second server this time' : ''}`,
        tone: 'warning', hint: 'rsync skips its deletes after a read error. The names are in the staff log.'
      };
    case 'failed': return { text: `Failed: ${reasonText(run.reason)}`, tone: 'error' };
    case 'cancelled': return { text: 'Cancelled', tone: 'warning' };
    default: return { text: 'Stopped before the end', tone: 'warning' };
  }
}

const COLUMNS = {
  folder: r => r.folder,
  name: r => r.humanName,
  source: { value: r => r.sourceBytes, type: 'number' },
  target: { value: r => r.targetBytes, type: 'number' },
  synced: { value: r => r.lastSyncAt, type: 'date' },
  state: r => stateOf(r).text
};
const DEFAULT_SORT = { column: 'folder', direction: 'asc' };
const HEADERS = [
  ['folder', 'Folder'], ['name', 'Name'], ['source', 'Size on Linux homes (disc space)'],
  ['target', 'Size on the second server (file length)'], ['synced', 'Last successful sync'], ['state', 'State']
];
const NUMBERS = ['source', 'target'];

const REFRESH_MS = 30000;
const BUSY_REFRESH_MS = 3000; // while something waits or runs

function countStatus(count, next, dates) {
  const nextText = next ? ` Next count of sizes: ${dates.formatDateTime(next)}.` : ' No count of sizes is scheduled.';
  if (!count) return `Sizes on the second server not measured yet.${nextText}`;
  if (count.state === 'running') {
    return count.folders_total
      ? `Measuring sizes on the second server: ${count.folders_done + count.folders_failed} of ${count.folders_total} folders done.`
      : 'Measuring sizes on the second server.';
  }
  if (count.state === 'done') {
    const failed = count.folders_failed ? ` ${count.folders_failed} could not be measured.` : '';
    return `Sizes on the second server last measured ${dates.formatDateTime(count.finished_at)}.${failed}${nextText}`;
  }
  const why = count.state === 'failed' ? `failed: ${COUNT_PROBLEMS[count.reason] || 'unknown reason'}` : 'stopped before the end';
  return `The measuring of ${dates.formatDateTime(count.started_at)} ${why}. Each folder shows its last complete measuring.${nextText}`;
}

function MirrorTable({ coreApi, mayAct }) {
  const { api, dates, useSortedRows } = coreApi;
  const { SortHeader, SearchBox } = coreApi.ui;
  const HelpTip = coreApi.ui.HelpTip;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const search = coreApi.useSearchedRows(data ? data.rows : [], { rememberAs: `${manifest.id}.homes.find.mirror` });
  const table = useSortedRows(search.rows, COLUMNS, {
    rememberAs: `${manifest.id}.homes.mirror`, defaultSort: DEFAULT_SORT
  });

  const load = useCallback(() => api.get('/backup/mirror')
    .then(res => { setData(res.data); setError(''); })
    .catch(err => setError(serverError(err))), [api]);
  useEffect(() => { load(); }, [load]);

  const busy = Boolean(data && (data.queued > 0 || data.rows.some(r => r.queue)));
  const counting = Boolean(data && data.lastCount && data.lastCount.state === 'running');
  useEffect(() => {
    if (!busy && !counting) return undefined;
    const timer = setInterval(load, busy ? BUSY_REFRESH_MS : REFRESH_MS);
    return () => clearInterval(timer);
  }, [busy, counting, load]);

  async function sync(row) {
    // The one confirmation: what the sync deletes cannot be got back.
    const sure = window.confirm(
      `Sync "${row.folder}" to the second storage server?\n\nFiles that are gone from the Linux home folder will be permanently deleted from the copy on the second storage server. This cannot be undone.`
    );
    if (!sure) return;
    try {
      await api.post('/backup/mirror/sync', { folder: row.folder });
      setError('');
    } catch (err) {
      setError(serverError(err));
    }
    load();
  }

  async function cancel(row) {
    try {
      await api.post('/backup/mirror/cancel', { folder: row.folder });
      setError('');
    } catch (err) {
      setError(serverError(err));
    }
    load();
  }

  // The heading carries the name of the folder chosen in Setup.
  const heading = <div className="mff-box-title">{data && data.name ? `${data.name}: copy of the Linux home folders` : 'Copy of the Linux home folders on the second storage server'}</div>;
  if (!data) {
    return <div>{heading}{error ? <p className="mff-error">{error}</p> : <p className="mff-loading">Loading...</p>}</div>;
  }
  if (!data.configured) {
    return <div>{heading}<p className="mff-empty">The Linux homes folder and the folders of the second storage server are not all set. An administrator chooses them on the Setup tab.</p></div>;
  }

  return (
    <div>
      {heading}
      {error && <p className="mff-error">{error}</p>}
      {!data.mounted && <p className="mff-error">The second storage server is not mounted on this server at the moment. These are the last figures that were saved, and nothing can be synced.</p>}
      {data.mounted && !data.listOk && <p className="mff-error">The copy on the second server could not be read. This is the last list that was saved.</p>}
      <p>{countStatus(data.lastCount, data.nextCount, dates)}</p>
      <p className="mff-note">
        A sync copies new and changed files to the second server and deletes from the copy what is gone from the Linux home. It takes one folder at a
        time, over a slow network; the others wait in the queue.
      </p>
      {data.rows.length === 0 ? <p className="mff-empty">None.</p> : (
        <>
          <SearchBox search={search} placeholder="Search the folders on the second server" />
          <div className="mff-table-wrap">
            <table className="mff-table mff-table-compact">
              <thead>
                <tr>
                  {HEADERS.map(([key, label]) => (
                    <SortHeader key={key} table={table} column={key} label={label} className={NUMBERS.includes(key) ? 'mff-num' : undefined}>
                      <HelpTip module={manifest.id} tab="homes" tipKey={`mirror_${key}`}>{label}</HelpTip>
                    </SortHeader>
                  ))}
                  {mayAct && <th><HelpTip module={manifest.id} tab="homes" tipKey="mirror_sync">Sync</HelpTip></th>}
                </tr>
              </thead>
              <tbody>
                {table.rows.map(r => {
                  const state = stateOf(r);
                  const toneClass = { error: 'mff-danger-text', warning: 'mff-warn-text' }[state.tone];
                  return (
                    <tr key={r.folder}>
                      <td>{r.folder}</td>
                      <td className={r.humanName ? undefined : 'mff-muted'}>{r.humanName}</td>
                      <td className="mff-num">{formatSize(r.sourceBytes)}</td>
                      <td className="mff-num">
                        {r.onTarget ? formatSize(r.targetBytes) : ''}
                        {r.onTarget && r.targetBytes === null && <span className="mff-muted">not yet</span>}
                        {r.targetMeasuredAt && <div className="mff-muted">{dates.formatDateTime(r.targetMeasuredAt)}</div>}
                        {r.countProblem && <div className="mff-warn-text">Last count failed: {FOLDER_PROBLEMS[r.countProblem] || 'unknown reason'}</div>}
                      </td>
                      <td>{r.lastSyncAt ? dates.formatDateTime(r.lastSyncAt) : <span className="mff-muted">never</span>}</td>
                      <td title={state.hint}>
                        <span className={toneClass}>{state.text}</span>
                        {r.run && !r.queue && r.run.at && r.kind === 'home' && <div className="mff-muted">{dates.formatDateTime(r.run.at)}</div>}
                      </td>
                      {mayAct && (
                        <td>
                          {r.queue && <button type="button" className="mff-btn mff-btn-small" onClick={() => cancel(r)}>Cancel</button>}
                          {!r.queue && r.kind === 'home' && (
                            <button type="button" className="mff-btn mff-btn-primary mff-btn-small" disabled={!data.mounted} onClick={() => sync(r)}>Sync</button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export default MirrorTable;
