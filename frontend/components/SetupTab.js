// The Setup tab: which folder holds the home folders, and when they are counted;
// then the two shares (SharesSetup).
import React, { useEffect, useState } from 'react';
import manifest from '../../module.manifest.json';
import { serverError } from './format';
import SharesSetup from './SharesSetup';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const twoDigits = n => String(n).padStart(2, '0');
const HOURS = Array.from({ length: 24 }, (_, i) => twoDigits(i));
const MINUTES = Array.from({ length: 12 }, (_, i) => twoDigits(i * 5));

const isDraft = d => d === null || (typeof d === 'object' && typeof d.baseFolder === 'string' &&
  Array.isArray(d.days) && typeof d.time === 'string');

function SetupTab({ coreApi }) {
  const { api, usePageState } = coreApi;
  const { ServerFolderPicker, Dialog } = coreApi.ui;
  const HelpTip = coreApi.ui.HelpTip;
  const { canWrite } = coreApi.useModuleAccess(manifest.id);
  const mayWrite = canWrite('setup');
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Changes not saved yet are kept when the user leaves the page.
  const [draft, setDraft, clearDraft] = usePageState(`${manifest.id}.setup.draft`, null, isDraft);
  const [choosing, setChoosing] = usePageState(`${manifest.id}.setup.choosing`, false, [true, false]);
  const [editing, setEditing] = usePageState(`${manifest.id}.setup.editing`, false, [true, false]);

  useEffect(() => {
    api.get('/backup/setup').then(res => setSaved(res.data)).catch(err => setError(serverError(err)));
  }, [api]);

  if (!saved) return error ? <p className="mff-error">{error}</p> : <p className="mff-loading">Loading...</p>;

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
      setEditing(false);
      setError('');
    } catch (err) {
      setError(serverError(err));
    } finally {
      setSaving(false);
    }
  }

  const close = () => { clearDraft(); setEditing(false); setChoosing(false); };
  const daysText = saved.days.length ? saved.days.map(d => DAYS[d - 1]).join(', ') : 'No day is chosen';
  const actions = (
    <>
      <button type="button" className="mff-btn mff-btn-primary" disabled={!draft || !form.baseFolder || saving} onClick={save}>Save</button>
      <button type="button" className="mff-btn" onClick={close}>Cancel</button>
    </>
  );

  return (
    <div>
      {error && !editing && <p className="mff-error">{error}</p>}
      <dl className="mff-facts">
        <dt><HelpTip module={manifest.id} tab="setup" tipKey="base_folder">Base folder</HelpTip></dt>
        <dd>
          {saved.baseFolder || <span className="mff-muted">not set</span>}
          {saved.baseFromServer && <span className="mff-muted"> (set on the server)</span>}
        </dd>
        <dt><HelpTip module={manifest.id} tab="setup" tipKey="count_days">Count on</HelpTip></dt>
        <dd>{daysText}</dd>
        <dt><HelpTip module={manifest.id} tab="setup" tipKey="count_time">At</HelpTip></dt>
        <dd>{saved.time}</dd>
      </dl>
      {mayWrite && <p><button type="button" className="mff-btn" onClick={() => setEditing(true)}>Edit</button></p>}
      <p className="mff-note">
        This schedule is optional: the Update button on the Home folders tab counts at any time. {saved.days.length === 0 &&
          'No day is chosen, so no count starts by itself. '}
        A count reads every home folder at low disc priority and can take hours.
      </p>
      {editing && mayWrite && (
        <Dialog title="Home folders: base folder and schedule" onClose={close} actions={actions}>
          {error && <p className="mff-error">{error}</p>}
          <div className="mff-form-grid">
            <HelpTip module={manifest.id} tab="setup" tipKey="base_folder">Base folder</HelpTip>
            <div>
              {form.baseFolder || <span className="mff-muted">not set</span>}
              {saved.baseFromServer && <span className="mff-muted"> (set on the server)</span>}
              {!saved.baseFromServer && <button type="button" className="mff-btn" onClick={() => setChoosing(true)}>Choose...</button>}
            </div>

            <HelpTip module={manifest.id} tab="setup" tipKey="count_days">Count on</HelpTip>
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

            <HelpTip module={manifest.id} tab="setup" tipKey="count_time">At</HelpTip>
            <div>
              <select className="mff-input" aria-label="Hour" value={hour} onChange={e => change({ time: `${e.target.value}:${minute}` })}>
                {HOURS.map(h => <option key={h}>{h}</option>)}
              </select>
              {' : '}
              <select className="mff-input" aria-label="Minutes" value={minute} onChange={e => change({ time: `${hour}:${e.target.value}` })}>
                {MINUTES.map(m => <option key={m}>{m}</option>)}
              </select>
            </div>
          </div>
        </Dialog>
      )}
      {choosing && editing && mayWrite && (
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
