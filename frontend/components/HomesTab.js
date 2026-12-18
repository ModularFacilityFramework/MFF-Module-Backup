// The Home folders tab: the Linux homes (people's homes apart from the
// house-keeping folders), then what is on the file share, then the copy on the
// second storage server.
// It shows saved figures only; opening it counts nothing.
import React, { useCallback, useEffect, useState } from 'react';
import manifest from '../../module.manifest.json';
import { formatSize, formatCount, serverError } from './format';
import FileShareTable from './FileShareTable';
import MirrorTable from './MirrorTable';

const NO_ACCOUNT = 'no account';
const ownerOf = f => f.user_name || String(f.owner_uid);
const nameOf = f => (f.user_name ? f.human_name : NO_ACCOUNT);

// Raw values for sorting, never the formatted cell text.
const COLUMNS = {
  folder: f => f.folder_name,
  owner: { value: ownerOf, type: 'text' },
  name: nameOf,
  size: { value: f => f.size_bytes, type: 'number' },
  files: { value: f => f.file_count, type: 'number' },
  measured: { value: f => f.measured_at, type: 'date' }
};
const DEFAULT_SORT = { column: 'folder', direction: 'asc' };
const HEADERS = [
  ['folder', 'Folder'], ['owner', 'User name'], ['name', 'Name'],
  ['size', 'Size'], ['files', 'Files'], ['measured', 'Last measured']
];
const NUMBERS = ['size', 'files'];

const FOLDER_PROBLEMS = {
  unreadable: 'a part of it could not be read',
  too_deep: 'its folders are nested too deeply',
  other_disc: 'it is on another disc',
  gone: 'it was removed during the count'
};
const COUNT_PROBLEMS = {
  helper_setup: 'the counting helper on the server is not set up correctly',
  helper_missing: 'the counting helper on the server could not be started',
  other_base: "the counting helper's folder changed; click Update again",
  not_saved: 'the figures could not be saved'
};

const REFRESH_MS = 10000; // only while a count is running

