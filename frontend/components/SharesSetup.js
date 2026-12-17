// The Setup tab's part for the two shares: where they are mounted, and when
// their sizes are counted. Nothing is counted until the folders are chosen.
import React, { useEffect, useState } from 'react';
import styles from '../styles/Backup.module.css';
import manifest from '../../module.manifest.json';
import { serverError } from './format';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const twoDigits = n => String(n).padStart(2, '0');
const HOURS = Array.from({ length: 24 }, (_, i) => twoDigits(i));
const MINUTES = Array.from({ length: 12 }, (_, i) => twoDigits(i * 5));

const FIELDS = [
  ['fileShareBase', 'File share folder', 'fileshare_base'],
  ['mirrorMount', 'Second storage server: mount folder', 'mirror_mount'],
  ['mirrorCopy', 'Copy of the Linux homes on the second server', 'mirror_copy']
];
const FIELD_KEYS = FIELDS.map(f => f[0]);

const isDraft = d => d === null || (typeof d === 'object' && FIELD_KEYS.every(k => typeof d[k] === 'string') &&
  Array.isArray(d.days) && typeof d.time === 'string');

const NoHelpTip = ({ children }) => children || null;

function SharesSetup({ coreApi }) {
  const { api, usePageState } = coreApi;
  const { ServerFolderPicker } = coreApi.ui;
  const HelpTip = coreApi.ui.HelpTip || NoHelpTip;
  const { canWrite } = coreApi.useModuleAccess(manifest.id);
  const mayWrite = canWrite ? canWrite('setup') : true;
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Changes not saved yet are kept when the user leaves the page.
  const [draft, setDraft, clearDraft] = usePageState(`${manifest.id}.setup.sharesDraft`, null, isDraft);
  const [choosing, setChoosing] = usePageState(`${manifest.id}.setup.sharesChoosing`, null, [null, ...FIELD_KEYS]);

  useEffect(() => {
    api.get('/backup/shares/setup').then(res => setSaved(res.data)).catch(err => setError(serverError(err)));
  }, [api]);

  if (!saved) return error ? <p className={styles.error}>{error}</p> : <p className={styles.loading}>Loading...</p>;

  const form = draft || saved;
  const change = part => {
    const next = { ...form, ...part };
    const same = FIELD_KEYS.every(k => next[k] === saved[k]) && next.time === saved.time && next.days.join() === saved.days.join();
    if (same) clearDraft();
    else setDraft(next);
  };
  const [hour, minute] = form.time.split(':');

  async function save() {
    setSaving(true);
    try {
      const res = await api.put('/backup/shares/setup', form);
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
      <div className={styles.section}>File share and second storage server</div>
      {error && <p className={styles.error}>{error}</p>}
      <div className={styles.form}>
        {FIELDS.map(([key, label, tip]) => (
          <React.Fragment key={key}>
            <HelpTip module={manifest.id} tab="setup" tipKey={tip}>{label}</HelpTip>
            <div>
              {form[key] || <span className={styles.muted}>not set</span>}
              {mayWrite && <button type="button" className={styles.secondary} onClick={() => setChoosing(key)}>Choose...</button>}
              {mayWrite && form[key] && <button type="button" className={styles.secondary} onClick={() => change({ [key]: '' })}>Clear</button>}
            </div>
          </React.Fragment>
        ))}

        <HelpTip module={manifest.id} tab="setup" tipKey="share_days">Measure sizes on</HelpTip>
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

        <HelpTip module={manifest.id} tab="setup" tipKey="share_time">At</HelpTip>
        <div>
          <select aria-label="Hour for the shares" disabled={!mayWrite} value={hour} onChange={e => change({ time: `${e.target.value}:${minute}` })}>
            {HOURS.map(h => <option key={h}>{h}</option>)}
          </select>
          {' : '}
          <select aria-label="Minutes for the shares" disabled={!mayWrite} value={minute} onChange={e => change({ time: `${hour}:${e.target.value}` })}>
            {MINUTES.map(m => <option key={m}>{m}</option>)}
          </select>
        </div>
      </div>
      <p className={styles.note}>
        Choose the folder where each share is mounted. The file share is only ever read. The sizes are measured one folder at a time at low
        priority, the file share first and then the second server, and can take hours. The sync program on the server must be set to the same Linux homes
        folder and the same copy folder.
      </p>
      {mayWrite && (
        <button type="button" className={styles.primary} disabled={!draft || saving} onClick={save}>Save</button>
      )}
      {choosing && mayWrite && (
        <ServerFolderPicker
          endpoint="/backup/server-folders"
          rememberAs={`${manifest.id}.setup.sharesFolder`}
          onChoose={folder => { change({ [choosing]: folder }); setChoosing(null); }}
          onCancel={() => setChoosing(null)}
        />
      )}
    </div>
  );
}

export default SharesSetup;
