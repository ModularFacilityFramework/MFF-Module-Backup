// The Setup window of one Borg: where it comes from, where it goes, and how many
// archives are kept. The server only accepts source folders and archive
// locations from the list in the helper's own file, which this window shows.
// Unsaved changes are kept when the user leaves the page.
import React, { useEffect, useState } from 'react';
import styles from '../styles/Backup.module.css';
import manifest from '../../module.manifest.json';
import { serverError } from './format';

const COMPRESSIONS = ['lz4', 'zstd,3', 'zlib,6', 'lzma,6', 'none'];
const NoHelpTip = ({ children }) => children || null;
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
  const HelpTip = coreApi.ui.HelpTip || NoHelpTip;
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

  return (
    <div className={styles.overlay}>
      <div className={styles.popin} role="dialog" aria-label={borg ? `Setup of ${borg.name}` : 'Add a Borg'}>
        <div className={styles.section}>{borg ? `Setup of ${borg.name}` : 'Add a Borg'}</div>
        {error && <p className={styles.error}>{error}</p>}
        {allowedError && <p className={styles.error}>{allowedError}</p>}
        <div className={styles.form}>
          {tip('borg_name', 'Name')}
          <input type="text" value={form.name} onChange={e => set({ name: e.target.value })} maxLength={100} />
          {tip('borg_mode', 'What it does')}
          <select value={form.mode} onChange={e => set({ mode: e.target.value })}>
            <option value="active">Active: Run backs up and prunes</option>
            <option value="archive_only">Archive only: kept, never run or pruned</option>
          </select>
          {tip('borg_sources', 'Source folders')}
          <div>
            <textarea rows={3} value={form.sources} onChange={e => set({ sources: e.target.value })} placeholder="One folder on each line" />
            {allowed && <div className={styles.muted}>Allowed: {allowed.sourceRoots.join(', ')}</div>}
          </div>
          {tip('borg_excludes', 'Leave out')}
          <textarea rows={3} value={form.excludes} onChange={e => set({ excludes: e.target.value })} placeholder="One pattern on each line, for example /var/cache/*" />
          {tip('borg_repo', 'Archive location')}
          <div>
            <input type="text" value={form.repo} onChange={e => set({ repo: e.target.value })} maxLength={500} />
            {allowed && <div className={styles.muted}>Allowed: {allowed.repoRoots.join(', ')}. A run never makes a new archive: the folder must already be a Borg archive.</div>}
          </div>
          {tip('borg_compression', 'Compression')}
          <select value={form.compression} onChange={e => set({ compression: e.target.value })}>
            {compressions.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          {tip('borg_prefix', 'Archive name starts with')}
          <input type="text" value={form.prefix} onChange={e => set({ prefix: e.target.value })} maxLength={64} />
          {tip('borg_keep', 'Keep')}
          <div className={styles.keeps}>
            <label>daily <input type="number" min="0" max="3650" value={form.keepDaily} onChange={e => set({ keepDaily: e.target.value })} /></label>
            <label>weekly <input type="number" min="0" max="3650" value={form.keepWeekly} onChange={e => set({ keepWeekly: e.target.value })} /></label>
            <label>monthly <input type="number" min="0" max="3650" value={form.keepMonthly} onChange={e => set({ keepMonthly: e.target.value })} /></label>
          </div>
        </div>
        <button type="button" className={styles.primary} disabled={saving} onClick={save}>Save</button>
        <button type="button" className={styles.secondary} onClick={close}>Cancel</button>
      </div>
    </div>
  );
}

export default BorgSetup;
