'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAsk } from './Ask';
import { Fold, Folds } from './Accordion';
import ClipPic from './ClipPic';
import { IconUpload, IconX } from './Icons';
import { CreateTabs } from './PageTabs';
import { ClipGridSkeleton } from './Skeleton';
import SongIdeas from './SongIdeas';

type Line = { start: number; end: number; native: string; roman: string };
type Part = { n: number; first: number; last: number; start: number; end: number };
type SongState = 'waiting' | 'downloading' | 'listening' | 'making' | 'done' | 'failed';
type Song = {
  id: string; name: string; from: 'drive' | 'upload'; channel: string | null; state: SongState;
  step: string | null; why: string | null; title: string | null; movie: string | null; language: string | null; languageName: string | null;
  mood: string | null; style: string | null; lines: Line[]; parts: Part[]; made: number; total: number; redo: number[];
  tries: number; error: string | null; createdAt: string; startedAt: string | null; doneAt: string | null; canFix: boolean; duration: number | null;
};
type Risk = { risk: 'low' | 'medium' | 'high'; effect: string };
type Check = {
  status: 'pending' | 'checking' | 'done' | 'failed'; score: number | null; verdict: 'pass' | 'warn' | 'fail' | null; copyright: number | null; guidelines: number | null;
  reasons: string[]; platforms: { youtube?: Risk; instagram?: Risk } | null; heard: string | null;
};
type Clip = {
  id: string; title: string; description: string; hashtags: string[]; duration: number | null; status: string; createdAt: string; scheduledFor: string | null; postedAt: string | null;
  postedTo: string[]; line: boolean; watermarked: boolean | null; preview: string | null;
  song: { songId: string; part: number; version: string; label: string };
  safety: Check | null;
  platforms: string[] | null; // this clip's own choice (null = the page's)
};
type State = { songs: Song[]; clips: Clip[]; drive: { connected: boolean; lastScanAt: string | null; lastError: string | null; left?: string[] }; gemini: boolean; autoPost: boolean; autoRisk: 'low' | 'medium'; sound?: Sound; platforms: string[]; times?: string[]; nextTime?: string };
type Sound = 'off' | 'echo' | 'reverb' | 'hall' | 'dreamy';
const SOUNDS: { id: Sound; label: string; hint: string }[] = [
  { id: 'off', label: 'Original', hint: 'The song as it is, no effect.' },
  { id: 'echo', label: 'Echo', hint: 'A clean double echo; vocals stay clear.' },
  { id: 'reverb', label: 'Reverb', hint: 'A warm room: a soft tail behind every word.' },
  { id: 'hall', label: 'Big hall', hint: 'A bigger, longer space, like a concert hall.' },
  { id: 'dreamy', label: 'Dreamy', hint: 'Reverb plus echo with a soft, airy top. The most effect.' },
];

// India time, 12-hour clock, same as Studio: "Wed, 2 Dec, 5:22 pm"
const fmt = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
function took(ms: number) {
  const t = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return [h ? `${h} hr` : '', h || m ? `${m} min` : '', `${sec} sec`].filter(Boolean).join(' ');
}
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const MOOD: Record<string, string> = { love: 'love', sad: 'sad', mass: 'mass', party: 'party', melody: 'melody', devotional: 'devotional', happy: 'happy' };
const BUSY: SongState[] = ['downloading', 'listening', 'making'];

const TABS: { key: string; label: string; statuses: string[] }[] = [
  { key: 'all', label: 'All clips', statuses: ['approval', 'confirm', 'ready', 'scheduled', 'posted', 'on_hold'] },
  { key: 'needs', label: 'Needs you', statuses: ['approval', 'confirm'] },
  { key: 'ready', label: 'Ready', statuses: ['ready'] },
  { key: 'scheduled', label: 'Scheduled', statuses: ['scheduled'] },
  { key: 'posted', label: 'Posted', statuses: ['posted'] },
  { key: 'hold', label: 'On hold', statuses: ['on_hold'] },
];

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

