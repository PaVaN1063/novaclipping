'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAsk } from './Ask';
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
const MOOD: Record<string, string> = { love: '💗 Love', sad: '🌧 Sad', mass: '🔥 Mass', party: '🪩 Party', melody: '🎶 Melody', devotional: '🪔 Devotional', happy: '☀️ Happy' };
const BUSY: SongState[] = ['downloading', 'listening', 'making'];

const TABS: { key: string; label: string; statuses: string[] }[] = [
  { key: 'needs', label: 'Needs you', statuses: ['approval', 'confirm'] },
  { key: 'ready', label: 'Approved earlier', statuses: ['ready'] },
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
    default: return { text: `Done · ${x.made || x.total} clips`, tone: 'chip-ok' };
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
  const [mode, setMode] = useState<'file' | 'drive'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [upPct, setUpPct] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [edits, setEdits] = useState<Record<string, { native?: string; roman?: string }>>({});
  const [songFilter, setSongFilter] = useState('all');
  const [tab, setTab] = useState('needs');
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
      setFile(null); setMsg('Song added — you can follow it below.');
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); setUpPct(null); }
  }

  async function scan() {
    setBusy(true); setErr(''); setMsg('');
    try { await api('/api/songs', { action: 'scan' }); setMsg('Drive checked — new songs show up below.'); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function songAct(id: string, body: object, ok?: string) {
    try { await api(`/api/songs/${id}`, body); if (ok) setMsg(ok); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function remove(x: Song) {
    if (!(await ask({ title: 'Remove this song?', text: `“${x.title || x.name}” and its lyric clips that are not posted yet are deleted from the VM. Posted clips stay.`, ok: 'Remove', danger: true }))) return;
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
  const names = (ps: string[]) => ps.map((p) => (p === 'youtube' ? 'YouTube' : 'Instagram')).join(' + ');

  async function postNow(c: Clip) {
    if (clipDraft[c.id]) { setErr('Save or cancel the platform change on this clip first.'); return; }
    const where = clipWhere(c);
    if (!where.length) { setErr('Pick Instagram or YouTube for this clip first.'); return; }
    const at = when[c.id] ? new Date(when[c.id]) : null;
    if (at && (isNaN(at.getTime()) || at.getTime() < Date.now() + 60_000)) { setErr('Pick a time in the future.'); return; }
    const risks = where.map((p) => { const r = c.safety?.platforms?.[p]; return `${p === 'youtube' ? 'YouTube' : 'Instagram'}: ${r ? `${RISK[r.risk]} — ${r.effect}` : 'not checked'}`; }).join('\n');
    const goes = at ? `goes out ${fmt(at.toISOString())}` : 'goes out within about 5 minutes';
    if (!(await ask({ title: `${at ? 'Schedule' : 'Post'} to ${names(where)}?`, text: `“${c.title}” ${goes}.\n\n${risks}`, ok: at ? 'Schedule' : 'Post now', danger: where.some((p) => c.safety?.platforms?.[p]?.risk === 'high') }))) return;
    try {
      await api(`/api/library/${c.id}`, { action: 'post', force: true, at: at ? at.toISOString() : null });
      setMsg(at ? `Scheduled — it goes out ${fmt(at.toISOString())}.` : 'Queued — it goes out within minutes (5 minutes after the previous post).');
      setWhen((w) => { const n = { ...w }; delete n[c.id]; return n; });
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  // Posting settings: changes wait in a draft until you press Save.
  const saved = { platforms: s?.platforms || ['instagram'], on: !!s?.autoPost, risk: (s?.autoRisk || 'low') as 'low' | 'medium', sound: (s?.sound ?? 'dreamy') as Sound };
  const cur = draft || saved;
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
      setMsg(`Saved — this clip goes to ${next.length ? names(next) : 'nowhere (pick a platform)'}.`);
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function clipAct(c: Clip, action: 'approve' | 'delete' | 'hold') {
    if (action === 'delete' && !(await ask({ title: 'Delete this clip?', text: `“${c.title}” is deleted from the VM (frees its space).`, ok: 'Delete', danger: true }))) return;
    try {
      await api(`/api/library/${c.id}`, { action });
      setMsg(action === 'approve' ? 'Approved — it joins the posting plan (the other version of this part waits 2 days).' : action === 'hold' ? 'Put on hold.' : 'Deleted.');
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function saveEdit() {
    if (!editing) return;
    if (!editing.title.trim()) { setErr('The title can’t be empty.'); return; }
    setSaving(true); setErr('');
    try {
      await api(`/api/library/${editing.id}`, { action: 'edit', title: editing.title, description: editing.description, hashtags: editing.hashtags });
      setEditing(null); setMsg('Saved — the clip posts with your new title.');
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setSaving(false); }
  }

  const songName = (id: string) => { const x = s?.songs.find((y) => y.id === id); return x ? x.title || x.name : 'Removed song'; };
  const inTab = (c: Clip, key: string) => TABS.find((t) => t.key === key)!.statuses.includes(c.status);
  const counts = Object.fromEntries(TABS.map((t) => [t.key, (s?.clips || []).filter((c) => (songFilter === 'all' || c.song.songId === songFilter) && inTab(c, t.key)).length]));
  const shown = useMemo(() => (s?.clips || [])
    .filter((c) => (songFilter === 'all' || c.song.songId === songFilter) && TABS.find((t) => t.key === tab)!.statuses.includes(c.status))
    .sort((a, b) => a.song.songId === b.song.songId ? a.song.part - b.song.part || a.song.version.localeCompare(b.song.version) : b.createdAt.localeCompare(a.createdAt)), [s, songFilter, tab]);

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display">Songs</h1>
          <p className="muted">Give it a full video song. Nova writes the lyrics, picks 4 parts of up to 60 s and makes lyric clips — Telugu &amp; Hindi songs in both their own letters and English letters.</p>
        </div>
      </div>

      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner" role="status">{msg}</div> : null}
      {s && !s.gemini ? <div className="banner banner-warn">Add your Gemini key in <Link href="/settings#ai">Settings</Link> — Nova uses it to write the lyrics.</div> : null}
      {s?.drive.left?.length ? (
        <div className="banner banner-warn">
          Clips are made, but Drive did not let Nova delete {s.drive.left.length === 1 ? 'this song' : `these ${s.drive.left.length} songs`} (the robot account can’t delete files you own): <b>{s.drive.left.join(', ')}</b>. They are in <b>Songs / Clipped</b> — delete them there and empty the Drive trash to free the space. Tip: use <b>Upload a song</b> instead, then nothing is stored in Drive.
        </div>
      ) : null}

      <SongIdeas />

      {s ? (
        <section className="card">
          <div className="sg-settings">
            <div className="sg-setting">
              <span className="sg-label">Post lyric clips to</span>
              <div className="sg-toggles">
                <button type="button" className="toggle-btn ig" aria-pressed={cur.platforms.includes('instagram')} onClick={() => setDraft({ ...cur, platforms: flip(cur.platforms, 'instagram') })}>Instagram</button>
                <button type="button" className="toggle-btn yt" aria-pressed={cur.platforms.includes('youtube')} onClick={() => setDraft({ ...cur, platforms: flip(cur.platforms, 'youtube') })}>YouTube</button>
              </div>
              <span className="hint">Every clip uses this unless you change it on the clip.</span>
            </div>
            <div className="sg-setting">
              <span className="sg-label">Auto-post new clips</span>
              <div className="sg-when sg-wide" role="radiogroup" aria-label="Auto-post">
                <button type="button" role="radio" aria-checked={!cur.on} onClick={() => setDraft({ ...cur, on: false })}>Off — I post</button>
                <button type="button" role="radio" aria-checked={cur.on && cur.risk === 'low'} onClick={() => setDraft({ ...cur, on: true, risk: 'low' })}>Only safe</button>
                <button type="button" role="radio" aria-checked={cur.on && cur.risk === 'medium'} onClick={() => setDraft({ ...cur, on: true, risk: 'medium' })}>Safe + claims</button>
              </div>
              <span className="hint">
                {!cur.on ? 'Nothing posts by itself. Every clip waits for your Post now or Schedule.'
                  : cur.risk === 'low' ? 'Posts a clip only when the copyright check says Low risk on every platform you chose. Everything else waits for you.'
                  : 'Also posts when a claim is likely (the label may take the ad money, the video stays up). Clips likely to be blocked always wait for you.'}
                {cur.on ? ' One version of each part; the other version waits for you.' : ''}
              </span>
            </div>
            <div className="sg-setting">
              <span className="sg-label">Song sound</span>
              <div className="sg-when sg-wide" role="radiogroup" aria-label="Song sound">
                {SOUNDS.map((x) => (
                  <button key={x.id} type="button" role="radio" aria-checked={cur.sound === x.id} onClick={() => setDraft({ ...cur, sound: x.id })}>{x.label}</button>
                ))}
              </div>
              <span className="hint">{SOUNDS.find((x) => x.id === cur.sound)?.hint} Applies to clips made from now on; older clips stay as they are. Use it for songs you have the rights to.</span>
            </div>
          </div>
          {dirty ? (
            <div className="sg-save">
              <span className="hint">You have unsaved changes.</span>
              <button type="button" className="btn btn-ghost" disabled={savingSettings} onClick={() => setDraft(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={savingSettings} onClick={saveSettings}>{savingSettings ? 'Saving…' : 'Save'}</button>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="card" style={{ gap: 14 }}>
        <div className="seg" role="radiogroup" style={{ alignSelf: 'flex-start' }}>
          <button type="button" role="radio" aria-checked={mode === 'file'} onClick={() => setMode('file')} style={{ padding: '0 16px' }}>Upload a song</button>
          <button type="button" role="radio" aria-checked={mode === 'drive'} onClick={() => setMode('drive')} style={{ padding: '0 16px' }}>Google Drive</button>
        </div>
        {mode === 'file' ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <input className="input" type="file" accept="video/*,audio/*" style={{ flex: '1 1 260px' }} onChange={(e) => setFile(e.target.files?.[0] || null)} disabled={busy} />
            <button type="button" className="btn btn-primary" disabled={!file || busy} onClick={upload}>{upPct !== null ? `Uploading ${upPct}%` : 'Make lyric clips'}</button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <p className="hint" style={{ margin: 0 }}>
              Put full video songs in <b>Nova Clipping / Clipdose / Songs / Raw</b>. Nova checks every 30 minutes and makes one song at a time. When its clips are made, the song is <b>deleted for good</b> from Drive and the VM (after 3 failed tries it goes to <b>Failed</b>). Uploading saves more space: nothing is kept in Drive.
            </p>
            {s?.drive.connected ? (
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={scan}>{busy ? 'Checking…' : 'Check Drive now'}</button>
                <span className="hint">Last checked {s.drive.lastScanAt ? fmt(s.drive.lastScanAt) : 'not yet'}</span>
              </div>
            ) : <p className="hint" style={{ margin: 0 }}>Drive is not connected — see <Link href="/settings#drive">Settings</Link>.</p>}
            {s?.drive.lastError ? <span className="error" style={{ fontSize: 13 }}>Drive: {s.drive.lastError}</span> : null}
          </div>
        )}
      </section>

      {s?.songs.length ? (
        <section className="card" style={{ gap: 12 }}>
          <h2 style={{ fontSize: 18 }}>Songs</h2>
          {s.songs.map((x) => {
            const c = chip(x);
            const going = BUSY.includes(x.state) || x.redo.length > 0;
            return (
              <div key={x.id} className="st-job">
                <div className="st-job-head">
                  <span style={{ minWidth: 0 }}>
                    <strong>{x.from === 'drive' ? 'Google Drive' : 'Upload'}</strong> · <span className="muted">{x.title ? `${x.title}${x.movie ? ` · ${x.movie}` : ''}` : x.name}</span>
                  </span>
                  <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
                    <span className={`chip ${c.tone}`}>{c.text}</span>
                    {x.parts.length ? (
                      <button type="button" className="btn btn-ghost" style={{ minHeight: 32, fontSize: 13 }} aria-expanded={!!open[x.id]} onClick={() => setOpen((o) => ({ ...o, [x.id]: !o[x.id] }))}>
                        {open[x.id] ? 'Hide lyrics' : 'Lyrics'}
                      </button>
                    ) : null}
                  </span>
                </div>

                {x.language || x.mood ? (
                  <div className="st-actions">
                    {x.languageName || x.language ? <span className="chip">{x.languageName || x.language}</span> : null}
                    {x.mood ? <span className="chip chip-accent">{MOOD[x.mood] || x.mood}</span> : null}
                    {x.style ? <span className="chip" title="The look Nova picked for this mood">{x.style}</span> : null}
                    {x.duration ? <span className="hint">Song {mmss(x.duration)}</span> : null}
                  </div>
                ) : null}

                {x.state === 'failed' ? (
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                    <span className="error" style={{ fontSize: 13 }}><b>Error:</b> {x.error}</span>
                    <span style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn btn-primary" style={{ minHeight: 34, fontSize: 13 }} onClick={() => songAct(x.id, { action: 'retry' }, 'Trying again.')}>Retry</button>
                      <button type="button" className="btn btn-ghost" style={{ minHeight: 34, fontSize: 13 }} onClick={() => remove(x)}>Remove</button>
                    </span>
                  </div>
                ) : x.state === 'waiting' ? (
                  <>
                    <span className="progress"><span style={{ width: '0%' }} /></span>
                    <span className="hint">⏳ {x.why || 'Waiting for its turn'}</span>
                  </>
                ) : going ? (
                  <>
                    <span className="progress"><span style={{ width: `${pct(x)}%` }} /></span>
                    <span className="hint">{x.step || 'Working…'}</span>
                  </>
                ) : (
                  <span className="hint">{x.parts.length} parts · {s.clips.filter((y) => y.song.songId === x.id).length} clips — see them below{x.error ? ` · ${x.error}` : ''}</span>
                )}

                <SongTimes x={x} />

                {x.state === 'done' || x.state === 'waiting' ? (
                  <div className="st-actions">
                    {x.state === 'done' ? <button type="button" className="btn btn-ghost" style={{ minHeight: 32, fontSize: 13 }} onClick={() => { setSongFilter(x.id); setTab('needs'); document.getElementById('song-clips')?.scrollIntoView({ behavior: 'smooth' }); }}>Show its clips</button> : null}
                    <button type="button" className="btn btn-ghost" style={{ minHeight: 32, fontSize: 13 }} onClick={() => remove(x)}>Remove</button>
                  </div>
                ) : null}

                {open[x.id] ? (
                  <div className="song-lyrics">
                    {!x.canFix ? <p className="hint">The song file is deleted right after clipping (to save space), so parts can’t be re-made — add the song again if a lyric needs fixing.</p> : <p className="hint">Fix a wrong word, then press “Save &amp; make again” — only that part’s clips are re-made.</p>}
                    {x.parts.map((p) => (
                      <div key={p.n} className="song-part">
                        <div className="song-part-head">
                          <b>Part {p.n}</b><span className="hint">{mmss(p.start)}–{mmss(p.end)} · {Math.round(p.end - p.start)} s{p.n === 1 ? ' · chorus' : ''}</span>
                        </div>
                        {x.lines.slice(p.first, p.last + 1).map((l, k) => {
                          const i = p.first + k;
                          const e = edits[`${x.id}:${i}`] || {};
                          const two = x.language !== 'en';
                          return (
                            <div key={i} className="song-line">
                              <span className="hint song-time">{mmss(l.start)}</span>
                              <input className="input" value={e.native ?? l.native} aria-label={`Line ${i + 1}`}
                                onChange={(ev) => setEdits((c2) => ({ ...c2, [`${x.id}:${i}`]: { ...c2[`${x.id}:${i}`], native: ev.target.value } }))} />
                              {two ? (
                                <input className="input" value={e.roman ?? l.roman} aria-label={`Line ${i + 1} in English letters`}
                                  onChange={(ev) => setEdits((c2) => ({ ...c2, [`${x.id}:${i}`]: { ...c2[`${x.id}:${i}`], roman: ev.target.value } }))} />
                              ) : null}
                            </div>
                          );
                        })}
                        {x.canFix ? (
                          <div><button type="button" className="btn btn-primary" style={{ minHeight: 34, fontSize: 13 }} disabled={BUSY.includes(x.state) || x.redo.includes(p.n)} onClick={() => saveLyrics(x, p)}>
                            {x.redo.includes(p.n) ? 'Making again…' : `Save & make part ${p.n} again`}
                          </button></div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </section>
      ) : s ? (
        <section className="card"><div className="empty"><p>No songs yet — upload one or put it in Drive.</p></div></section>
      ) : null}

      <section className="card" style={{ gap: 14 }} id="song-clips">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
          <div className="st-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}>
                {t.label} <span className={`count${t.key === 'needs' && counts[t.key] ? ' hot' : ''}`}>{counts[t.key]}</span>
              </button>
            ))}
          </div>
          <select className="input" style={{ maxWidth: 260, minHeight: 36 }} value={songFilter} onChange={(e) => setSongFilter(e.target.value)} aria-label="Song">
            <option value="all">All songs</option>
            {s?.songs.map((x) => <option key={x.id} value={x.id}>{x.title || x.name}</option>)}
          </select>
        </div>
        {s?.times?.length ? (
          <div className="banner" role="note" style={{ margin: 0 }}>
            🕒 Approved song clips go out in the daily posting plan at the best times for Indian viewers: <b>{s.times.join(' · ')}</b>, taking turns with montages (stories on Mon / Wed / Fri)
            {s.nextTime ? <> — next post <b>{fmt(s.nextTime)}</b></> : null}. Change how many a day on the <Link href="/schedule">Schedule</Link> page.
          </div>
        ) : null}
        {shown.length === 0 ? (
          s ? <div className="empty"><p>Nothing here yet.</p></div> : <ClipGridSkeleton />
        ) : (
          <div className="st-grid">
            {shown.map((c) => (
              <article key={c.id} className="st-clip">
                <div className="st-video">
                  {c.preview ? <video src={c.preview} controls preload="metadata" playsInline /> : <span>Making preview…</span>}
                  <span className="song-badge">🎵 {c.song.label} · Part {c.song.part}</span>
                </div>
                <div className="st-body">
                  {editing?.id === c.id ? (
                    <div className="clip-edit">
                      <label className="hint" htmlFor={`t-${c.id}`}>Title <span style={{ float: 'right' }}>{editing.title.length}/100</span></label>
                      <input id={`t-${c.id}`} className="input" value={editing.title} maxLength={100} autoFocus
                        onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                        onKeyDown={(e) => { if (e.key === 'Enter') void saveEdit(); if (e.key === 'Escape') setEditing(null); }} />
                      <label className="hint" htmlFor={`d-${c.id}`}>Description</label>
                      <textarea id={`d-${c.id}`} className="input" rows={3} value={editing.description} maxLength={2000}
                        onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
                      <label className="hint" htmlFor={`h-${c.id}`}>Hashtags (space between)</label>
                      <input id={`h-${c.id}`} className="input" value={editing.hashtags}
                        onChange={(e) => setEditing({ ...editing, hashtags: e.target.value })} />
                      <div className="st-actions">
                        <button type="button" className="btn btn-primary" disabled={saving} onClick={saveEdit}>{saving ? 'Saving…' : 'Save'}</button>
                        <button type="button" className="btn btn-ghost" disabled={saving} onClick={() => setEditing(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <span className="st-title">{c.title}</span>
                  )}
                  <span className="hint">{songName(c.song.songId)}{c.duration ? ` · ${Math.round(c.duration)} s` : ''} · {
                    c.status === 'posted' ? `Posted ${fmt(c.postedAt)}` : c.status === 'scheduled' ? `🕒 Posts ${fmt(c.scheduledFor)}` : c.status === 'ready' ? '🕒 Ready — goes out in the daily plan' : `Made ${fmt(c.createdAt)}`}</span>
                  <div className="st-actions">
                    {c.watermarked === false ? <span className="chip chip-danger">No watermark</span> : c.watermarked !== true ? <span className="chip chip-warn">Adding watermark…</span> : null}
                    {c.postedTo.map((p) => <span key={p} className={`chip ${p === 'youtube' ? 'chip-yt' : 'chip-ig'}`}>Posted · {p === 'youtube' ? 'YouTube' : 'Instagram'}</span>)}
                    <CheckChip c={c} />
                  </div>
                  <CheckInfo c={c} />
                  {['approval', 'confirm', 'on_hold', 'ready'].includes(c.status) && editing?.id !== c.id ? (() => {
                    const ready = c.watermarked === true && c.safety?.status === 'done';
                    const picking = when[c.id] !== undefined;
                    const where = clipShown(c);
                    const changed = !!clipDraft[c.id] && !same(clipDraft[c.id], clipWhere(c));
                    return (
                      <div className="sg-section">
                        <div className="sg-row">
                          <span className="sg-mini">Post to</span>
                          <button type="button" className="plat ig" aria-pressed={where.includes('instagram')} onClick={() => setClipDraft((m) => ({ ...m, [c.id]: flip(where, 'instagram') }))}>Instagram</button>
                          <button type="button" className="plat yt" aria-pressed={where.includes('youtube')} onClick={() => setClipDraft((m) => ({ ...m, [c.id]: flip(where, 'youtube') }))}>YouTube</button>
                        </div>
                        {changed ? (
                          <div className="sg-save sm">
                            <button type="button" className="btn btn-ghost" onClick={() => setClipDraft((m) => { const n = { ...m }; delete n[c.id]; return n; })}>Cancel</button>
                            <button type="button" className="btn btn-primary" onClick={() => saveClipPlatforms(c)}>Save</button>
                          </div>
                        ) : null}
                        <div className="sg-row">
                          <span className="sg-mini">When</span>
                          <div className="sg-when" role="radiogroup" aria-label="When to post">
                            <button type="button" role="radio" aria-checked={!picking} onClick={() => setWhen((w) => { const n = { ...w }; delete n[c.id]; return n; })}>Now</button>
                            <button type="button" role="radio" aria-checked={picking} onClick={() => setWhen((w) => ({ ...w, [c.id]: w[c.id] ?? '' }))}>Pick a time</button>
                          </div>
                        </div>
                        {picking ? (
                          <input className="input" type="datetime-local" style={{ minHeight: 38, fontSize: 14 }} value={when[c.id] || ''}
                            onChange={(e) => setWhen((w) => ({ ...w, [c.id]: e.target.value }))} aria-label="Date and time to post" />
                        ) : null}
                        <div className="sg-actions">
                          <button type="button" className="btn btn-primary" disabled={!ready || !where.length || changed || (picking && !when[c.id])}
                            title={changed ? 'Save the platform change first' : c.watermarked !== true ? 'Ready once the watermark is on' : c.safety?.status !== 'done' ? 'Ready once the copyright check is done' : !where.length ? 'Pick Instagram or YouTube' : undefined}
                            onClick={() => postNow(c)}>{!ready ? 'Getting ready…' : picking ? 'Schedule' : 'Post now'}</button>
                          <button type="button" className="btn btn-ghost" aria-label="Edit title and description" title="Edit" onClick={() => setEditing({ id: c.id, title: c.title, description: c.description || '', hashtags: (c.hashtags || []).join(' ') })}>✎ Edit</button>
                          <button type="button" className="btn btn-ghost" aria-label="Delete clip" title="Delete" onClick={() => clipAct(c, 'delete')}>🗑</button>
                        </div>
                      </div>
                    );
                  })() : null}
                  {c.status === 'scheduled' && editing?.id !== c.id ? (
                    <div className="sg-actions">
                      <button type="button" className="btn btn-ghost" onClick={() => setEditing({ id: c.id, title: c.title, description: c.description || '', hashtags: (c.hashtags || []).join(' ') })}>✎ Edit</button>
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

const RISK: Record<'low' | 'medium' | 'high', string> = { low: '🟢 Low risk', medium: '🟠 Claim likely', high: '🔴 Likely blocked' };

/** The copyright / guidelines check of a song clip, as a chip. */
function CheckChip({ c }: { c: Clip }) {
  const k = c.safety;
  if (!k || k.status === 'pending' || k.status === 'checking') return <span className="chip chip-warn">{c.watermarked === true ? 'Checking copyright…' : 'Copyright check after the watermark'}</span>;
  if (k.status === 'failed') return <span className="chip chip-warn">Check failed — trying again</span>;
  const cls = k.verdict === 'pass' ? 'chip-ok' : k.verdict === 'warn' ? 'chip-warn' : 'chip-danger';
  return <span className={`chip ${cls}`} title={`Copyright ${k.copyright ?? '–'}/100 · Guidelines ${k.guidelines ?? '–'}/100`}>Safety {k.score ?? '–'}/100</span>;
}

/** What posting would likely do on each platform, and why. */
function CheckInfo({ c }: { c: Clip }) {
  const k = c.safety;
  if (!k || k.status !== 'done') return null;
  const rows = (['instagram', 'youtube'] as const).filter((p) => k.platforms?.[p]);
  const LVL = { low: 'Low risk', medium: 'Claim likely', high: 'Likely blocked' } as const;
  return (
    <div className="sg-risk">
      {k.heard ? <span className="why">🎵 {k.heard}</span> : null}
      {rows.map((p) => (
        <div key={p} className="r">
          <b>{p === 'youtube' ? 'YouTube' : 'Instagram'}</b>
          <span><span className={`lvl ${k.platforms![p]!.risk}`}>{LVL[k.platforms![p]!.risk]}</span> {k.platforms![p]!.effect}</span>
        </div>
      ))}
      {k.reasons.length ? <span className="why">{k.reasons.slice(0, 3).join(' · ')}</span> : null}
    </div>
  );
}
