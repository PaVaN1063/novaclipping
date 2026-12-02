'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAsk } from './Ask';

type Line = { start: number; end: number; native: string; roman: string };
type Part = { n: number; first: number; last: number; start: number; end: number };
type Song = {
  id: string; name: string; from: 'drive' | 'upload'; channel: string | null;
  state: 'waiting' | 'downloading' | 'listening' | 'making' | 'done' | 'failed';
  step: string | null; title: string | null; movie: string | null; language: string | null; languageName: string | null;
  mood: string | null; style: string | null; lines: Line[]; parts: Part[]; made: number; total: number; redo: number[];
  tries: number; error: string | null; createdAt: string; doneAt: string | null; canFix: boolean; duration: number | null;
};
type Clip = {
  id: string; title: string; duration: number | null; status: string; createdAt: string; scheduledFor: string | null; postedAt: string | null;
  postedTo: string[]; line: boolean; watermarked: boolean | null; preview: string | null;
  song: { songId: string; part: number; version: string; label: string };
};
type State = { songs: Song[]; clips: Clip[]; drive: { connected: boolean; lastScanAt: string | null; lastError: string | null }; gemini: boolean };

const IST: Intl.DateTimeFormatOptions = { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true };
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', IST) : '');
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const MOOD: Record<string, string> = { love: '💗 Love', sad: '🌧 Sad', mass: '🔥 Mass', party: '🪩 Party', melody: '🎶 Melody', devotional: '🪔 Devotional', happy: '☀️ Happy' };
const BUSY = ['waiting', 'downloading', 'listening', 'making'];

async function api<T = { ok: boolean; error?: string }>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }))) as T & { ok?: boolean; error?: string };
  if (!r.ok || j.ok === false) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

function putFile(url: string, file: File, onPct: (n: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => e.lengthComputable && onPct(Math.round((e.loaded / e.total) * 100));
    x.onload = () => (x.status < 300 ? resolve() : reject(new Error(x.responseText || `HTTP ${x.status}`)));
    x.onerror = () => reject(new Error('Network error'));
    x.send(file);
  });
}

