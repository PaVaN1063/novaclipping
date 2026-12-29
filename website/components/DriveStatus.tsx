'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Fold } from './Accordion';

type DFile = { name: string; sourceKey: string; state: 'downloading' | 'clipping' | 'clipped' | 'failed' | 'retry'; tries: number; error: string | null; at: string; size: number; got: number; jobId: string | null };
type Src = { key: string; owner: 'own' | 'others'; raw: number };
type Drive = { ok: boolean; set: boolean; enabled: boolean; found: boolean; lastError: string | null; lastRunDay: string | null; pickHour: number; sources: Src[]; files: DFile[]; busy?: boolean };
export type DriveJob = { id: string; status: string; progress: number; stage: string | null; clipCount: number };

const IST = 'Asia/Kolkata';
const fmt = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: IST, hour12: true, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const hourText = (h: number) => `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? 'AM' : 'PM'}`;
const istDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(d);
const istHour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: IST, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
const gb = (b: number) => (b / 1024 ** 3 >= 1 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
const RETRY_AFTER = 30 * 60_000;

/**
 * Google Drive at a glance: when the next nightly pick is, which video it is working on now
 * (download %, clipping % from the Studio job), retries and failures.
 */
export default function DriveStatus({ jobs, compact }: { jobs?: DriveJob[]; compact?: boolean }) {
  const [d, setD] = useState<Drive | null>(null);
  const [js, setJs] = useState<DriveJob[]>(jobs || []);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/settings/drive', { cache: 'no-store' });
      if (r.ok) setD(await r.json());
      if (!jobs) {
        const s = await fetch('/api/studio/state', { cache: 'no-store' }).then((x) => x.json()).catch(() => null);
        if (s?.jobs) setJs(s.jobs);
      }
    } catch { /* shown as nothing */ }
  }, [jobs]);
  useEffect(() => { void load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);
  useEffect(() => { if (jobs) setJs(jobs); }, [jobs]);

  if (!d || !d.set) return null;

  const rawOwn = d.sources.filter((s) => s.owner === 'own').reduce((a, s) => a + s.raw, 0);
  const rawOthers = d.sources.filter((s) => s.owner === 'others').reduce((a, s) => a + s.raw, 0);
  const doneToday = d.lastRunDay === istDay();
  const tonight = !doneToday && istHour() < d.pickHour;
  const next = doneToday ? `Tomorrow ${hourText(d.pickHour)}` : tonight ? `Today ${hourText(d.pickHour)}` : `${hourText(d.pickHour)} (any minute now)`;
  const recent = d.files.filter((f) => f.state !== 'clipped' || Date.now() - Date.parse(f.at) < 86_400_000).slice(0, compact ? 2 : 5);

  async function clipNow() {
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/settings/drive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'clip-now' }) });
      const j = await r.json();
      setMsg(j.message || j.error || (r.ok ? 'Started.' : 'Could not start.'));
      await load();
    } finally { setBusy(false); }
  }

  return (
    <Fold id={compact ? 'drive-home' : 'drive-studio'} title="Google Drive" meta={d.enabled ? `${rawOwn + rawOthers} raw ${rawOwn + rawOthers === 1 ? 'video' : 'videos'} waiting, next pick ${next}` : 'Nightly pick is off'}>
    <div className="drive-body">
      <div className="kv">
        <div><p>Next pick</p><p>{d.enabled ? next : 'Off'}</p></div>
        <div><p>Waiting in My game</p><p>{rawOwn}</p></div>
        <div><p>Waiting in Others</p><p>{rawOthers}</p></div>
      </div>
      {!compact ? <button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} disabled={busy || d.busy || !d.enabled} onClick={clipNow}>{busy ? 'Starting…' : 'Clip one now'}</button> : null}
      {!d.enabled ? <span className="hint">The nightly pick is turned off in <Link href="/settings#drive">Settings</Link>.</span> : null}
      {d.lastError ? <span className="error" style={{ fontSize: 13 }}>Drive: {d.lastError}</span> : null}
      {msg ? <span className="hint">{msg}</span> : null}
      {recent.length === 0 ? <span className="hint">No Drive video picked yet.</span> : recent.map((f) => {
        const job = f.jobId ? js.find((j) => j.id === f.jobId) : undefined;
        const dl = f.size ? Math.min(99, Math.round((f.got / f.size) * 100)) : 0;
        let chip = 'chip-accent', label = '', line = '', bar: number | null = null;
        if (f.state === 'downloading') { label = `Downloading ${dl}%`; bar = dl; line = f.size ? `${gb(f.got)} of ${gb(f.size)} from Drive. Clipping starts when it finishes` : 'Downloading from Drive…'; }
        else if (f.state === 'clipping') {
          if (job?.status === 'done') { chip = 'chip-ok'; label = `${job.clipCount} clips made`; line = 'The clips are in Create, Clips.'; }
          else if (job?.status === 'failed') { chip = 'chip-danger'; label = 'Clipping failed'; line = 'Nova tries again by itself.'; }
          else if (job?.status === 'waiting') { chip = 'chip-warn'; label = 'Waiting to clip'; line = 'Downloaded. It waits for the video before it.'; }
          else { label = job ? `Clipping ${job.progress}%` : 'Clipping'; bar = job?.progress ?? null; line = job?.stage || 'Clipping'; }
        } else if (f.state === 'clipped') { chip = 'chip-ok'; label = 'Done'; line = 'Moved to Clipped in Drive.'; }
        else if (f.state === 'retry') { chip = 'chip-warn'; label = `Try ${f.tries + 1} of 3 at ${new Date(Date.parse(f.at) + RETRY_AFTER).toLocaleTimeString('en-IN', { timeZone: IST, hour: 'numeric', minute: '2-digit', hour12: true })}`; line = `Last try failed: ${f.error || 'unknown error'}`; }
        else { chip = 'chip-danger'; label = 'Failed'; line = `${f.error || 'Unknown error'}. Moved to Failed in Drive. Drag it back to Raw to try again.`; }
        return (
          <div key={f.name + f.at} className="drive-file">
            <div className="st-job-head">
              <span style={{ minWidth: 0 }}><strong style={{ fontWeight: 550 }}>{f.sourceKey.split('/').slice(1).join(' / ')}</strong>, <span className="muted">{f.name}</span></span>
              <span className={`chip ${chip}`}>{label}</span>
            </div>
            {bar !== null ? <span className="progress"><span style={{ width: `${bar}%` }} /></span> : null}
            <span className="hint">{line} {fmt(f.at)}</span>
          </div>
        );
      })}
    </div>
    </Fold>
  );
}