function FolderTable({ coreApi, folders, tableKey, onMark }) {
  const { dates, useSortedRows } = coreApi;
  const { SortHeader, SearchBox } = coreApi.ui;
  const HelpTip = coreApi.ui.HelpTip;
  const search = coreApi.useSearchedRows(folders, { rememberAs: `${manifest.id}.homes.find.${tableKey}` });
  const table = useSortedRows(search.rows, COLUMNS, {
    rememberAs: `${manifest.id}.homes.${tableKey}`, defaultSort: DEFAULT_SORT
  });

  if (folders.length === 0) return <p className="mff-empty">None.</p>;
  return (
    <>
      <SearchBox search={search} placeholder="Search the folders" />
      <div className="mff-table-wrap">
        <table className="mff-table mff-table-compact">
          <thead>
            <tr>
              {HEADERS.map(([key, label]) => (
                <SortHeader key={key} table={table} column={key} label={label} className={NUMBERS.includes(key) ? 'mff-num' : undefined}>
                  <HelpTip module={manifest.id} tab="homes" tipKey={key}>{label}</HelpTip>
                </SortHeader>
              ))}
              {onMark && <th><HelpTip module={manifest.id} tab="homes" tipKey="housekeeping">House-keeping</HelpTip></th>}
            </tr>
          </thead>
          <tbody>
            {table.rows.map(f => (
              <tr key={f.id}>
                <td>{f.folder_name}</td>
                <td>{ownerOf(f)}</td>
                <td className={f.user_name ? undefined : 'mff-muted'}>{nameOf(f)}</td>
                <td className="mff-num">{formatSize(f.size_bytes)}</td>
                <td className="mff-num">{formatCount(f.file_count)}</td>
                <td>
                  {f.measured_at ? dates.formatDateTime(f.measured_at) : <span className="mff-muted">not yet</span>}
                  {f.count_problem && (
                    <div className="mff-warn-text">Last count failed: {FOLDER_PROBLEMS[f.count_problem] || 'unknown reason'}</div>
                  )}
                </td>
                {onMark && (
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${f.folder_name} is a house-keeping folder`}
                      checked={f.housekeeping}
                      onChange={e => onMark(f, e.target.checked)}
                    />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function countStatus(count, next, dates) {
  const nextText = next ? ` Next scheduled count: ${dates.formatDateTime(next)}.` : '';
  if (!count) return 'No count has run yet. Click Update to measure the folders.';
  if (count.state === 'running') {
    const done = count.folders_done + count.folders_failed;
    const progress = count.folders_total ? `${done} of ${count.folders_total} folders done` : 'starting';
    return `Counting now: ${progress}. Started ${dates.formatDateTime(count.started_at)}. A full count takes hours; ` +
      'each folder keeps its earlier size until its new one arrives.';
  }
  const started = dates.formatDateTime(count.started_at);
  if (count.state === 'busy') return `A count is already running on the server. Click Update again when it has finished.${nextText}`;
  if (count.state === 'done') {
    const failed = count.folders_failed ? ` ${count.folders_failed} could not be counted.` : '';
    return `Last count finished ${dates.formatDateTime(count.finished_at)}.${failed}${nextText}`;
  }
  const why = count.state === 'failed' ? `failed: ${COUNT_PROBLEMS[count.reason] || 'unknown reason'}` : 'stopped before the end';
  return `The count of ${started} ${why}. Each folder shows its last complete count.${nextText}`;
}

function HomesTab({ coreApi }) {
  const { api, dates } = coreApi;
  const access = coreApi.useModuleAccess(manifest.id);
  // Marking a folder is a Setup right: administrators and developers, unless granted to others.
  const mayUpdate = access.canWrite('homes');
  const mayMark = Boolean(access.pages && access.pages.includes('setup')) && access.canWrite('setup');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);

  const load = useCallback(() => api.get('/backup/homes')
    .then(res => { setData(res.data); setError(''); })
    .catch(err => setError(serverError(err))), [api]);
  useEffect(() => { load(); }, [load]);

  const running = Boolean(data && data.lastCount && data.lastCount.state === 'running');
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  // One click starts the count. Another count already running is not an error.
  async function update() {
    setAsking(true);
    try {
      await api.post('/backup/homes/update');
      setError('');
    } catch (err) {
      setError(serverError(err));
    }
    await load();
    setAsking(false);
  }

  async function mark(folder, housekeeping) {
    const show = value => setData(d => ({
      ...d, folders: d.folders.map(f => (f.id === folder.id ? { ...f, housekeeping: value } : f))
    }));
    show(housekeeping);
    try {
      await api.put(`/backup/homes/${folder.id}/housekeeping`, { housekeeping });
      setError('');
    } catch (err) {
      show(!housekeeping);
      setError(serverError(err));
    }
  }

  const HelpTip = coreApi.ui.HelpTip;
  const onMark = mayMark ? mark : null;
  let homes;
  if (!data) homes = error ? <p className="mff-error">{error}</p> : <p className="mff-loading">Loading...</p>;
  else if (!data.baseFolderSet) {
    homes = <p className="mff-empty">The home folders cannot be listed yet: the counting helper on the server is not set up.</p>;
  } else {
    homes = (
      <div>
        {error && <p className="mff-error">{error}</p>}
        {!data.listOk && <p className="mff-error">The base folder could not be read. This is the last list that was saved.</p>}
        <p>
          {mayUpdate && (
            <button type="button" className="mff-btn mff-btn-primary" disabled={running || asking} onClick={update}>
              {running ? 'Counting...' : 'Update'}
            </button>
          )}{' '}
          {mayUpdate && <HelpTip module={manifest.id} tab="homes" tipKey="update">Measure the sizes now</HelpTip>}
        </p>
        <p>{countStatus(data.lastCount, data.nextCount, dates)}</p>
        <p className="mff-note">
          Size is the disc space used, not the length of the files. A file with several names (hard links) is counted once.
        </p>
        <div className="mff-box-title">People&apos;s home folders</div>
        <FolderTable coreApi={coreApi} folders={data.folders.filter(f => !f.housekeeping)} tableKey="people" onMark={onMark} />
        <div className="mff-box-title">House-keeping folders</div>
        <FolderTable coreApi={coreApi} folders={data.folders.filter(f => f.housekeeping)} tableKey="housekeeping" onMark={onMark} />
      </div>
    );
  }

  return (
    <div>
      {homes}
      <FileShareTable coreApi={coreApi} />
      <MirrorTable coreApi={coreApi} mayAct={mayMark} />
    </div>
  );
}

export default HomesTab;