export default function SongsApp() {
  const ask = useAsk();
  const [s, setS] = useState<State | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null); // song whose lyrics are open
  const [edits, setEdits] = useState<Record<string, { native?: string; roman?: string }>>({});
  const [songFilter, setSongFilter] = useState('all');
  const [tab, setTab] = useState<'needs' | 'ready' | 'posted'>('needs');

  const load = useCallback(async () => {
    try { setS(await api<State & { ok: boolean }>('/api/songs')); setErr(''); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const working = !!s?.songs.some((x) => BUSY.includes(x.state) || x.redo.length);
  useEffect(() => { const t = setInterval(load, working ? 5000 : 20000); return () => clearInterval(t); }, [load, working]);

  async function upload() {
    if (!file) return;
    setBusy(true); setErr(''); setMsg('');
    try {
      const { id } = await api<{ ok: boolean; id: string }>('/api/uploads', { fileName: file.name, size: file.size });
      const { url } = await api<{ ok: boolean; url: string }>(`/api/uploads/${id}/upload-url`);
      setPct(0);
      await putFile(url, file, setPct);
      await api('/api/songs', { action: 'add', uploadId: id, name: file.name });
      setFile(null); setMsg('Song added — Nova starts on it as soon as normal clipping is free.');
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); setPct(null); }
  }

  async function scan() {
    setBusy(true); setErr(''); setMsg('');
    try { await api('/api/songs', { action: 'scan' }); setMsg('Drive checked.'); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function songAct(id: string, body: object, ok?: string) {
    try { await api(`/api/songs/${id}`, body); if (ok) setMsg(ok); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function remove(x: Song) {
    if (!(await ask({ title: 'Remove this song?', text: `“${x.title || x.name}” and its lyric clips that are not posted yet are deleted. Posted clips stay.`, ok: 'Remove', danger: true }))) return;
    await songAct(x.id, { action: 'remove' }, 'Song removed.');
  }

  async function saveLyrics(x: Song, p: Part) {
    const lines = [];
    for (let i = p.first; i <= p.last; i++) { const e = edits[`${x.id}:${i}`]; if (e) lines.push({ i, ...e }); }
    if (!lines.length) { setMsg('Nothing changed in this part.'); return; }
    await songAct(x.id, { action: 'lyrics', part: p.n, lines }, `Part ${p.n} will be made again with your lyrics.`);
    setEdits((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => !k.startsWith(`${x.id}:`))));
  }

  async function clipAct(c: Clip, action: 'approve' | 'delete' | 'hold') {
    if (action === 'delete' && !(await ask({ title: 'Delete this clip?', text: `“${c.title}” is deleted from the VM.`, ok: 'Delete', danger: true }))) return;
    try {
      await api(`/api/library/${c.id}`, { action });
      setMsg(action === 'approve' ? 'Approved — it joins the posting plan (the other version of this part waits 2 days).' : action === 'hold' ? 'Put on hold.' : 'Deleted.');
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  const songName = (id: string) => { const x = s?.songs.find((y) => y.id === id); return x ? x.title || x.name : 'Removed song'; };
  const shown = useMemo(() => (s?.clips || [])
    .filter((c) => songFilter === 'all' || c.song.songId === songFilter)
    .filter((c) => (tab === 'needs' ? ['approval', 'confirm', 'on_hold'].includes(c.status) : tab === 'ready' ? ['ready', 'scheduled'].includes(c.status) : c.status === 'posted'))
    .sort((a, b) => a.song.songId === b.song.songId ? a.song.part - b.song.part || a.song.version.localeCompare(b.song.version) : b.createdAt.localeCompare(a.createdAt)), [s, songFilter, tab]);
  const count = (t: typeof tab) => (s?.clips || []).filter((c) => (t === 'needs' ? ['approval', 'confirm', 'on_hold'].includes(c.status) : t === 'ready' ? ['ready', 'scheduled'].includes(c.status) : c.status === 'posted')).length;

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display">Songs</h1>
          <p className="muted">Full video songs become lyric clips: 4 parts of up to 60 s, words lighting up as they are sung. Telugu and Hindi songs get two versions of each part (own letters + English letters).</p>
        </div>
      </div>

      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner" role="status">{msg}</div> : null}
      {s && !s.gemini ? <div className="banner banner-warn">Add your Gemini key in <Link href="/settings#ai">Settings</Link> — Nova uses it to write the lyrics.</div> : null}

      <section className="card" style={{ gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>Add a song</h2>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <input className="input" type="file" accept="video/*,audio/*" style={{ flex: '1 1 260px' }} onChange={(e) => setFile(e.target.files?.[0] || null)} disabled={busy} />
          <button type="button" className="btn btn-primary" disabled={!file || busy} onClick={upload}>{pct !== null ? `Uploading ${pct}%` : 'Upload song'}</button>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          Or put full video songs in Google Drive: <b>Nova Clipping / Clipdose / Songs / Raw</b>. Nova checks every 30 minutes, makes one song at a time when normal clipping is free, and moves it to Clipped (or Failed after 3 tries).
          {s?.drive.connected ? <> Last checked {s.drive.lastScanAt ? fmt(s.drive.lastScanAt) : 'not yet'}.</> : <> Drive is not connected — see <Link href="/settings#drive">Settings</Link>.</>}
        </p>
        {s?.drive.lastError ? <p className="hint" style={{ margin: 0, color: 'var(--warn)' }}>Drive: {s.drive.lastError}</p> : null}
        {s?.drive.connected ? <div><button type="button" className="btn" disabled={busy} onClick={scan}>Check Drive now</button></div> : null}
      </section>

      <section className="card" style={{ gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>Songs <span className="muted" style={{ fontSize: 14 }}>{s?.songs.length ?? ''}</span></h2>
        {!s ? <p className="muted">Loading…</p> : s.songs.length === 0 ? <p className="muted">No songs yet.</p> : null}
        <div className="song-list">
          {s?.songs.map((x) => (
            <article key={x.id} className="song-card">
              <div className="song-top">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                  <span className="st-title">{x.title || x.name}{x.movie ? <span className="muted"> · {x.movie}</span> : null}</span>
                  <span className="hint">{x.from === 'drive' ? `Drive · ${x.channel || ''}` : 'Upload'} · added {fmt(x.createdAt)}{x.duration ? ` · ${mmss(x.duration)}` : ''}</span>
                </div>
                <div className="st-actions" style={{ justifyContent: 'flex-end' }}>
                  {x.languageName || x.language ? <span className="chip">{x.languageName || x.language}</span> : null}
                  {x.mood ? <span className="chip chip-accent">{MOOD[x.mood] || x.mood}</span> : null}
                  {x.style ? <span className="chip" title="The look Nova picked for this mood">{x.style}</span> : null}
                </div>
              </div>

              {BUSY.includes(x.state) || x.redo.length ? (
                <>
                  <span className="progress"><span style={{ width: `${x.state === 'making' && x.total ? Math.round((x.made / x.total) * 100) : x.state === 'listening' ? 10 : 3}%` }} /></span>
                  <span className="hint">{x.step || (x.state === 'waiting' ? 'Waiting — starts when normal clipping is free' : x.state)}</span>
                </>
              ) : x.state === 'failed' ? (
                <div className="st-actions">
                  <span className="hint" style={{ color: 'var(--danger)' }}>Failed{x.tries > 1 ? ` (${x.tries} tries)` : ''}: {x.error}</span>
                  <button type="button" className="btn" onClick={() => songAct(x.id, { action: 'retry' }, 'Trying again.')}>Try again</button>
                </div>
              ) : (
                <span className="hint">Done · {x.parts.length} parts · {s.clips.filter((c) => c.song.songId === x.id).length} clips{x.error ? ` · ${x.error}` : ''}</span>
              )}

              <div className="st-actions">
                {x.parts.length ? (
                  <button type="button" className="btn" aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}>{open === x.id ? 'Hide lyrics' : 'Edit lyrics'}</button>
                ) : null}
                <button type="button" className="btn" onClick={() => { setSongFilter(x.id); document.getElementById('song-clips')?.scrollIntoView({ behavior: 'smooth' }); }}>Show clips</button>
                <button type="button" className="btn btn-danger" onClick={() => remove(x)}>Remove</button>
              </div>

              {open === x.id ? (
                <div className="song-lyrics">
                  {!x.canFix ? <p className="hint">The song file was cleaned up (kept 7 days), so parts can’t be made again.</p> : null}
                  {x.parts.map((p) => (
                    <div key={p.n} className="song-part">
                      <div className="song-part-head">
                        <b>Part {p.n}</b><span className="hint">{mmss(p.start)}–{mmss(p.end)} · {Math.round(p.end - p.start)} s{p.n === 1 ? ' · chorus first' : ''}</span>
                      </div>
                      {x.lines.slice(p.first, p.last + 1).map((l, k) => {
                        const i = p.first + k;
                        const e = edits[`${x.id}:${i}`] || {};
                        const two = x.language !== 'en';
                        return (
                          <div key={i} className="song-line">
                            <span className="hint song-time">{mmss(l.start)}</span>
                            <input className="input" value={e.native ?? l.native} aria-label={`Line ${i + 1} ${two ? x.languageName || 'own letters' : ''}`}
                              onChange={(ev) => setEdits((c) => ({ ...c, [`${x.id}:${i}`]: { ...c[`${x.id}:${i}`], native: ev.target.value } }))} />
                            {two ? (
                              <input className="input" value={e.roman ?? l.roman} aria-label={`Line ${i + 1} in English letters`}
                                onChange={(ev) => setEdits((c) => ({ ...c, [`${x.id}:${i}`]: { ...c[`${x.id}:${i}`], roman: ev.target.value } }))} />
                            ) : null}
                          </div>
                        );
                      })}
                      {x.canFix ? (
                        <div><button type="button" className="btn btn-primary" disabled={BUSY.includes(x.state) || x.redo.includes(p.n)} onClick={() => saveLyrics(x, p)}>
                          {x.redo.includes(p.n) ? 'Making again…' : `Save & make part ${p.n} again`}
                        </button></div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      </section>

      <section className="card" style={{ gap: 14 }} id="song-clips">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
          <div className="st-kind" role="group" aria-label="Show">
            {(['needs', 'ready', 'posted'] as const).map((t) => (
              <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>
                {t === 'needs' ? 'Needs your OK' : t === 'ready' ? 'Approved' : 'Posted'} · {count(t)}
              </button>
            ))}
          </div>
          <select className="input" style={{ maxWidth: 280, minHeight: 36 }} value={songFilter} onChange={(e) => setSongFilter(e.target.value)} aria-label="Song">
            <option value="all">All songs</option>
            {s?.songs.map((x) => <option key={x.id} value={x.id}>{x.title || x.name}</option>)}
          </select>
        </div>
        {shown.length === 0 ? (
          <div className="empty"><p>{s ? 'No lyric clips here yet.' : 'Loading…'}</p></div>
        ) : (
          <div className="st-grid">
            {shown.map((c) => (
              <article key={c.id} className="st-clip">
                <div className="st-video">
                  {c.preview ? <video src={c.preview} controls preload="metadata" playsInline /> : <span>Making preview…</span>}
                  <span className="song-badge">🎵 {c.song.label} · Part {c.song.part}</span>
                </div>
                <div className="st-body">
                  <span className="st-title">{c.title}</span>
                  <span className="hint">{songName(c.song.songId)}{c.duration ? ` · ${Math.round(c.duration)} s` : ''} · {
                    c.status === 'posted' ? `Posted ${fmt(c.postedAt)}` : c.status === 'scheduled' ? `Goes out ${fmt(c.scheduledFor)}` : c.line ? 'In the posting plan' : c.status === 'ready' ? 'Approved — waiting for a slot' : `Made ${fmt(c.createdAt)}`}</span>
                  <div className="st-actions">
                    {c.watermarked === true ? <span className="chip chip-ok">Watermark ✓</span> : c.watermarked === false ? <span className="chip chip-danger">No watermark</span> : <span className="chip chip-warn">Adding watermark…</span>}
                    {c.postedTo.map((p) => <span key={p} className={`chip ${p === 'youtube' ? 'chip-yt' : 'chip-ig'}`}>Posted · {p === 'youtube' ? 'YouTube' : 'Instagram'}</span>)}
                  </div>
                  {c.status !== 'posted' && c.status !== 'scheduled' ? (
                    <div className="st-actions">
                      {['approval', 'confirm', 'on_hold'].includes(c.status) ? <button type="button" className="btn btn-primary" onClick={() => clipAct(c, 'approve')}>Approve</button> : null}
                      {c.status === 'ready' ? <button type="button" className="btn" onClick={() => clipAct(c, 'hold')}>Hold</button> : null}
                      <button type="button" className="btn btn-danger" onClick={() => clipAct(c, 'delete')}>Delete</button>
                    </div>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
