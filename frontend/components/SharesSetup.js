// The Setup tab's part for the two shares: where they are mounted, and when
// their sizes are counted. Nothing is counted until the folders are chosen.
import React, { useEffect, useState } from 'react';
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

function SharesSetup({ coreApi }) {
  const { api, usePageState } = coreApi;
  const { ServerFolderPicker, Dialog } = coreApi.ui;
  const HelpTip = coreApi.ui.HelpTip;
  const { canWrite } = coreApi.useModuleAccess(manifest.id);
  const mayWrite = canWrite('setup');
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Changes not saved yet are kept when the user leaves the page.
  const [draft, setDraft, clearDraft] = usePageState(`${manifest.id}.setup.sharesDraft`, null, isDraft);
  const [choosing, setChoosing] = usePageState(`${manifest.id}.setup.sharesChoosing`, null, [null, ...FIELD_KEYS]);
  const [editing, setEditing] = usePageState(`${manifest.id}.setup.sharesEditing`, false, [true, false]);

  useEffect(() => {
    api.get('/backup/shares/setup').then(res => setSaved(res.data)).catch(err => setError(serverError(err)));
  }, [api]);

  if (!saved) return error ? <p className="mff-error">{error}</p> : <p className="mff-loading">Loading...</p>;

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
      setEditing(false);
      setError('');
    } catch (err) {
      setError(serverError(err));
    } finally {
      setSaving(false);
    }
  }

  const close = () => { clearDraft(); setEditing(false); setChoosing(null); };
  const daysText = saved.days.length ? saved.days.map(d => DAYS[d - 1]).join(', ') : 'No day is chosen';
  const actions = (
    <>
      <button type="button" className="mff-btn mff-btn-primary" disabled={!draft || saving} onClick={save}>Save</button>
      <button type="button" className="mff-btn" onClick={close}>Cancel</button>
    </>
  );

  return (
    <div>
      <div className="mff-box-title">File share and second storage server</div>
      {error && !editing && <p className="mff-error">{error}</p>}
      <dl className="mff-facts">
        {FIELDS.map(([key, label, tip]) => (
          <React.Fragment key={key}>
            <dt><HelpTip module={manifest.id} tab="setup" tipKey={tip}>{label}</HelpTip></dt>
            <dd>{saved[key] || <span className="mff-muted">not set</span>}</dd>
          </React.Fragment>
        ))}
        <dt><HelpTip module={manifest.id} tab="setup" tipKey="share_days">Measure sizes on</HelpTip></dt>
        <dd>{daysText}</dd>
        <dt><HelpTip module={manifest.id} tab="setup" tipKey="share_time">At</HelpTip></dt>
        <dd>{saved.time}</dd>
      </dl>
      {mayWrite && <p><button type="button" className="mff-btn" onClick={() => setEditing(true)}>Edit</button></p>}
      <p className="mff-note">
        Choose the folder where each share is mounted. The file share is only ever read. The sizes are measured one folder at a time at low
        priority, the file share first and then the second server, and can take hours. The sync program on the server must be set to the same Linux homes
        folder and the same copy folder.
      </p>
      {editing && mayWrite && (
        <Dialog title="File share and second storage server" onClose={close} actions={actions}>
          {error && <p className="mff-error">{error}</p>}
          <div className="mff-form-grid">
            {FIELDS.map(([key, label, tip]) => (
              <React.Fragment key={key}>
                <HelpTip module={manifest.id} tab="setup" tipKey={tip}>{label}</HelpTip>
                <div>
                  {form[key] || <span className="mff-muted">not set</span>}
                  <button type="button" className="mff-btn" onClick={() => setChoosing(key)}>Choose...</button>
                  {form[key] && <button type="button" className="mff-btn" onClick={() => change({ [key]: '' })}>Clear</button>}
                </div>
              </React.Fragment>
            ))}

            <HelpTip module={manifest.id} tab="setup" tipKey="share_days">Measure sizes on</HelpTip>
            <div className="mff-toolbar">
              {DAYS.map((day, i) => (
                <label key={day} className="mff-check">
                  <input
                    type="checkbox"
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
              <select className="mff-input" aria-label="Hour for the shares" value={hour} onChange={e => change({ time: `${e.target.value}:${minute}` })}>
                {HOURS.map(h => <option key={h}>{h}</option>)}
              </select>
              {' : '}
              <select className="mff-input" aria-label="Minutes for the shares" value={minute} onChange={e => change({ time: `${hour}:${e.target.value}` })}>
                {MINUTES.map(m => <option key={m}>{m}</option>)}
              </select>
            </div>
          </div>
        </Dialog>
      )}
      {choosing && editing && mayWrite && (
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
