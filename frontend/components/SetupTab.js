// The Setup tab: which folder holds the home folders, and when they are counted;
// then the two shares (SharesSetup).
import React, { useEffect, useState } from 'react';
import styles from '../styles/Backup.module.css';
import manifest from '../../module.manifest.json';
import { serverError } from './format';
import SharesSetup from './SharesSetup';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const twoDigits = n => String(n).padStart(2, '0');
const HOURS = Array.from({ length: 24 }, (_, i) => twoDigits(i));
const MINUTES = Array.from({ length: 12 }, (_, i) => twoDigits(i * 5));

const isDraft = d => d === null || (typeof d === 'object' && typeof d.baseFolder === 'string' &&
  Array.isArray(d.days) && typeof d.time === 'string');

const NoHelpTip = ({ children }) => children || null;

function SetupTab({ coreApi }) {
  const { api, usePageState } = coreApi;
  const { ServerFolderPicker } = coreApi.ui;
  const HelpTip = coreApi.ui.HelpTip || NoHelpTip;
  const { canWrite } = coreApi.useModuleAccess(manifest.id);
  const mayWrite = canWrite ? canWrite('setup') : true; // older core: no canWrite
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Changes not saved yet are kept when the user leaves the page.
  const [draft, setDraft, clearDraft] = usePageState(`${manifest.id}.setup.draft`, null, isDraft);
  const [choosing, setChoosing] = usePageState(`${manifest.id}.setup.choosing`, false, [true, false]);

  useEffect(() => {
    api.get('/backup/setup').then(res => setSaved(res.data)).catch(err => setError(serverError(err)));
  }, [api]);

  if (!saved) return error ? <p className={styles.error}>{error}</p> : <p className={styles.loading}>Loading...</p>;

  const form = draft || saved;
  const change = part => {
    const next = { ...form, ...part };
    const same = next.baseFolder === saved.baseFolder && next.time === saved.time && next.days.join() === saved.days.join();
    if (same) clearDraft();
    else setDraft(next);
  };
  const [hour, minute] = form.time.split(':');

  async function save() {
    setSaving(true);
    try {
      const res = await api.put('/backup/setup', form);
      setSaved(res.data);
      clearDraft();
      setError('');
    } catch (err) {
      setError(serverError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      {error && <p className={styles.error}>{error}</p>}
      <div className={styles.form}>
        <HelpTip module={manifest.id} tab="setup" tipKey="base_folder">Base folder</HelpTip>
        <div>
          {form.baseFolder || <span className={styles.muted}>not set</span>}
          {saved.baseFromServer && <span className={styles.muted}> (set on the server)</span>}
          {mayWrite && !saved.baseFromServer && <button type="button" className={styles.secondary} onClick={() => setChoosing(true)}>Choose...</button>}
        </div>

        <HelpTip module={manifest.id} tab="setup" tipKey="count_days">Count on</HelpTip>
        <div className={styles.days}>
          {DAYS.map((day, i) => (
            <label key={day}>
              <input
                type="checkbox"
                disabled={!mayWrite}
                checked={form.days.includes(i + 1)}
                onChange={e => change({
                  days: e.target.checked ? [...form.days, i + 1].sort() : form.days.filter(d => d !== i + 1)
                })}
              /> {day}
            </label>
          ))}
        </div>

        <HelpTip module={manifest.id} tab="setup" tipKey="count_time">At</HelpTip>
        <div>
          <select aria-label="Hour" disabled={!mayWrite} value={hour} onChange={e => change({ time: `${e.target.value}:${minute}` })}>
            {HOURS.map(h => <option key={h}>{h}</option>)}
          </select>
          {' : '}
          <select aria-label="Minutes" disabled={!mayWrite} value={minute} onChange={e => change({ time: `${hour}:${e.target.value}` })}>
            {MINUTES.map(m => <option key={m}>{m}</option>)}
          </select>
        </div>
      </div>
      <p className={styles.note}>
        This schedule is optional: the Update button on the Home folders tab counts at any time. {form.days.length === 0 &&
          'No day is chosen, so no count starts by itself. '}
        A count reads every home folder at low disc priority and can take hours.
      </p>
      {mayWrite && (
        <button type="button" className={styles.primary} disabled={!draft || !form.baseFolder || saving} onClick={save}>Save</button>
      )}
      {choosing && mayWrite && (
        <ServerFolderPicker
          endpoint="/backup/server-folders"
          rememberAs={`${manifest.id}.setup.baseFolder`}
          onChoose={baseFolder => { change({ baseFolder }); setChoosing(false); }}
          onCancel={() => setChoosing(false)}
        />
      )}
      <SharesSetup coreApi={coreApi} />
    </div>
  );
}

export default SetupTab;