/** What the chip on a song says. */
function chip(x: Song): { text: string; tone: string } {
  if (x.redo.length) return { text: `Re-making part ${x.redo.join(', ')}`, tone: 'chip-accent' };
  switch (x.state) {
    case 'waiting': return { text: 'Waiting', tone: 'chip-warn' };
    case 'downloading': return { text: 'Downloading', tone: 'chip-accent' };
    case 'listening': return { text: 'Writing lyrics', tone: 'chip-accent' };
    case 'making': return { text: `Making ${Math.min(x.made + 1, x.total)}/${x.total}`, tone: 'chip-accent' };
    case 'failed': return { text: 'Failed', tone: 'chip-danger' };
    default: return { text: `${x.made || x.total} clips ready`, tone: 'chip-ok' };
  }
}

/** Progress for the bar: download 0–5 %, lyrics 5–15 %, clips 15–100 %. */
function pct(x: Song) {
  if (x.state === 'downloading') return 3;
  if (x.state === 'listening') return 10;
  if (x.state === 'making' && x.total) return 15 + Math.round((x.made / x.total) * 85);
  return 0;
}

function SongTimes({ x }: { x: Song }) {
  const live = x.state === 'waiting' || BUSY.includes(x.state);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!live) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [live]);
  const start = x.startedAt ? Date.parse(x.startedAt) : null;
  const end = x.doneAt ? Date.parse(x.doneAt) : null;
  return (
    <div className="st-times">
      <span><b>Added</b> {fmt(x.createdAt)}</span>
      {x.startedAt && x.state !== 'waiting' ? <span><b>Started</b> {fmt(x.startedAt)}</span> : null}
      {x.state === 'done' && x.doneAt ? <span><b>Completed</b> {fmt(x.doneAt)}</span> : null}
      {start && end && x.state === 'done' ? <span><b>Time taken</b> {took(end - start)}</span>
        : start && BUSY.includes(x.state) ? <span><b>Running for</b> {took(now - start)}</span>
        : x.state === 'waiting' ? <span><b>Waiting for</b> {took(now - Date.parse(x.createdAt))}</span> : null}
      {x.tries > 0 && x.state !== 'done' ? <span><b>Tries</b> {x.tries} of 3</span> : null}
    </div>
  );
}

