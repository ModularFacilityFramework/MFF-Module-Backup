// What is on the file share, measured by file length. It
// shows saved figures only; opening it counts nothing.
import React, { useCallback, useEffect, useState } from 'react';
import manifest from '../../module.manifest.json';
import { formatSize, formatCount, serverError } from './format';

const GROUPS = { os_backup: 'os_backup', top: 'top folder' };
const groupOf = i => i.group_name || GROUPS[i.kind] || '';
const folderOf = i => i.folder_name || '(loose files)';

// Raw values for sorting, never the formatted cell text.
const COLUMNS = {
  group: groupOf,
  folder: folderOf,
  user: i => i.user_name,
  name: i => i.human_name,
  size: { value: i => i.size_bytes, type: 'number' },
  files: { value: i => i.file_count, type: 'number' },
  measured: { value: i => i.measured_at, type: 'date' }
};
const DEFAULT_SORT = { column: 'group', direction: 'asc' };
const HEADERS = [
  ['group', 'Group'], ['folder', 'Folder'], ['user', 'User name'], ['name', 'Name'],
  ['size', 'Size (file length)'], ['files', 'Files'], ['measured', 'Last measured']
];
const NUMBERS = ['size', 'files'];

const FOLDER_PROBLEMS = {
  unreadable: 'a part of it could not be read',
  gone: 'it was removed during the count',
  helper_missing: 'the counting program could not be started'
};
const COUNT_PROBLEMS = {
  not_mounted: 'the share was not mounted on the server',
  list_failed: 'the list of folders could not be read'
};

const REFRESH_MS = 30000; // only while a count is running

function countStatus(count, next, dates) {
  const nextText = next ? ` Next count: ${dates.formatDateTime(next)}.` : ' No count is scheduled.';
  if (!count) return `Not counted yet.${nextText}`;
  if (count.state === 'running') {
    return count.folders_total
      ? `Counting now: ${count.folders_done + count.folders_failed} of ${count.folders_total} folders done.`
      : 'Counting now.';
  }
  if (count.state === 'done') {
    const failed = count.folders_failed ? ` ${count.folders_failed} could not be counted.` : '';
    return `Last count finished ${dates.formatDateTime(count.finished_at)}.${failed}${nextText}`;
  }
  const why = count.state === 'failed' ? `failed: ${COUNT_PROBLEMS[count.reason] || 'unknown reason'}` : 'stopped before the end';
  return `The count of ${dates.formatDateTime(count.started_at)} ${why}. Each folder shows its last complete count.${nextText}`;
}

function FileShareTable({ coreApi }) {
  const { api, dates, useSortedRows } = coreApi;
  const { SortHeader, SearchBox } = coreApi.ui;
  const HelpTip = coreApi.ui.HelpTip;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const search = coreApi.useSearchedRows(data ? data.items : [], { rememberAs: `${manifest.id}.homes.find.fileshare` });
  const table = useSortedRows(search.rows, COLUMNS, {
    rememberAs: `${manifest.id}.homes.fileshare`, defaultSort: DEFAULT_SORT
  });

  const load = useCallback(() => api.get('/backup/fileshare')
    .then(res => { setData(res.data); setError(''); })
    .catch(err => setError(serverError(err))), [api]);
  useEffect(() => { load(); }, [load]);

  const running = Boolean(data && data.lastCount && data.lastCount.state === 'running');
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  // The heading carries the name of the folder chosen in Setup.
  const heading = <div className="mff-box-title">{data && data.name ? `File share: ${data.name}` : 'File share'}</div>;
  if (!data) {
    return <div>{heading}{error ? <p className="mff-error">{error}</p> : <p className="mff-loading">Loading...</p>}</div>;
  }
  if (!data.baseFolderSet) {
    return <div>{heading}<p className="mff-empty">The folder of the file share is not set. An administrator chooses it on the Setup tab.</p></div>;
  }

  return (
    <div>
      {heading}
      {error && <p className="mff-error">{error}</p>}
      {!data.mounted && <p className="mff-error">The file share is not mounted on the server at the moment. These are the last figures that were saved.</p>}
      {data.mounted && !data.listOk && <p className="mff-error">The file share could not be read. This is the last list that was saved.</p>}
      <p>{countStatus(data.lastCount, data.nextCount, dates)}</p>
      <p className="mff-note">
        Size is the length of the files, not the disc space used: a network share does not report that reliably.
        The share belongs to the University; the space left on it is theirs and is not shown here.
      </p>
      {data.items.length === 0 ? <p className="mff-empty">None.</p> : (
        <>
          <SearchBox search={search} placeholder="Search the file share folders" />
          <div className="mff-table-wrap">
            <table className="mff-table mff-table-compact">
              <thead>
                <tr>
                  {HEADERS.map(([key, label]) => (
                    <SortHeader key={key} table={table} column={key} label={label} className={NUMBERS.includes(key) ? 'mff-num' : undefined}>
                      <HelpTip module={manifest.id} tab="homes" tipKey={`fileshare_${key}`}>{label}</HelpTip>
                    </SortHeader>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map(i => (
                  <tr key={i.id}>
                    <td>{groupOf(i)}</td>
                    <td className={i.folder_name ? undefined : 'mff-muted'}>{folderOf(i)}</td>
                    <td>{i.user_name}</td>
                    <td>{i.human_name}</td>
                    <td className="mff-num">{formatSize(i.size_bytes)}</td>
                    <td className="mff-num">{formatCount(i.file_count)}</td>
                    <td>
                      {i.measured_at ? dates.formatDateTime(i.measured_at) : <span className="mff-muted">not yet</span>}
                      {i.count_problem && (
                        <div className="mff-warn-text">Last count failed: {FOLDER_PROBLEMS[i.count_problem] || 'unknown reason'}. The figures are from an earlier count.</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export default FileShareTable;
