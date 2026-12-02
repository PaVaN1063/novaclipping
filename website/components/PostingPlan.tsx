'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAsk } from './Ask';

type Slot = { key: string; at: string; kind: 'normal' | 'backup' | 'empty'; title: string | null; result: 'pending' | 'posted' | 'failed' | 'none'; note: string | null };
type Item = { id: string; title: string; score: number; createdAt: string; lineAt: string | null; preview: boolean; montage?: boolean };
type Settings = { enabled: boolean; platforms: string[]; startHour: number; endHour: number; backupMax: number; backupPerDay: number; backupGapHours: number; minScore: number };
type View = {
  settings: Settings;
  mode: 'normal' | 'backup';
  modeSince: string | null;
  lastBackupAt: string | null;
  hours: { hour: number; label: string; state: 'done' | 'now' | 'next'; slot: Slot | null }[];
  extra: Slot[];
  normal: Item[];
  backup: Item[];
  waiting: number;
  recent: Slot[];
  connected: { youtube: boolean; instagram: boolean };
};

const hourName = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

function slotChip(s: Slot | null, state: string) {
  if (!s) return state === 'done' ? <span className="chip">Missed</span> : state === 'now' ? <span className="chip chip-accent">Now</span> : <span className="chip">Up next</span>;
  if (s.kind === 'empty') return <span className="chip chip-warn">Nothing posted</span>;
  const tag = s.kind === 'backup' ? 'Backup · ' : '';
  if (s.result === 'posted') return <span className="chip chip-ok">{tag}Posted</span>;
  if (s.result === 'failed') return <span className="chip chip-danger">{tag}Failed</span>;
  return <span className="chip chip-accent">{tag}Posting…</span>;
}

