// The Setup window of one Borg: where it comes from, where it goes, and how many
// archives are kept. The server only accepts source folders and archive
// locations from the list in the helper's own file, which this window shows.
// Unsaved changes are kept when the user leaves the page.
import React, { useEffect, useState } from 'react';
import manifest from '../../module.manifest.json';
import { serverError } from './format';

const COMPRESSIONS = ['lz4', 'zstd,3', 'zlib,6', 'lzma,6', 'none'];
// Every line shows without scrolling: one row for each line, one more, at least four.
const rowsFor = text => Math.max(4, text.split('\n').length + 1);
const lines = text => text.split('\n').map(l => l.trim()).filter(Boolean);

const START = {
  name: '', mode: 'active', sources: '', excludes: '', repo: '', compression: 'lz4', prefix: '', keepDaily: '7', keepWeekly: '4', keepMonthly: '6'
};
const fromBorg = b => (b ? {
  name: b.name, mode: b.mode, sources: b.sources.join('\n'), excludes: b.excludes.join('\n'), repo: b.repoPath, compression: b.compression,
  prefix: b.prefix, keepDaily: String(b.keepDaily), keepWeekly: String(b.keepWeekly), keepMonthly: String(b.keepMonthly)
} : START);
const isForm = f => f === null || (typeof f === 'object' && Object.keys(START).every(k => typeof f[k] === 'string'));

function BorgSetup({ coreApi, borg, onClose, onSaved }) {
  const { api, usePageState } = coreApi;
  const { HelpTip, Dialog } = coreApi.ui;
  // The text typed so far, kept when the user leaves the page and comes back.
  const [draft, setDraft] = usePageState(`${manifest.id}.borg.form`, null, isForm);
  const [allowed, setAllowed] = useState(null);
  const [allowedError, setAllowedError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get('/backup/borg/allowed').then(res => setAllowed(res.data)).catch(err => setAllowedError(serverError(err)));
  }, [api]);

  // A draft belongs to the Borg that was being edited when it was saved.
  const form = draft && draft.forId === (borg ? borg.id : null) ? draft : { ...fromBorg(borg), forId: borg ? borg.id : null };
  const set = part => setDraft({ ...form, ...part });
  const compressions = COMPRESSIONS.includes(form.compression) ? COMPRESSIONS : [...COMPRESSIONS, form.compression];
  const tip = (key, label) => <HelpTip module={manifest.id} tab="borg" tipKey={key}>{label}</HelpTip>;

  async function save() {
    setSaving(true);
    const body = {
      name: form.name, mode: form.mode, sources: lines(form.sources), excludes: lines(form.excludes), repo: form.repo.trim(),
      compression: form.compression, prefix: form.prefix.trim(),
      keepDaily: Number(form.keepDaily), keepWeekly: Number(form.keepWeekly), keepMonthly: Number(form.keepMonthly)
    };
    if ([form.keepDaily, form.keepWeekly, form.keepMonthly].some(v => v.trim() === '')) {
      setError('How many to keep must be whole numbers.');
      setSaving(false);
      return;
    }
    try {
      if (borg) await api.put(`/backup/borg/${borg.id}`, body);
      else await api.post('/backup/borg', body);
      setDraft(null);
      onSaved();
    } catch (err) {
      setError(serverError(err));
    } finally {
      setSaving(false);
    }
  }

  const close = () => { setDraft(null); onClose(); };

  const title = borg ? `Setup of ${borg.name}` : 'Add a Borg';
  const actions = (
    <>
      <button type="button" className="mff-btn mff-btn-primary" disabled={saving} onClick={save}>Save</button>
      <button type="button" className="mff-btn" onClick={close}>Cancel</button>
    </>
  );

  return (
    <Dialog title={title} onClose={close} actions={actions} width={900}>
      {error && <p className="mff-error">{error}</p>}
      {allowedError && <p className="mff-error">{allowedError}</p>}
      <div className="mff-form-grid">
        {tip('borg_name', 'Name')}
        <input type="text" className="mff-input mff-input-block" value={form.name} onChange={e => set({ name: e.target.value })} maxLength={100} />
        {tip('borg_mode', 'What it does')}
        <select className="mff-input mff-input-block" value={form.mode} onChange={e => set({ mode: e.target.value })}>
          <option value="active">Active: Run backs up and prunes</option>
          <option value="archive_only">Archive only: kept, never run or pruned</option>
        </select>
        {tip('borg_sources', 'Source folders')}
        <div>
          <textarea className="mff-input mff-input-block" rows={rowsFor(form.sources)} value={form.sources} onChange={e => set({ sources: e.target.value })} placeholder="One folder on each line" />
          {allowed && <div className="mff-muted">Allowed: {allowed.sourceRoots.join(', ')}</div>}
        </div>
        {tip('borg_excludes', 'Leave out')}
        <textarea className="mff-input mff-input-block" rows={rowsFor(form.excludes)} value={form.excludes} onChange={e => set({ excludes: e.target.value })} placeholder="One pattern on each line, for example /var/cache/*" />
        {tip('borg_repo', 'Archive location')}
        <div>
          <input type="text" className="mff-input mff-input-block" value={form.repo} onChange={e => set({ repo: e.target.value })} maxLength={500} />
          {allowed && <div className="mff-muted">Allowed: {allowed.repoRoots.join(', ')}. A run never makes a new archive: the folder must already be a Borg archive.</div>}
        </div>
        {tip('borg_compression', 'Compression')}
        <select className="mff-input mff-input-block" value={form.compression} onChange={e => set({ compression: e.target.value })}>
          {compressions.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        {tip('borg_prefix', 'Archive name starts with')}
        <input type="text" className="mff-input mff-input-block" value={form.prefix} onChange={e => set({ prefix: e.target.value })} maxLength={64} />
        {tip('borg_keep', 'Keep')}
        <div className="mff-toolbar">
          <label className="mff-check">daily <input type="number" className="mff-input" min="0" max="3650" value={form.keepDaily} onChange={e => set({ keepDaily: e.target.value })} /></label>
          <label className="mff-check">weekly <input type="number" className="mff-input" min="0" max="3650" value={form.keepWeekly} onChange={e => set({ keepWeekly: e.target.value })} /></label>
          <label className="mff-check">monthly <input type="number" className="mff-input" min="0" max="3650" value={form.keepMonthly} onChange={e => set({ keepMonthly: e.target.value })} /></label>
        </div>
      </div>
    </Dialog>
  );
}

export default BorgSetup;
