// The Borg tab: one card for each Borg archive. It shows the last saved read of
// the archive with its date; opening the tab reads nothing from the archives.
// Run makes a new archive and prunes the old ones, in the background, one Borg
// at a time; the server keeps the queue.
import React, { useCallback, useEffect, useState } from 'react';
import manifest from '../../module.manifest.json';
import { formatSize, formatCount, serverError } from './format';
import BorgSetup from './BorgSetup';
import {
  STATES, RUN_STATES, REASONS, READ_ERRORS, ageText, freeText, sizeText, progressText
} from './borgWords';

const REFRESH_MS = 30000;
const BUSY_REFRESH_MS = 3000;
const TONES = { error: 'mff-chip mff-chip-danger', warning: 'mff-chip mff-chip-warn', info: 'mff-chip mff-chip-info' };

function lockText(status, dates) {
  const owners = status && status.locks ? status.locks.exclusive : [];
  if (!owners.length) return 'Locked';
  const o = owners[0];
  const who = [o.host ? `on ${o.host}` : null, o.pid ? `process ${o.pid}` : null].filter(Boolean).join(', ');
  const since = o.since ? ` since ${dates.formatDateTime(o.since)} (${ageText(o.since).replace(' ago', '')})` : '';
  return `Locked${who ? ` by ${who}` : ''}${since}. Nothing breaks the lock from here`;
}

function Card({ borg, coreApi, mayChange, onRun, onCancel, onSetup, logOpen, toggleLog }) {
  const { dates } = coreApi;
  const { HelpTip, LogViewer } = coreApi.ui;
  const tip = (key, label) => <HelpTip module={manifest.id} tab="borg" tipKey={key}>{label}</HelpTip>;
  const s = borg.status;
  const word = STATES[borg.state] || { text: borg.state };
  let stateText = word.text;
  if (borg.state === 'locked') stateText = lockText(s, dates);
  if (borg.state === 'waiting') stateText = `Waiting, number ${borg.open.position} in the queue`;
  if (borg.state === 'running') stateText = progressText(borg.open);
  const run = borg.lastRun;
  const newest = s && s.archives ? s.archives.newest : null;
  const readText = borg.readAt ? dates.formatDateTime(borg.readAt) : 'not yet';
  const logText = borg.open ? borg.open.log : (run ? run.log : '');
  const archiveOnly = borg.mode === 'archive_only';

  return (
    <div className="mff-box">
      <div className="mff-box-head">
        <span className="mff-box-title">{borg.name}</span>
        {archiveOnly && <span className="mff-chip mff-chip-outline">Archive only</span>}
        <span className={TONES[word.tone]}>{stateText}</span>
        <span className="mff-spacer" />
        <span className="mff-toolbar">
          {mayChange && !archiveOnly && !borg.open && <button type="button" className="mff-btn mff-btn-primary" onClick={() => onRun(borg)}>Run</button>}
          {mayChange && borg.open && <button type="button" className="mff-btn" onClick={() => onCancel(borg)}>Cancel</button>}
          {archiveOnly && <span className="mff-muted">Archive only, {borg.name} is retired</span>}
          {mayChange && <button type="button" className="mff-btn" onClick={() => onSetup(borg)}>Setup</button>}
        </span>
      </div>

      {borg.readError && (
        <p className="mff-warning">
          The last try to read this archive ({dates.formatDateTime(borg.readErrorAt)}) failed: {READ_ERRORS[borg.readError] || 'unknown reason'}.
          The figures below are from the read of {readText}.
        </p>
      )}
      <dl className="mff-facts">
        <dt>{tip('borg_last_backup', 'Last backup')}</dt>
        <dd>
          {newest && newest.time ? `${dates.formatDateTime(newest.time)} (${ageText(newest.time)})` : (s && s.archives ? 'No archive yet' : 'Not known')}
          {run && (
            <div className={run.state === 'done' ? 'mff-muted' : 'mff-warn-text'}>
              Last run from here: {RUN_STATES[run.state] || run.state}
              {run.reason ? `: ${REASONS[run.reason] || run.reason}` : ''}
              {run.finishedAt ? `, ${dates.formatDateTime(run.finishedAt)}` : ''}
            </div>
          )}
        </dd>
        <dt>{tip('borg_sources', 'Folders backed up')}</dt>
        <dd>{borg.sources.map(folder => <div key={folder} className="mff-mono">{folder}</div>)}</dd>
        {borg.excludes.length > 0 && <dt>{tip('borg_excludes', 'Left out')}</dt>}
        {borg.excludes.length > 0 && <dd>{borg.excludes.map(pattern => <div key={pattern} className="mff-mono">{pattern}</div>)}</dd>}
        <dt>{tip('borg_repo', 'Archive location')}</dt>
        <dd className="mff-mono">{borg.repoPath}</dd>
        <dt>{tip('borg_archives', 'Archives')}</dt>
        <dd>
          {s && s.archives ? (
            <>
              {formatCount(s.archives.count)}
              {s.archives.newest && <div className="mff-muted">Newest: {s.archives.newest.name}{s.archives.newest.time ? `, ${dates.formatDateTime(s.archives.newest.time)}` : ''}</div>}
              {s.archives.oldest && <div className="mff-muted">Oldest: {s.archives.oldest.name}{s.archives.oldest.time ? `, ${dates.formatDateTime(s.archives.oldest.time)}` : ''}</div>}
              {s.partial > 0 && <div className="mff-warn-text">{s.partial} unfinished archive{s.partial === 1 ? '' : 's'} (checkpoint) from a run that was stopped</div>}
            </>
          ) : <span className="mff-muted">Not known</span>}
        </dd>
        <dt>{tip('borg_size', 'Stored')}</dt>
        <dd>
          {s && s.stored ? sizeText(s) : <span className="mff-muted">Not known</span>}
          {run && run.files !== null && run.files !== undefined && <div className="mff-muted">Files in the last run from here: {formatCount(run.files)}, {formatSize(run.original)} before compression, {formatSize(run.dedup)} new</div>}
          {!(run && run.files !== null && run.files !== undefined) && <div className="mff-muted">Number of files: not known until a run from here</div>}
        </dd>
        <dt>{tip('borg_free', 'Free space')}</dt>
        <dd>{s ? freeText(s) : <span className="mff-muted">Not known</span>}</dd>
        <dt>{tip('borg_check', 'Last check')}</dt>
        <dd className="mff-muted">None recorded</dd>
        <dt>{tip('borg_read', 'Read')}</dt>
        <dd className="mff-muted">
          {readText}{s && s.borgVersion ? `, ${s.borgVersion}` : ''}
        </dd>
      </dl>
      {borg.lastGood && (
        <p className="mff-note">
          Last time it could be read ({dates.formatDateTime(borg.lastGood.at)}): {borg.lastGood.archives ? `${formatCount(borg.lastGood.archives.count)} archives` : 'no list'}
          {borg.lastGood.archives && borg.lastGood.archives.newest && borg.lastGood.archives.newest.time ? `, newest ${dates.formatDateTime(borg.lastGood.archives.newest.time)}` : ''}.
        </p>
      )}
      {mayChange && logText && (
        <div>
          <button type="button" className="mff-btn mff-btn-link" onClick={() => toggleLog(borg.id)}>{logOpen ? 'Hide the log' : (borg.open ? 'Show the log' : 'Show the log of the last run')}</button>
          {logOpen && <LogViewer text={logText} label={`Log of ${borg.name}`} />}
        </div>
      )}
    </div>
  );
}

