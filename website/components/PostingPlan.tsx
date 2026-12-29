'use client';

import { useCallback, useEffect, useState } from 'react';
import { Fold } from './Accordion';
import { useAsk } from './Ask';

type Kind = 'story' | 'montage' | 'song';
type Slot = { key: string; at: string; kind: string; title: string | null; result: 'pending' | 'posted' | 'failed' | 'none'; note: string | null };
type Item = { id: string; title: string; score: number; kind: Kind | null; createdAt: string; preview: boolean };
type Settings = { enabled: boolean; platforms: string[]; postsPerDay: number; storyDays: number[] };
type View = {
  settings: Settings;
  times: string[];
  next: { at: string; label: string; kinds: Kind[] } | null;
  week: { day: string; label: string; first: string; times: { label: string; at: string; slot: Slot | null }[] }[];
  ready: Record<Kind, Item[]>;
  waiting: number;
  recent: Slot[];
  connected: { youtube: boolean; instagram: boolean };
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const KIND: Record<Kind, string> = { story: 'Story', montage: 'Montage', song: 'Song' };
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function slotChip(s: Slot | null, at: string) {
  if (!s) return Date.parse(at) < Date.now() - 3 * 3_600_000 ? <span className="chip">Skipped</span> : <span className="chip">Up next</span>;
  if (s.kind === 'empty' || s.result === 'none') return <span className="chip chip-warn" title={s.note || ''}>Nothing posted</span>;
  if (s.result === 'posted') return <span className="chip chip-ok">Posted</span>;
  if (s.result === 'failed') return <span className="chip chip-danger" title={s.note || ''}>Failed</span>;
  return <span className="chip chip-accent">Posting…</span>;
}

// The daily posting plan: best-time posts of stories, montages and lyric clips.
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
    if (!(await ask({ title: 'Take this out of the plan?', text: `“${it.title}” is put on hold and won’t be posted by itself.`, ok: 'Take out' }))) return;
    post({ action: 'hold', id: it.id });
  }

  if (!v) return <Fold id="sch-plan" title="Posting plan" meta="Loading…"><p className="muted">Loading the posting plan…</p></Fold>;
  const s = v.settings;
  const noPlatform = !s.platforms.some((p) => v.connected[p as 'youtube' | 'instagram']);
  const where = s.platforms.map((p) => (p === 'youtube' ? 'YouTube' : 'Instagram')).join(' + ');

  return (
    <Fold id="sch-plan" title="Posting plan" meta={!s.enabled ? 'Off, nothing goes out by itself' : noPlatform ? <span style={{ color: 'var(--warn)' }}>On, but no account is connected</span> : `${s.postsPerDay} a day at the best times, ${v.next ? `next ${when(v.next.at)}` : 'nothing ready yet'}`}>
      <div className="kv">
        <div><p>Posting by itself</p><p>{s.enabled ? 'On' : 'Off'}</p></div>
        <div><p>Best times</p><p>{v.times.slice(0, s.postsPerDay).join(', ')}</p></div>
        <div><p>Goes to</p><p>{where}</p></div>
        <div><p>Story days</p><p>{s.storyDays.length === 7 ? 'Every day' : s.storyDays.map((d) => DAYS[d]).join(', ') || 'None'}</p></div>
      </div>
      <button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setEdit(edit ? null : { ...s })}>{edit ? 'Close' : 'Change the plan'}</button>

      {noPlatform && s.enabled ? <p className="error">Connect {s.platforms.map((p) => (p === 'youtube' ? 'YouTube' : 'Instagram')).join(' or ')} in Settings, or nothing can be posted.</p> : null}
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      {v.next && s.enabled ? <p className="hint">Next: {when(v.next.at)}. {KIND[v.next.kinds[0]]} first, otherwise whatever is ready.</p> : null}

      {edit ? (
        <div className="plan-settings">
          <label className="field"><span>Posting plan</span>
            <select className="select" value={edit.enabled ? 'on' : 'off'} onChange={(e) => setEdit({ ...edit, enabled: e.target.value === 'on' })}>
              <option value="on">On, post by itself</option><option value="off">Off</option>
            </select>
          </label>
          <label className="field"><span>Post to</span>
            <select className="select" value={edit.platforms.join(',')} onChange={(e) => setEdit({ ...edit, platforms: e.target.value.split(',') })}>
              <option value="youtube,instagram">YouTube + Instagram</option><option value="youtube">YouTube only</option><option value="instagram">Instagram only</option>
            </select>
          </label>
          <label className="field"><span>Posts a day</span>
            <select className="select" value={edit.postsPerDay} onChange={(e) => setEdit({ ...edit, postsPerDay: Number(e.target.value) })}>
              {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}, at {v.times.slice(0, n).join(', ')}</option>)}
            </select>
          </label>
          <div className="field"><span>Story days</span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {DAYS.map((d, i) => {
                const on = edit.storyDays.includes(i);
                return <button key={d} type="button" className={`chip ${on ? 'chip-accent' : ''}`} style={{ cursor: 'pointer', border: 0 }}
                  onClick={() => setEdit({ ...edit, storyDays: on ? edit.storyDays.filter((x) => x !== i) : [...edit.storyDays, i] })}>{d}</button>;
              })}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, gridColumn: '1 / -1' }}>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => { if (await post({ action: 'settings', ...edit }, 'Saved.')) setEdit(null); }}>Save</button>
          </div>
          <span className="hint" style={{ gridColumn: '1 / -1' }}>Only approved stories, montages and lyric clips are posted. Single Studio clips are montage material and never posted. {v.waiting} waiting for your OK now.</span>
        </div>
      ) : null}

      <div className="plan-hours">
        {v.week.map((w) => (
          <div key={w.day} className="plan-hour next" style={{ alignItems: 'flex-start' }}>
            <span className="plan-hour-label" style={{ minWidth: 110 }}><b>{w.label}</b><br /><span className="hint">{w.first} day</span></span>
            <span style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
              {w.times.map((t) => (
                <span key={t.label} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="hint" style={{ minWidth: 64 }}>{t.label}</span>
                  {slotChip(t.slot, t.at)}
                  <span className="plan-hour-title">{t.slot?.title || ''}</span>
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>

      <div className="plan-lists">
        {(['story', 'montage', 'song'] as Kind[]).map((k) => (
          <div key={k}>
            <h3 className="plan-h">{KIND[k]}: {v.ready[k].length} ready</h3>
            {v.ready[k].length ? (
              <ol className="plan-list">
                {v.ready[k].map((c) => (
                  <li key={c.id}>
                    <span className="plan-score">{c.score}</span>
                    <span className="plan-title">{c.title}</span>
                    <span className="plan-acts"><button type="button" className="link-btn" disabled={busy} onClick={() => hold(c)}>Take out</button></span>
                  </li>
                ))}
              </ol>
            ) : <p className="hint">{k === 'story' ? 'No approved stories. Approve one in Clips.' : k === 'montage' ? 'No approved montages. Approve one in Clips.' : 'No approved song clips. Approve one in Songs.'}</p>}
          </div>
        ))}
      </div>

      {v.recent.length ? (
        <p className="hint">Recent: {v.recent.slice(0, 6).map((x) => `${x.key} ${x.title || x.note || ''} (${x.result})`).join(' · ')}</p>
      ) : null}
    </Fold>
  );
}