export default function SongsApp() {
  const ask = useAsk();
  const [s, setS] = useState<State | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [upPct, setUpPct] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [cur, setCur] = useState<string | null>(null); // the clip open in the side panel
  const [edits, setEdits] = useState<Record<string, { native?: string; roman?: string }>>({});
  const [tab, setTab] = useState('all');
  const [editing, setEditing] = useState<{ id: string; title: string; description: string; hashtags: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [when, setWhen] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<{ platforms: string[]; on: boolean; risk: 'low' | 'medium'; sound: Sound } | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [clipDraft, setClipDraft] = useState<Record<string, string[]>>({});

  const load = useCallback(async () => {
    try { setS(await api<State & { ok: boolean }>('/api/songs')); setErr(''); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // /songs?clip=<id> (from Home and the schedule) opens that clip
  useEffect(() => { const id = new URLSearchParams(window.location.search).get('clip'); if (id) setCur(id); }, []);
  const working = !!s?.songs.some((x) => x.state === 'waiting' || BUSY.includes(x.state) || x.redo.length);
  useEffect(() => { const t = setInterval(load, working ? 4000 : 20000); return () => clearInterval(t); }, [load, working]);

  async function upload() {
    if (!file) return;
    setBusy(true); setErr(''); setMsg('');
    try {
      const { id } = await api<{ ok: boolean; id: string }>('/api/uploads', { fileName: file.name, size: file.size });
      const { url } = await api<{ ok: boolean; url: string }>(`/api/uploads/${id}/upload-url`);
      setUpPct(0);
      await putFile(url, file, setUpPct);
      await api('/api/songs', { action: 'add', uploadId: id, name: file.name });
      setFile(null); setMsg('Song added. You can follow it below.');
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); setUpPct(null); }
  }

  async function scan() {
    setBusy(true); setErr(''); setMsg('');
    try { await api('/api/songs', { action: 'scan' }); setMsg('Drive checked. New songs show up below.'); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function songAct(id: string, body: object, ok?: string) {
    try { await api(`/api/songs/${id}`, body); if (ok) setMsg(ok); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function remove(x: Song) {
    if (!(await ask({ title: 'Remove this song?', text: `“${x.title || x.name}” and its lyric clips that are not posted yet are deleted from the server. Posted clips stay.`, ok: 'Remove', danger: true }))) return;
    await songAct(x.id, { action: 'remove' }, 'Song removed.');
  }

  async function saveLyrics(x: Song, p: Part) {
    const lines = [];
    for (let i = p.first; i <= p.last; i++) { const e = edits[`${x.id}:${i}`]; if (e) lines.push({ i, ...e }); }
    if (!lines.length) { setMsg('Nothing changed in this part.'); return; }
    await songAct(x.id, { action: 'lyrics', part: p.n, lines }, `Part ${p.n} will be made again with your lyrics.`);
    setEdits((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => !k.startsWith(`${x.id}:`))));
  }

  /** Where this clip goes: its own choice, else the choice at the top of the page. */
  const clipWhere = (c: Clip) => ((c.platforms ?? s?.platforms ?? ['instagram']).filter((p) => p === 'youtube' || p === 'instagram')) as ('youtube' | 'instagram')[];
  const clipShown = (c: Clip) => (clipDraft[c.id] ?? clipWhere(c)) as ('youtube' | 'instagram')[];
  const names = (ps: string[]) => ps.map((p) => (p === 'youtube' ? 'YouTube' : 'Instagram')).join(' and ');

  async function postNow(c: Clip) {
    if (clipDraft[c.id]) { setErr('Save or cancel the platform change on this clip first.'); return; }
    const where = clipWhere(c);
    if (!where.length) { setErr('Pick Instagram or YouTube for this clip first.'); return; }
    const at = when[c.id] ? new Date(when[c.id]) : null;
    if (at && (isNaN(at.getTime()) || at.getTime() < Date.now() + 60_000)) { setErr('Pick a time in the future.'); return; }
    const risks = where.map((p) => { const r = c.safety?.platforms?.[p]; return `${p === 'youtube' ? 'YouTube' : 'Instagram'}: ${r ? `${RISK[r.risk]}, ${r.effect}` : 'not checked'}`; }).join('\n');
    const goes = at ? `goes out ${fmt(at.toISOString())}` : 'goes out within about 5 minutes';
    if (!(await ask({ title: `${at ? 'Schedule' : 'Post'} to ${names(where)}?`, text: `“${c.title}” ${goes}.\n\n${risks}`, ok: at ? 'Schedule' : 'Post now', danger: where.some((p) => c.safety?.platforms?.[p]?.risk === 'high') }))) return;
    try {
      await api(`/api/library/${c.id}`, { action: 'post', force: true, at: at ? at.toISOString() : null });
      setMsg(at ? `Scheduled. It goes out ${fmt(at.toISOString())}.` : 'It goes out within minutes.');
      setWhen((w) => { const n = { ...w }; delete n[c.id]; return n; });
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  // Posting settings: changes wait in a draft until you press Save.
  const saved = { platforms: s?.platforms || ['instagram'], on: !!s?.autoPost, risk: (s?.autoRisk || 'low') as 'low' | 'medium', sound: (s?.sound ?? 'dreamy') as Sound };
  const cfg = draft || saved;
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const dirty = !!draft && (!same(draft.platforms, saved.platforms) || draft.on !== saved.on || draft.risk !== saved.risk || draft.sound !== saved.sound);
  const flip = (list: string[], p: string) => (list.includes(p) ? list.filter((y) => y !== p) : [...list, p]);

  async function saveSettings() {
    if (!draft) return;
    setSavingSettings(true);
    try {
      await api('/api/songs', { action: 'settings', platforms: draft.platforms, on: draft.on, autoRisk: draft.risk, sound: draft.sound });
      setMsg(`Saved. Lyric clips go to ${draft.platforms.length ? names(draft.platforms) : 'nowhere (pick a platform)'}; auto-post is ${draft.on ? 'on' : 'off'}.`);
      setDraft(null);
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setSavingSettings(false); }
  }

  async function saveClipPlatforms(c: Clip) {
    const next = clipDraft[c.id];
    if (!next) return;
    try {
      await api('/api/songs', { action: 'clipPlatforms', clipId: c.id, platforms: next });
      setClipDraft((m) => { const n = { ...m }; delete n[c.id]; return n; });
      setMsg(`Saved. This clip goes to ${next.length ? names(next) : 'nowhere (pick a platform)'}.`);
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function clipAct(c: Clip, action: 'approve' | 'delete' | 'hold') {
    if (action === 'delete' && !(await ask({ title: 'Delete this clip?', text: `“${c.title}” is deleted from the server.`, ok: 'Delete', danger: true }))) return;
    try {
      await api(`/api/library/${c.id}`, { action });
      setMsg(action === 'approve' ? 'Approved. Nova posts it at a good time (the other version of this part waits 2 days).' : action === 'hold' ? 'Put on hold.' : 'Deleted.');
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function saveEdit() {
    if (!editing) return;
    if (!editing.title.trim()) { setErr('The title can’t be empty.'); return; }
    setSaving(true); setErr('');
    try {
      await api(`/api/library/${editing.id}`, { action: 'edit', title: editing.title, description: editing.description, hashtags: editing.hashtags });
      setEditing(null); setMsg('Saved. The clip posts with your new title.');
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setSaving(false); }
  }

  const counts = Object.fromEntries(TABS.map((t) => [t.key, (s?.clips || []).filter((c) => t.statuses.includes(c.status)).length]));
  const byPart = (a: Clip, b: Clip) => a.song.part - b.song.part || a.song.version.localeCompare(b.song.version);
  const shown = useMemo(() => (s?.clips || []).filter((c) => TABS.find((t) => t.key === tab)!.statuses.includes(c.status)), [s, tab]);
  const known = new Set((s?.songs || []).map((x) => x.id));
  const loose = shown.filter((c) => !known.has(c.song.songId)).sort(byPart); // clips whose song was removed
  const songs = (s?.songs || []).filter((x) => tab === 'all' || shown.some((c) => c.song.songId === x.id));
  const open = shown.find((c) => c.id === cur) || null;

  const pick = (c: Clip) => (
    <button key={c.id} type="button" className="pick" aria-pressed={cur === c.id} onClick={() => { setCur(c.id); setEditing(null); }}>
      <ClipPic src={c.preview} len={c.duration} />
      <span className="pick-t">Part {c.song.part}</span>
      <span className="pick-n">{c.song.label}</span>
      <SafeTag c={c} />
    </button>
  );

  const songCard = (x: Song) => {
    const c = chip(x);
    const going = BUSY.includes(x.state) || x.redo.length > 0;
    const mine = shown.filter((y) => y.song.songId === x.id).sort(byPart);
    const info = [x.languageName || x.language, x.mood ? MOOD[x.mood] || x.mood : '', x.movie, x.duration ? mmss(x.duration) : ''].filter(Boolean).join(', ');
    return (
      <article key={x.id} className="card song" style={{ paddingBottom: 8 }}>
        <div className="row wrap" style={{ justifyContent: 'space-between' }}>
          <div className="grow"><h2 style={{ fontSize: 22 }}>{x.title || x.name}</h2>{info ? <p className="hint" style={{ marginTop: 4 }}>{info}</p> : null}</div>
          <span className="row"><span className={`chip ${c.tone}`}>{c.text}</span>
            {x.state === 'failed' ? <button type="button" className="btn btn-primary" onClick={() => songAct(x.id, { action: 'retry' }, 'Trying again.')}>Try again</button> : null}
            {x.state === 'done' || x.state === 'waiting' || x.state === 'failed' ? <button type="button" className="btn btn-text" onClick={() => remove(x)}>Remove</button> : null}
          </span>
        </div>
        {x.state === 'failed' ? <p className="error">{x.error}</p> : x.state === 'waiting' ? <p className="hint">{x.why || 'Waiting for its turn'}</p> : going ? (
          <div className="col" style={{ gap: 8 }}><span className="progress" style={{ flex: 'none' }}><span style={{ width: `${pct(x)}%` }} /></span><span className="hint">{x.step || 'Working…'}</span></div>
        ) : null}
        {mine.length ? <div className="picks song-picks">{mine.map(pick)}</div> : x.state === 'done' && !going ? <p className="hint">Its clips are deleted from the server.</p> : null}
        <Folds plain>
          {x.parts.length ? (
            <Fold id={`lyrics-${x.id}`} title="Lyrics" meta={x.canFix ? 'Fix a wrong word here' : `${x.lines.length} lines`}>
              <p className="hint">{x.canFix ? 'Fix a wrong word, then save. Only that part’s clips are made again.' : 'The song file is deleted after clipping to save space, so parts can’t be made again. Add the song again if a word needs fixing.'}</p>
              {x.parts.map((p) => (
                <div key={p.n} className="song-part">
                  <div className="row"><b style={{ fontWeight: 550 }}>Part {p.n}</b><span className="hint num">{mmss(p.start)} to {mmss(p.end)}</span></div>
                  {x.lines.slice(p.first, p.last + 1).map((l, k) => {
                    const i = p.first + k;
                    const e = edits[`${x.id}:${i}`] || {};
                    return (
                      <div key={i} className="song-line">
                        <span className="hint song-time">{mmss(l.start)}</span>
                        <input className="input" value={e.native ?? l.native} aria-label={`Line ${i + 1}`} disabled={!x.canFix}
                          onChange={(ev) => setEdits((c2) => ({ ...c2, [`${x.id}:${i}`]: { ...c2[`${x.id}:${i}`], native: ev.target.value } }))} />
                        {x.language !== 'en' ? (
                          <input className="input" value={e.roman ?? l.roman} aria-label={`Line ${i + 1} in English letters`} disabled={!x.canFix}
                            onChange={(ev) => setEdits((c2) => ({ ...c2, [`${x.id}:${i}`]: { ...c2[`${x.id}:${i}`], roman: ev.target.value } }))} />
                        ) : null}
                      </div>
                    );
                  })}
                  {x.canFix ? <button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} disabled={BUSY.includes(x.state) || x.redo.includes(p.n)} onClick={() => saveLyrics(x, p)}>{x.redo.includes(p.n) ? 'Making it again…' : 'Save and make this part again'}</button> : null}
                </div>
              ))}
            </Fold>
          ) : null}
          <Fold id={`times-${x.id}`} title="Details" meta={x.from === 'drive' ? 'From Google Drive' : 'Uploaded'}>
            <SongTimes x={x} />
            {x.style ? <p className="hint">Look: {x.style}</p> : null}
            {x.error && x.state !== 'failed' ? <p className="hint">{x.error}</p> : null}
          </Fold>
        </Folds>
      </article>
    );
  };

  return (
    <>
      <header className="page-head">
        <h1>Turn a song into lyric clips</h1>
        <CreateTabs at="/songs" />
      </header>

      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner banner-ok" role="status">{msg}</div> : null}
      {s && !s.gemini ? <div className="banner banner-warn"><span>Add your Gemini key in <Link href="/settings#ai">Settings</Link>. Nova uses it to write the lyrics.</span></div> : null}
      {s?.drive.left?.length ? (
        <div className="banner banner-warn"><span>The clips are made, but Google Drive did not let Nova delete {s.drive.left.length === 1 ? 'this song' : `these ${s.drive.left.length} songs`}: {s.drive.left.join(', ')}. Delete them yourself in Songs / Clipped, and empty the Drive trash.</span></div>
      ) : null}

      <section className="card" style={{ padding: 18 }}>
        <div className="row wrap">
          <div className="grow" style={{ minWidth: 240, paddingLeft: 8 }}>
            {file ? <p className="truncate" style={{ fontWeight: 550 }}>{file.name}</p> : <><p style={{ fontWeight: 550 }}>Add a full video song</p><p className="hint">Nova picks 4 parts, writes the lyrics and adds the effects.</p></>}
          </div>
          {file ? (
            <>
              {!busy ? <button type="button" className="icon-btn" aria-label="Remove this file" onClick={() => setFile(null)}><IconX /></button> : null}
              <button type="button" className="btn btn-primary btn-lg" disabled={busy} onClick={upload}>{upPct !== null ? `Uploading ${upPct}%` : busy ? 'Starting…' : 'Make lyric clips'}</button>
            </>
          ) : (
            <>
              {s?.drive.connected ? <button type="button" className="btn btn-ghost btn-lg" disabled={busy} onClick={scan}>{busy ? 'Checking…' : 'Check Google Drive'}</button> : null}
              <label className="btn btn-primary btn-lg"><IconUpload /> Upload a song<input type="file" accept="video/*,audio/*" className="sr-only" onChange={(e) => { setFile(e.target.files?.[0] || null); e.target.value = ''; }} /></label>
            </>
          )}
        </div>
      </section>

      {s?.clips.length ? (
        <div className="tabs" role="tablist" aria-label="Song clips by status">
          {TABS.map((t) => <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => { setTab(t.key); setCur(null); }}>{t.label} <b className={t.key === 'needs' && counts[t.key] ? 'hot' : ''}>{counts[t.key]}</b></button>)}
        </div>
      ) : null}

      <section className="split">
        <div className="split-main">
          {!s ? <ClipGridSkeleton n={4} /> : songs.map(songCard)}
          {loose.length ? <article className="card"><h2 style={{ fontSize: 22 }}>From removed songs</h2><div className="picks song-picks">{loose.map(pick)}</div></article> : null}
          {s && !songs.length && !loose.length ? <div className="empty"><p>{s.songs.length ? 'No song clips here.' : 'No songs yet. Upload one, or put it in Songs / Raw in your Google Drive.'}</p></div> : null}
        </div>

        {open ? (
          <>
            <button type="button" className="side-scrim" aria-label="Close" onClick={() => setCur(null)} />
            <aside className="card side open" aria-label="Chosen song clip">{panel(open)}</aside>
          </>
        ) : null}
      </section>

      <Folds label="More about songs">
        <SongIdeas />
        {s ? (
          <Fold id="songs-posting" title="How songs are posted" meta={`${!saved.on ? 'You post them yourself' : saved.risk === 'low' ? 'Only the safe ones, by itself' : 'Safe ones and likely claims, by itself'}, ${saved.platforms.length ? names(saved.platforms) : 'no platform picked'}`}>
            <div className="form-grid">
              <label className="field"><span>Post by itself</span>
                <select className="select" value={!cfg.on ? 'off' : cfg.risk} onChange={(e) => setDraft({ ...cfg, on: e.target.value !== 'off', risk: e.target.value === 'medium' ? 'medium' : 'low' })}>
                  <option value="off">Never, I post</option>
                  <option value="low">Only the safe ones</option>
                  <option value="medium">Safe ones and likely claims</option>
                </select>
              </label>
              <label className="field"><span>Post to</span>
                <select className="select" value={[...cfg.platforms].sort().join(',')} onChange={(e) => setDraft({ ...cfg, platforms: e.target.value ? e.target.value.split(',') : [] })}>
                  <option value="instagram,youtube">Instagram and YouTube</option>
                  <option value="instagram">Only Instagram</option>
                  <option value="youtube">Only YouTube</option>
                  <option value="">Nowhere for now</option>
                </select>
              </label>
              <label className="field"><span>Song sound</span>
                <select className="select" value={cfg.sound} onChange={(e) => setDraft({ ...cfg, sound: e.target.value as Sound })}>{SOUNDS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
              </label>
            </div>
            <p className="hint">
              {!cfg.on ? 'Nothing posts by itself.' : cfg.risk === 'low' ? 'Posts a clip only when the copyright check says low risk on every platform you chose.' : 'Also posts when a claim is likely: the label may take the ad money, the video stays up. Clips likely to be blocked always wait for you.'}{cfg.on ? ' One version of each part goes out; the other waits for you.' : ''} {SOUNDS.find((x) => x.id === cfg.sound)?.hint} The sound applies to clips made from now on.
            </p>
            {s.times?.length ? <p className="hint">Best times: {s.times.join(', ')}.{s.nextTime ? ` Next post: ${fmt(s.nextTime)}.` : ''} Change how many a day in the <Link href="/schedule">schedule</Link>.</p> : null}
            {dirty ? <div className="row wrap"><button type="button" className="btn btn-primary" disabled={savingSettings} onClick={saveSettings}>{savingSettings ? 'Saving…' : 'Save'}</button><button type="button" className="btn btn-text" disabled={savingSettings} onClick={() => setDraft(null)}>Cancel</button></div> : null}
          </Fold>
        ) : null}
        {s ? (
          <Fold id="songs-drive" title="Songs from Google Drive" meta={!s.drive.connected ? 'Not connected' : s.drive.lastError ? <span style={{ color: 'var(--warn)' }}>Needs a look</span> : `Last checked ${s.drive.lastScanAt ? fmt(s.drive.lastScanAt) : 'not yet'}`}>
            <p>Put full video songs in Nova Clipping / Clipdose / Songs / Raw. Nova looks every 30 minutes and makes one song at a time.</p>
            <p className="hint">When its clips are made, the song is deleted for good from Drive and the server. After 3 failed tries it goes to the Failed folder.</p>
            {!s.drive.connected ? <p><Link href="/settings#drive">Connect Google Drive</Link></p> : null}
            {s.drive.lastError ? <p className="error">{s.drive.lastError}</p> : null}
          </Fold>
        ) : null}
      </Folds>
    </>
  );

  /** The chosen clip: watch it, check the copyright risk, post it. */
  function panel(c: Clip) {
    const name = s?.songs.find((y) => y.id === c.song.songId);
    const waiting = ['approval', 'confirm', 'on_hold', 'ready'].includes(c.status);
    const ready = c.watermarked === true && c.safety?.status === 'done';
    const where = clipShown(c);
    const changed = !!clipDraft[c.id] && !same(clipDraft[c.id], clipWhere(c));
    const k = c.safety;
    const editNow = editing?.id === c.id ? editing : { id: c.id, title: c.title, description: c.description || '', hashtags: (c.hashtags || []).join(' ') };
    return (
      <>
        <div className="row" style={{ marginBottom: 12, alignItems: 'flex-start' }}>
          <div className="grow">
            <h2 style={{ fontSize: 20 }}>{c.title}</h2>
            <p className="hint" style={{ marginTop: 6 }}>{name ? `${name.title || name.name}, ` : ''}part {c.song.part}, {c.song.label}. {c.status === 'posted' ? `Posted ${fmt(c.postedAt)} to ${names(c.postedTo)}` : c.status === 'scheduled' ? `Goes out ${fmt(c.scheduledFor)}` : c.status === 'ready' ? 'Approved, Nova picks the time' : c.status === 'on_hold' ? 'On hold' : 'Needs a yes'}</p>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => setCur(null)}><IconX /></button>
        </div>
        {c.preview ? <video key={c.id} className="side-video" src={`${c.preview}#t=0.6`} controls playsInline preload="metadata" /> : <div className="empty"><p>The preview is being made.</p></div>}
        {waiting ? (
          <div className="row wrap" style={{ margin: '16px 0 8px' }}>
            <button type="button" className="btn btn-primary grow" disabled={!ready || !where.length || changed} onClick={() => postNow(c)}>{!ready ? 'Getting ready…' : when[c.id] ? 'Post at that time' : 'Post it'}</button>
            {c.status !== 'ready' ? <button type="button" className="btn btn-ghost" disabled={!ready} onClick={() => clipAct(c, 'approve')}>Nova picks the time</button> : null}
          </div>
        ) : null}
        <Folds plain>
          <Fold id="song-check" title="Copyright check" meta={<span style={k?.verdict && k.verdict !== 'pass' ? { color: 'var(--warn)' } : undefined}>{!k || k.status === 'pending' || k.status === 'checking' ? 'Checking now' : k.status === 'failed' ? 'Tries again soon' : `${k.verdict === 'pass' ? 'Safe' : k.verdict === 'warn' ? 'Warning' : 'Not safe'}, ${k.score ?? '–'} of 100`}</span>}>
            <CheckInfo c={c} />
            {c.watermarked === false ? <p className="hint">The watermark could not be added.</p> : c.watermarked !== true ? <p className="hint">The watermark is being added.</p> : null}
          </Fold>
          {waiting ? (
            <Fold id="song-where" title="Post to" meta={where.length ? names(where) : 'Nowhere yet'}>
              <div className="row wrap">
                <button type="button" className="toggle-btn ig" aria-pressed={where.includes('instagram')} onClick={() => setClipDraft((m) => ({ ...m, [c.id]: flip(where, 'instagram') }))}>Instagram</button>
                <button type="button" className="toggle-btn yt" aria-pressed={where.includes('youtube')} onClick={() => setClipDraft((m) => ({ ...m, [c.id]: flip(where, 'youtube') }))}>YouTube</button>
              </div>
              {changed ? <div className="row"><button type="button" className="btn btn-primary" onClick={() => saveClipPlatforms(c)}>Save</button><button type="button" className="btn btn-text" onClick={() => setClipDraft((m) => { const n = { ...m }; delete n[c.id]; return n; })}>Cancel</button></div> : null}
            </Fold>
          ) : null}
          {waiting ? (
            <Fold id="song-time" title="Post at another time" meta={when[c.id] ? fmt(new Date(when[c.id]).toISOString()) : 'As soon as possible'}>
              <label className="field"><span>Day and time</span><input className="input" type="datetime-local" value={when[c.id] || ''} onChange={(e) => setWhen((w) => ({ ...w, [c.id]: e.target.value }))} /></label>
            </Fold>
          ) : null}
          {waiting || c.status === 'scheduled' ? (
            <Fold id="song-text" title="Title and text" meta="Written by Nova">
              <label className="field"><span>Title</span><input className="input" value={editNow.title} maxLength={100} onChange={(e) => setEditing({ ...editNow, title: e.target.value })} /></label>
              <label className="field"><span>Description</span><textarea className="textarea" rows={3} value={editNow.description} maxLength={2000} onChange={(e) => setEditing({ ...editNow, description: e.target.value })} /></label>
              <label className="field"><span>Hashtags</span><input className="input" value={editNow.hashtags} onChange={(e) => setEditing({ ...editNow, hashtags: e.target.value })} /></label>
              {editing?.id === c.id ? <div className="row"><button type="button" className="btn btn-primary" disabled={saving} onClick={saveEdit}>{saving ? 'Saving…' : 'Save'}</button><button type="button" className="btn btn-text" disabled={saving} onClick={() => setEditing(null)}>Cancel</button></div> : null}
            </Fold>
          ) : null}
          {waiting ? (
            <Fold id="song-more" title="More" meta="Hold, delete">
              <div className="row wrap">
                {c.status !== 'on_hold' ? <button type="button" className="btn btn-ghost" onClick={() => clipAct(c, 'hold')}>Put on hold</button> : null}
                <button type="button" className="btn btn-text" style={{ color: 'var(--danger)' }} onClick={() => clipAct(c, 'delete')}>Delete</button>
              </div>
            </Fold>
          ) : null}
        </Folds>
      </>
    );
  }
}

const RISK: Record<'low' | 'medium' | 'high', string> = { low: 'Low risk', medium: 'Claim likely', high: 'Likely blocked' };

/** One word on each part: safe, or what may happen. */
function SafeTag({ c }: { c: Clip }) {
  if (c.status === 'posted') return <span className="chip pick-tag">Posted</span>;
  if (c.status === 'scheduled') return <span className="chip chip-accent pick-tag">Scheduled</span>;
  const k = c.safety;
  if (!k || k.status !== 'done') return <span className="chip pick-tag">Checking</span>;
  const worst = (['high', 'medium', 'low'] as const).find((r) => Object.values(k.platforms || {}).some((x) => x?.risk === r)) || (k.verdict === 'pass' ? 'low' : k.verdict === 'warn' ? 'medium' : 'high');
  return <span className={`chip pick-tag ${worst === 'low' ? 'chip-ok' : worst === 'medium' ? 'chip-warn' : 'chip-danger'}`}>{worst === 'low' ? 'Safe' : worst === 'medium' ? 'May get a claim' : 'May be blocked'}</span>;
}

/** What posting would likely do on each platform, and why. */
function CheckInfo({ c }: { c: Clip }) {
  const k = c.safety;
  if (!k || k.status !== 'done') return null;
  const rows = (['instagram', 'youtube'] as const).filter((p) => k.platforms?.[p]);
  const LVL = { low: 'Low risk', medium: 'Claim likely', high: 'Likely blocked' } as const;
  return (
    <div className="sg-risk">
      {k.heard ? <span className="why">Song heard: {k.heard}</span> : null}
      {rows.map((p) => (
        <div key={p} className="r">
          <b>{p === 'youtube' ? 'YouTube' : 'Instagram'}</b>
          <span><span className={`lvl ${k.platforms![p]!.risk}`}>{LVL[k.platforms![p]!.risk]}</span> {k.platforms![p]!.effect}</span>
        </div>
      ))}
      {k.reasons.length ? <span className="why">{k.reasons.slice(0, 3).join('. ')}</span> : null}
    </div>
  );
}