function BorgTab({ coreApi }) {
  const { api, useModuleAccess, usePageState } = coreApi;
  const access = useModuleAccess(manifest.id);
  const mayChange = access.canWrite('borg');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [logs, setLogs] = usePageState(`${manifest.id}.borg.logs`, [], Array.isArray);
  const [draft, setDraft, clearDraft] = usePageState(`${manifest.id}.borg.draft`, null, d => d === null || (typeof d === 'object' && !Array.isArray(d)));

  const load = useCallback(() => api.get('/backup/borg')
    .then(res => { setData(res.data); setError(''); })
    .catch(err => setError(serverError(err))), [api]);
  useEffect(() => { load(); }, [load]);

  const busy = Boolean(data && data.borgs.some(b => b.open));
  useEffect(() => {
    const timer = setInterval(load, busy ? BUSY_REFRESH_MS : REFRESH_MS);
    return () => clearInterval(timer);
  }, [busy, load]);

  async function act(path, borg) {
    try {
      await api.post(path, { id: borg.id });
      setError('');
    } catch (err) {
      setError(serverError(err));
    }
    load();
  }
  const toggleLog = id => setLogs(logs.includes(id) ? logs.filter(x => x !== id) : [...logs, id]);

  if (!data) return error ? <p className="mff-error">{error}</p> : <p className="mff-loading">Loading...</p>;
  // A saved draft for a Borg that is gone is dropped without an error.
  const editing = draft && (draft.id === null || data.borgs.some(b => b.id === draft.id)) ? draft : null;

  return (
    <div>
      {error && <p className="mff-error">{error}</p>}
      <p className="mff-note">
        Each card shows the last saved read of one Borg archive and when it was read. Run makes a new archive from the source folders, then removes
        the old ones the keep rules no longer need. One Borg runs at a time; the others wait.
      </p>
      {mayChange && <p><button type="button" className="mff-btn mff-btn-primary" onClick={() => setDraft({ id: null })}>Add a Borg</button></p>}
      {data.borgs.length === 0 && <p className="mff-empty">No Borg is set up yet.{mayChange ? ' Add one with the button above.' : ''}</p>}
      {data.borgs.map(b => (
        <Card
          key={b.id} borg={b} coreApi={coreApi} mayChange={mayChange}
          onRun={borg => act('/backup/borg/run', borg)} onCancel={borg => act('/backup/borg/cancel', borg)}
          onSetup={borg => setDraft({ id: borg.id })} logOpen={logs.includes(b.id)} toggleLog={toggleLog}
        />
      ))}
      {editing && mayChange && (
        <BorgSetup
          coreApi={coreApi} borg={editing.id === null ? null : data.borgs.find(b => b.id === editing.id)}
          onClose={clearDraft} onSaved={() => { clearDraft(); load(); }}
        />
      )}
    </div>
  );
}

export default BorgTab;