// Today's hourly posting plan + the posting line and the backup clips.
export default function PostingPlan() {
  const ask = useAsk();
  const [v, setV] = useState<View | null>(null);
  const [edit, setEdit] = useState<Settings | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch('/api/plan', { cache: 'no-store' });
    const j = (await r.json().catch(() => null)) as (View & { ok: boolean }) | null;
    if (j?.ok) setV(j);
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);

  async function post(body: Record<string, unknown>, done?: string) {
    setBusy(true);
    setMsg(null);
    const r = await fetch('/api/plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    setBusy(false);
    if (!j.ok) setMsg({ ok: false, text: j.error || 'Could not save.' });
    else if (done) setMsg({ ok: true, text: done });
    await load();
    return !!j.ok;
  }

  async function hold(it: Item) {
    if (!(await ask({ title: 'Take this clip out?', text: `“${it.title}” is put on hold and won’t be posted by itself.`, ok: 'Take out' }))) return;
    post({ action: 'hold', id: it.id });
  }

  if (!v) return <section className="card plan"><p className="muted">Loading the posting plan…</p></section>;
  const s = v.settings;
  const noPlatform = !s.platforms.some((p) => v.connected[p as 'youtube' | 'instagram']);

  return (
    <section className="card plan">
      <div className="plan-head">
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2 style={{ fontSize: 20 }}>Daily posting plan</h2>
          <span className="muted" style={{ fontSize: 14 }}>
            {s.enabled
              ? `One clip every hour, ${hourName(s.startHour)} – ${hourName(s.endHour)} (India time), on ${s.platforms.map((p) => (p === 'youtube' ? 'YouTube' : 'Instagram')).join(' + ')}. When there’s nothing new, a backup clip goes out every ${s.backupGapHours} hours.`
              : 'Off — clips are not posted by the plan.'}
          </span>
        </div>
        {s.enabled ? (
          v.mode === 'backup'
            ? <span className="chip chip-warn" title={v.modeSince ? `Since ${time(v.modeSince)}` : ''}>Posting backups</span>
            : <span className="chip chip-ok">Normal posting</span>
        ) : <span className="chip">Off</span>}
        <button type="button" className="btn btn-ghost" onClick={() => setEdit(edit ? null : { ...s })}>{edit ? 'Close settings' : 'Settings'}</button>
      </div>

      {noPlatform && s.enabled ? <p className="error">Connect {s.platforms.map((p) => (p === 'youtube' ? 'YouTube' : 'Instagram')).join(' or ')} in Settings, or nothing can be posted.</p> : null}
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}

      {edit ? (
        <div className="plan-settings">
          <label className="field"><span>Posting plan</span>
            <select className="select" value={edit.enabled ? 'on' : 'off'} onChange={(e) => setEdit({ ...edit, enabled: e.target.value === 'on' })}>
              <option value="on">On — post by itself</option><option value="off">Off</option>
            </select>
          </label>
          <label className="field"><span>Post to</span>
            <select className="select" value={edit.platforms.join(',')} onChange={(e) => setEdit({ ...edit, platforms: e.target.value.split(',') })}>
              <option value="youtube,instagram">YouTube + Instagram</option><option value="youtube">YouTube only</option><option value="instagram">Instagram only</option>
            </select>
          </label>
          <label className="field"><span>First post</span>
            <select className="select" value={edit.startHour} onChange={(e) => setEdit({ ...edit, startHour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourName(h)}</option>)}
            </select>
          </label>
          <label className="field"><span>Last post</span>
            <select className="select" value={edit.endHour} onChange={(e) => setEdit({ ...edit, endHour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourName(h)}</option>)}
            </select>
          </label>
          <label className="field"><span>Backup clips kept (max)</span>
            <select className="select" value={edit.backupMax} onChange={(e) => setEdit({ ...edit, backupMax: Number(e.target.value) })}>
              {[0, 6, 12, 20, 30].map((n) => <option key={n} value={n}>{n || 'None'}</option>)}
            </select>
          </label>
          <label className="field"><span>Saved as backups each day</span>
            <select className="select" value={edit.backupPerDay} onChange={(e) => setEdit({ ...edit, backupPerDay: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} (when there are spare clips)</option>)}
            </select>
          </label>
          <label className="field"><span>Backup posts every</span>
            <select className="select" value={edit.backupGapHours} onChange={(e) => setEdit({ ...edit, backupGapHours: Number(e.target.value) })}>
              {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} hour{n > 1 ? 's' : ''}</option>)}
            </select>
          </label>
          <label className="field"><span>Post by itself from viral score</span>
            <select className="select" value={edit.minScore} onChange={(e) => setEdit({ ...edit, minScore: Number(e.target.value) })}>
              {[40, 50, 60, 70, 85].map((n) => <option key={n} value={n}>{n}+</option>)}
            </select>
          </label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => { if (await post({ action: 'settings', ...edit }, 'Saved.')) setEdit(null); }}>Save</button>
          </div>
          <span className="hint" style={{ gridColumn: '1 / -1' }}>Clips with a safety warning (someone else’s video you haven’t got permission for) still wait for your OK on the Studio page — {v.waiting} waiting now.</span>
        </div>
      ) : null}

      <div className="plan-hours">
        {v.hours.map((h) => (
          <div key={h.hour} className={`plan-hour ${h.state}`} title={h.slot?.note || ''}>
            <b>{h.label}</b>
            {slotChip(h.slot, h.state)}
            <span className="plan-hour-title">{h.slot?.title || (h.slot?.note ? h.slot.note : '')}</span>
          </div>
        ))}
      </div>
      {v.extra.length ? (
        <p className="hint">Extra backups today: {v.extra.map((x) => `${time(x.at)} ${x.title || ''} (${x.result})`).join(' · ')}</p>
      ) : null}

      <div className="plan-lists">
        <div>
          <h3 className="plan-h">Posting line · {v.normal.length}</h3>
          {v.normal.length ? (
            <ol className="plan-list">
              {v.normal.map((c, i) => (
                <li key={c.id}>
                  <span className="plan-score">{c.score}</span>
                  <span className="plan-title">{c.montage ? <span className="chip chip-accent" style={{ marginRight: 6 }}>🎬 Montage</span> : null}{c.title}</span>
                  <span className="plan-acts">
                    {i > 0 ? <button type="button" className="link-btn" disabled={busy} onClick={() => post({ action: 'first', id: c.id })}>Next</button> : <span className="hint">next</span>}
                    <button type="button" className="link-btn" disabled={busy} onClick={() => post({ action: 'to-backup', id: c.id })}>To backups</button>
                    <button type="button" className="link-btn" disabled={busy} onClick={() => hold(c)}>Take out</button>
                  </span>
                </li>
              ))}
            </ol>
          ) : <p className="hint">Empty — upload links in the Studio. Until then, backups go out every {s.backupGapHours} hours.</p>}
        </div>
        <div>
          <h3 className="plan-h">Backup clips · {v.backup.length} of {s.backupMax}</h3>
          {v.backup.length ? (
            <ol className="plan-list">
              {v.backup.map((c) => (
                <li key={c.id}>
                  <span className="plan-score">{c.score}</span>
                  <span className="plan-title">{c.montage ? <span className="chip chip-accent" style={{ marginRight: 6 }}>🎬 Montage</span> : null}{c.title}</span>
                  <span className="plan-acts">
                    <button type="button" className="link-btn" disabled={busy} onClick={() => post({ action: 'to-line', id: c.id })}>To line</button>
                    <button type="button" className="link-btn" disabled={busy} onClick={() => hold(c)}>Take out</button>
                  </span>
                </li>
              ))}
            </ol>
          ) : <p className="hint">None yet. When a batch gives more clips than today’s hours need, up to {s.backupPerDay} a day are saved here.</p>}
        </div>
      </div>
    </section>
  );
}
