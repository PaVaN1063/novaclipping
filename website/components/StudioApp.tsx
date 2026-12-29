'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JobDetails, { DetailsToggle } from './JobDetails';
import { IconCheck, IconPause, IconPlay, IconStop, IconUpload, IconX } from './Icons';
import { useAsk } from './Ask';
import DriveStatus from './DriveStatus';
import { Fold, Folds } from './Accordion';
import ClipPic from './ClipPic';
import { CreateTabs } from './PageTabs';
import { ClipGridSkeleton } from './Skeleton';

type Status = 'confirm' | 'approval' | 'ready' | 'scheduled' | 'posted' | 'on_hold' | 'deleted';
type Clip = {
  id: string; projectId: string; title: string; description: string; hashtags: string[];
  duration: number | null; viralScore: number; currentScore: number; status: Status;
  createdAt: string; scheduledFor: string | null; postedAt: string | null; postedTo: string[]; autoPosted: boolean;
  preview: string | null; download: string | null; original: string | null; watermarked: boolean | null; layout?: string | null; layoutPhoto?: string | null; layoutError?: string | null; layoutText?: string | null; narration?: string | null;
  safety: { status: string; score: number | null; verdict: 'pass' | 'warn' | 'fail' | null; guidelines: number | null; copyright: number | null; reasons: string[]; source: string; by: string | null; override: boolean } | null;
  autoPending: boolean; confirmCode: string | null; size: number;
  montage?: { moments: number; labels: string[] } | null;
  story?: { series: string; episode: string } | null;
};
const layoutText = (l?: string | null) => l === 'done' ? '🎮 Character on top ✓' : l === 'pending' || l === 'working' ? '🎮 Adding character on top…' : l === 'skipped' ? '🎮 No character on this clip — press Add character' : l === 'failed' ? '🎮 Character could not be added' : '';
type Job = {
  id: string; projectId: string; status: 'waiting' | 'sending' | 'clipping' | 'done' | 'failed';
  progress: number; stage: string | null; error: string | null; clipCount: number; createdAt: string;
  startedAt?: string | null; finishedAt?: string | null; firstCreatedAt?: string | null; retries?: number; paused?: boolean; pausedAt?: string | null;
  source: { kind: 'url'; url: string } | { kind: 'file'; fileName: string };
  montage?: { state: 'pending' | 'finding' | 'rendering' | 'done' | 'skipped' | 'failed' | 'retry'; total: number; made: number; moments: number; error: string | null } | null;
};
type Project = { id: string; name: string; createdAt: string };
type State = {
  projects: Project[]; jobs: Job[]; library: Clip[];
  settings: { autoPost: boolean; platforms: string[]; gapHours: number; maxParallel: number; storageLimitGb: number; storageFull: boolean; clipsPerVideo?: number | null };
  connected: Record<string, boolean>; gemini: boolean; mail: boolean;
  storage: { usedBytes: number; limitBytes: number } | null;
  reminder: string[];
  campaigns?: { id: string; name: string }[];
};
type Est = {
  seconds: number | null; title: string | null; busy: number;
  now: { clips: number; label: string; basis: string };
  table: { clips: number; label: string }[];
};
type Toast = { id: number; text: string; tone?: 'ok' | 'warn'; undo?: () => void };

const TABS: { key: string; label: string; statuses: Status[] }[] = [
  { key: 'needs', label: 'Needs you', statuses: ['confirm', 'approval'] },
  { key: 'ready', label: 'Ready', statuses: ['ready'] },
  { key: 'scheduled', label: 'Scheduled', statuses: ['scheduled'] },
  { key: 'posted', label: 'Posted', statuses: ['posted'] },
  { key: 'hold', label: 'On hold', statuses: ['on_hold'] },
  { key: 'all', label: 'All', statuses: ['confirm', 'approval', 'ready', 'scheduled', 'posted', 'on_hold'] },
  { key: 'deleted', label: 'Deleted', statuses: ['deleted'] },
];
type Kind = 'all' | 'clips' | 'montages' | 'stories';
const isKind = (c: Clip, k: Kind) => (k === 'all' ? true : k === 'montages' ? !!c.montage : k === 'stories' ? !!c.story : !c.montage && !c.story);

const GB = 1024 ** 3;
// India time, 12-hour clock: "Wed, 2 Dec, 5:22 pm"
const fmt = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
/** "2 hr 4 min 45 sec" */
function took(ms: number) {
  const t = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return [h ? `${h} hr` : '', h || m ? `${m} min` : '', `${sec} sec`].filter(Boolean).join(' ');
}
const stoppedError = (e: string | null) => !!e && /lost this job|stopped|cancel/i.test(e);

/** Created / started / finished times + how long it took (or has been running). */
function JobTimes({ j }: { j: Job }) {
  // Its own 1-second clock (only while running or waiting), so the rest of the page doesn't redraw.
  const live = j.status === 'clipping' || j.status === 'sending' || j.status === 'waiting';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!live) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [live]);
  const created = j.firstCreatedAt || j.createdAt;
  const start = j.startedAt ? Date.parse(j.startedAt) : null;
  const end = j.finishedAt ? Date.parse(j.finishedAt) : null;
  const endLabel = j.status === 'done' ? 'Completed' : stoppedError(j.error) ? 'Stopped' : 'Failed at';
  return (
    <div className="st-times">
      <span><b>Created</b> {fmt(created)}</span>
      {j.firstCreatedAt && j.retries ? <span><b>Retried</b> {fmt(j.createdAt)}{j.retries > 1 ? ` (${j.retries}×)` : ''}</span> : null}
      {j.startedAt ? <span><b>Started</b> {fmt(j.startedAt)}</span> : null}
      {end && (j.status === 'done' || j.status === 'failed') ? <span><b>{endLabel}</b> {fmt(j.finishedAt)}</span> : null}
      {start && end ? <span><b>Time taken</b> {took(end - start)}</span>
        : start && (j.status === 'clipping' || j.status === 'sending') ? <span><b>Running for</b> {took(now - start)}</span>
        : j.status === 'waiting' ? <span><b>Waiting for</b> {took(now - Date.parse(j.createdAt))}</span> : null}
    </div>
  );
}
const platformName = (p: string) => (p === 'youtube' ? 'YouTube' : p === 'instagram' ? 'Instagram' : p);

async function api<T = { ok: boolean; error?: string }>(url: string, body?: unknown, method = 'POST'): Promise<T> {
  const r = await fetch(url, body === undefined && method === 'GET' ? { cache: 'no-store' } : {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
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

export default function StudioApp() {
  const ask = useAsk();
  const [s, setS] = useState<State | null>(null);
  const [err, setErr] = useState('');
  const [project, setProject] = useState<string>('all');
  const [target, setTarget] = useState<string>(''); // the project new clips go into
  const [tab, setTab] = useState('needs');
  const [kind, setKind] = useState<Kind>('montages');
  const [cur, setCur] = useState<string | null>(null); // the clip open in the side panel
  const [selecting, setSelecting] = useState(false);
  // /studio?kind=stories (from Scripts → "waiting for your approval in Studio") opens the stories
  useEffect(() => { const k = new URLSearchParams(window.location.search).get('kind'); if (k === 'stories' || k === 'all') { setKind(k); setTab('needs'); tabTouched.current = true; } const id = new URLSearchParams(window.location.search).get('clip'); if (id) { setKind('all'); setTab('all'); setCur(id); tabTouched.current = true; } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [jobTab, setJobTab] = useState<'success' | 'failed' | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [mode, setMode] = useState<'link' | 'file'>('link');
  const [link, setLink] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [upPct, setUpPct] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [remind, setRemind] = useState<string[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [when, setWhen] = useState<Record<string, string>>({});
  const [openJobs, setOpenJobs] = useState<Record<string, boolean>>({});
  const [clips, setClips] = useState<string>('');
  const [rights, setRights] = useState<string>(''); // '' | 'own' | 'campaign:<id>' // '' = not loaded yet, 'auto' or a number
  const [fileSecs, setFileSecs] = useState<number | null>(null);
  const [est, setEst] = useState<Est | null>(null);
  const [showTable, setShowTable] = useState(false);

  // The saved default clip count, once the state has loaded.
  useEffect(() => {
    if (s && clips === '') setClips(s.settings.clipsPerVideo ? String(s.settings.clipsPerVideo) : 'auto');
  }, [s, clips]);

  // An uploaded file's length, read in the browser (nothing is uploaded for this).
  useEffect(() => {
    setFileSecs(null);
    if (!file) return;
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    v.preload = 'metadata';
    v.onloadedmetadata = () => { if (Number.isFinite(v.duration)) setFileSecs(Math.round(v.duration)); URL.revokeObjectURL(url); };
    v.onerror = () => URL.revokeObjectURL(url);
    v.src = url;
  }, [file]);

  // Time estimate for this video + clip count.
  useEffect(() => {
    if (clips === '') return;
    const q = new URLSearchParams({ clips: clips === 'auto' ? '' : clips });
    if (mode === 'link' && /^https?:\/\//.test(link.trim())) q.set('url', link.trim());
    if (mode === 'file' && fileSecs) q.set('seconds', String(fileSecs));
    const t = setTimeout(() => {
      fetch(`/api/studio/estimate?${q}`, { cache: 'no-store' }).then((r) => r.json()).then((j: Est & { ok?: boolean }) => { if (j.ok) setEst(j); }).catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [clips, link, mode, fileSecs]);
  const tabTouched = useRef(false);

  const toast = useCallback((text: string, t?: Toast['tone'], undo?: () => void) => {
    const id = Date.now() + Math.random();
    setToasts((x) => [...x, { id, text, tone: t, undo }]);
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), undo ? 12000 : 7000);
  }, []);

  const load = useCallback(async () => {
    try {
      const j = await api<State & { ok: boolean }>('/api/studio/state', undefined, 'GET');
      setS(j);
      setErr('');
      // Song clips are looked after on the Songs page, so only list the ones shown here.
      const old = j.reminder.filter((id) => j.library.some((c) => c.id === id));
      if (old.length && remind === null) {
        setRemind(old);
        setPicked(new Set(old));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not load your clips.');
    }
  }, [remind]);

  const active = !!s?.jobs.some((j) => j.status !== 'done' && j.status !== 'failed');
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), active ? 4000 : 20000);
    return () => clearInterval(t);
  }, [load, active]);

  const projects = s?.projects || [];
  const inProject = <T extends { projectId: string }>(list: T[]) => (project === 'all' ? list : list.filter((x) => x.projectId === project));
  const lib = useMemo(() => inProject(s?.library || []), [s, project]); // eslint-disable-line react-hooks/exhaustive-deps
  const jobs = useMemo(() => inProject(s?.jobs || []).slice().reverse(), [s, project]); // eslint-disable-line react-hooks/exhaustive-deps
  // Running / waiting / failed videos, plus the ones finished in the last 2 days (newest first).
  const listed = useMemo(() => {
    const recentDone = jobs.filter((j) => j.status === 'done' && j.finishedAt && Date.now() - Date.parse(j.finishedAt) < 2 * 86_400_000).slice(0, 10);
    return [...jobs.filter((j) => j.status !== 'done'), ...recentDone];
  }, [jobs]);
  const activeJobs = listed.filter((j) => j.status === 'waiting' || j.status === 'sending' || j.status === 'clipping');
  const failedJobs = listed.filter((j) => j.status === 'failed');
  const doneJobs = listed.filter((j) => j.status === 'done');
  const jt = jobTab ?? (doneJobs.length || !failedJobs.length ? 'success' : 'failed');
  const ofKind = lib.filter((c) => isKind(c, kind));
  const counts = Object.fromEntries(TABS.map((t) => [t.key, ofKind.filter((c) => t.statuses.includes(c.status)).length]));

  // No montages but other clips: show every kind instead of an empty list.
  const kindTouched = useRef(false);
  useEffect(() => {
    if (kindTouched.current || tabTouched.current || !s?.library.length) return;
    kindTouched.current = true;
    if (kind === 'montages' && !s.library.some((c) => isKind(c, 'montages'))) setKind('all');
  }, [s]); // eslint-disable-line react-hooks/exhaustive-deps

  // Open the first tab that has something, until you pick one yourself.
  useEffect(() => {
    if (tabTouched.current || !s) return;
    const first = TABS.find((t) => counts[t.key] > 0);
    if (first) setTab(first.key);
  }, [s, kind]); // eslint-disable-line react-hooks/exhaustive-deps

  // New clips go into the project used last (or the first one).
  useEffect(() => {
    if (target || !s) return;
    let last = '';
    try { last = localStorage.getItem('nova-project') || ''; } catch { /* ignore */ }
    setTarget(s.projects.some((p) => p.id === last) ? last : s.projects[0]?.id || '');
  }, [s, target]);

  const kindCount = (k: Kind) => lib.filter((c) => c.status !== 'deleted' && isKind(c, k)).length;
  const shown = ofKind.filter((c) => TABS.find((t) => t.key === tab)!.statuses.includes(c.status))
    .sort((a, b) => (tab === 'all' ? b.createdAt.localeCompare(a.createdAt) : b.currentScore - a.currentScore));
  const shownBytes = shown.reduce((n, c) => n + (c.size || 0), 0);
  const deletable = (c: Clip) => ['posted', 'on_hold', 'ready', 'approval', 'confirm', 'scheduled'].includes(c.status);
  const pname = (id: string) => projects.find((p) => p.id === id)?.name || 'Project';

  async function addProject(): Promise<string | null> {
    const name = (await ask({ title: 'New project', input: { value: '', placeholder: 'For example: Gaming' }, ok: 'Create' })) as string | null;
    if (!name?.trim()) return null;
    try {
      const j = await api<{ ok: boolean; project: Project }>('/api/studio/projects', { name: name.trim() });
      pickTarget(j.project.id);
      await load();
      return j.project.id;
    } catch (e) { toast((e as Error).message, 'warn'); return null; }
  }
  function pickTarget(id: string) {
    setTarget(id);
    try { localStorage.setItem('nova-project', id); } catch { /* ignore */ }
  }

  async function start() {
    if (mode === 'link' ? !link.trim() : !file) return toast(mode === 'link' ? 'Paste a video link first.' : 'Choose a video file first.', 'warn');
    const into = target || (await addProject());
    if (!into) return;
    setBusy(true);
    try {
      let body: Record<string, unknown> = { projectId: into, targetClips: clips === 'auto' ? null : Number(clips), sourceSeconds: mode === 'file' ? fileSecs : null, rights: rights || null };
      if (mode === 'link') {
        if (!link.trim()) throw new Error('Paste a video link first.');
        body.url = link.trim();
      } else {
        if (!file) throw new Error('Choose a video file first.');
        const up = await api<{ ok: boolean; upload?: { id: string }; id?: string }>('/api/uploads', { fileName: file.name, size: file.size });
        const id = up.upload?.id || up.id!;
        const u = await api<{ ok: boolean; url: string }>(`/api/uploads/${id}/upload-url`, undefined, 'GET');
        setUpPct(0);
        await putFile(u.url, file, setUpPct);
        body = { ...body, uploadId: id };
      }
      const r = await api<{ ok: boolean; waitingFor: string | null; storageFull: boolean }>('/api/studio/jobs', body);
      setLink('');
      setFile(null);
      setMode('link');
      if (r.storageFull) toast('Storage is full. This project waits until you delete old clips.', 'warn');
      else if (r.waitingFor) toast(`Nova is busy with “${r.waitingFor}”. “${pname(into)}” starts as soon as it finishes.`, 'warn');
      else toast(`Clipping started in “${pname(into)}”.`, 'ok');
      await load();
    } catch (e) {
      toast((e as Error).message, 'warn');
    } finally {
      setBusy(false);
      setUpPct(null);
    }
  }

  async function renameProject(id: string) {
    const cur = projects.find((p) => p.id === id)?.name || '';
    const name = (await ask({ title: 'Rename project', input: { value: cur, placeholder: 'Project name' }, ok: 'Rename' })) as string | null;
    if (!name || name === cur) return;
    try {
      const r = await fetch(`/api/studio/projects/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error || 'Could not rename.');
      toast(`Renamed to “${name}”.`, 'ok');
      await load();
    } catch (e) { toast((e as Error).message, 'warn'); }
  }

  async function bulkDelete(ids: string[]) {
    if (!ids.length || !(await ask({ title: `Delete ${ids.length} clip${ids.length > 1 ? 's' : ''} from the server?`, text: 'Their video files are deleted, and scheduled ones won’t be posted. A record of each stays under “Deleted”.', ok: 'Delete', danger: true }))) return;
    try {
      await api('/api/library/bulk', { action: 'delete', ids });
      setPicked(new Set());
      setSel(new Set());
      toast('Deleted from the server.', 'ok');
      await load();
    } catch (e) { toast((e as Error).message, 'warn'); }
  }

  async function act(id: string, action: string, extra: Record<string, unknown> = {}) {
    const before = s?.library.find((c) => c.id === id)?.status;
    const undo = before && ['confirm', 'approval', 'ready', 'on_hold'].includes(before) ? () => void act(id, 'undo', { to: before }) : undefined;
    try {
      await api(`/api/library/${id}`, { action, ...extra });
      if (action === 'post') toast(extra.at ? 'Scheduled. It goes out at its time.' : 'It goes out in a few minutes.', 'ok', undo);
      if (action === 'hold') toast('Skipped. It is on hold.', undefined, undo);
      if (action === 'approve') toast('Approved. Nova picks the time.', 'ok', undo);
      if (action === 'undo') toast('Undone.');
      await load();
    } catch (e) {
      const msg = (e as Error).message;
      // A safety warning can be overridden on purpose.
      if (action === 'post' && !extra.force && /Safety warning|Safety check failed|could not run yet/.test(msg)) {
        if (await ask({ title: 'Post it anyway?', text: `${msg}\n\nYou take the copyright / guidelines risk.`, ok: 'Post anyway', danger: true })) return act(id, action, { ...extra, force: true });
        return;
      }
      toast(msg, 'warn');
    }
  }

  async function reminder(action: 'delete' | 'skip') {
    try {
      await api('/api/library/bulk', { action, ids: action === 'delete' ? Array.from(picked) : [] });
      setRemind([]);
      if (action === 'delete') toast('Old posted clips deleted. Their records stay under “Deleted”.', 'ok');
      await load();
    } catch (e) { toast((e as Error).message, 'warn'); }
  }

  const used = s?.storage ? s.storage.usedBytes / s.storage.limitBytes : 0;

  const jobCard = (j: Job) => (
            <div key={j.id} className="st-job">
              <div className="st-job-head">
                <span><strong>{pname(j.projectId)}</strong> · <span className="muted">{j.source.kind === 'url' ? j.source.url : j.source.fileName}</span></span>
                <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span className={`chip ${j.status === 'failed' ? 'chip-danger' : j.status === 'waiting' ? (j.paused ? '' : 'chip-warn') : j.status === 'done' ? 'chip-ok' : 'chip-accent'}`}>
                    {j.status === 'failed' ? (stoppedError(j.error) ? 'Stopped' : 'Failed') : j.status === 'waiting' ? (j.paused ? 'Paused' : 'Waiting') : j.status === 'done' ? `Done · ${j.clipCount} clip${j.clipCount === 1 ? '' : 's'}${j.montage?.made ? `, ${j.montage.made} montage${j.montage.made === 1 ? '' : 's'}` : ''}` : `${j.progress}%`}
                  </span>
                  {j.status === 'waiting' ? (
                    <>
                      <button type="button" className="icon-btn" title={j.paused ? 'Resume — it starts when its turn comes' : 'Pause — it keeps its place but won’t start'} aria-label={j.paused ? 'Resume' : 'Pause'}
                        onClick={() => api(`/api/studio/jobs/${j.id}`, { action: j.paused ? 'resume' : 'pause' }, 'POST').then(load)}>
                        {j.paused ? <IconPlay /> : <IconPause />}
                      </button>
                      <button type="button" className="icon-btn icon-btn-danger" title="Stop — delete this video from the queue for good" aria-label="Stop"
                        onClick={async () => {
                          if (!(await ask({ title: 'Stop and delete this video?', text: `“${j.source.kind === 'url' ? j.source.url : j.source.fileName}” is removed from the queue and its uploaded file is deleted. This can’t be undone.`, ok: 'Stop & delete', danger: true }))) return;
                          await api(`/api/studio/jobs/${j.id}`, undefined, 'DELETE');
                          load();
                        }}>
                        <IconStop />
                      </button>
                    </>
                  ) : null}
                  <DetailsToggle open={!!openJobs[j.id]} onClick={() => setOpenJobs((o) => ({ ...o, [j.id]: !o[j.id] }))} />
                </span>
              </div>
              {j.status === 'failed' ? (
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
                  <span className="error" style={{ fontSize: 13 }}><b>Error:</b> {j.error}</span>
                  <span style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn btn-primary" style={{ minHeight: 34, fontSize: 13 }} onClick={() => api(`/api/studio/jobs/${j.id}`, { action: 'retry' }, 'POST').then(load)}>Retry</button>
                    <button type="button" className="btn btn-ghost" style={{ minHeight: 34, fontSize: 13 }} onClick={() => api(`/api/studio/jobs/${j.id}`, undefined, 'DELETE').then(load)}>Remove</button>
                  </span>
                </div>
              ) : j.status === 'done' ? (
                <>
                {j.montage && ['pending', 'finding', 'rendering', 'retry'].includes(j.montage.state) ? (
                  <>
                    <span className="progress"><span style={{ width: `${j.montage.state === 'rendering' && j.montage.total ? Math.round((j.montage.made / j.montage.total) * 100) : j.montage.state === 'finding' ? 8 : 2}%` }} /></span>
                    <span className="hint">{j.montage.state === 'rendering' ? `Making montages ${Math.min(j.montage.made + 1, j.montage.total)}/${j.montage.total} · ${j.montage.moments} highlight moments found` : j.montage.state === 'finding' ? 'Finding the best moments for montages…' : 'Montages next'}</span>
                  </>
                ) : j.montage?.state === 'skipped' || j.montage?.state === 'failed' ? (
                  <span className="hint">
                    {j.montage.state === 'failed' ? 'Montages failed: ' : 'No montages: '}{j.montage.error}
                    {j.montage.state === 'failed' ? <> <button type="button" className="btn btn-ghost" style={{ minHeight: 30, padding: '2px 10px' }} onClick={async () => { try { await api(`/api/studio/jobs/${j.id}`, { action: 'montage-retry' }); toast('Montages will be made again in a minute.', 'ok'); await load(); } catch (e) { toast((e as Error).message, 'warn'); } }}>Retry montages</button></> : null}
                  </span>
                ) : null}
                <button type="button" className="btn btn-ghost" style={{ minHeight: 30, padding: '2px 10px', alignSelf: 'flex-start' }} onClick={async () => { if (!(await ask({ title: 'Clip this video again?', text: 'Its clips are deleted (posted and scheduled ones stay) and new ones are made.', ok: 'Clip again', danger: true }))) return; try { await api(`/api/studio/jobs/${j.id}`, { action: 'reclip' }, 'POST'); toast('Clips removed. The video is clipping again.', 'ok'); await load(); } catch (e) { toast((e as Error).message, 'warn'); } }}>Clip this video again</button>
                </>
              ) : (
                <>
                  <span className="progress"><span style={{ width: `${j.progress}%` }} /></span>
                  <span className="hint">{j.status === 'waiting' ? (j.paused ? `Paused${j.pausedAt ? ` at ${fmt(j.pausedAt)}` : ''} — it won’t start until you press ▶` : 'Waits for another project to finish') : j.stage || 'Working'}</span>
                </>
              )}
              <JobTimes j={j} />
              {openJobs[j.id] ? <JobDetails jobId={j.id} running={j.status === 'clipping' || j.status === 'sending'} /> : null}
            </div>
  );

  const open = shown.find((c) => c.id === cur) || shown[0] || null;
  const run = activeJobs.filter((j) => j.status !== 'waiting').length;
  const wait = activeJobs.length - run;
  const jobLine = [run ? `${run} running` : '', wait ? `${wait} waiting` : '', failedJobs.length ? `${failedJobs.length} failed` : ''].filter(Boolean).join(', ') || `Nothing running, ${doneJobs.length} finished in the last 2 days`;
  const note = (c: Clip) => c.status === 'scheduled' ? `Goes out ${fmt(c.scheduledFor)}` : c.status === 'posted' ? `Posted ${fmt(c.postedAt)}` : c.status === 'deleted' ? 'Deleted' : c.status === 'on_hold' ? 'On hold' : c.status === 'ready' ? 'Ready, waits for its turn' : c.status === 'confirm' ? 'Needs a yes' : 'Needs approval';
  const tick = (id: string) => setSel((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <>
      <header className="page-head">
        <h1>Turn a long video into clips</h1>
        <CreateTabs at="/studio" />
      </header>

      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {s && !s.gemini ? <div className="banner banner-warn"><span>Add your Gemini key in <Link href="/settings#ai">Settings</Link> to start clipping.</span></div> : null}
      {s?.settings.storageFull ? <div className="banner banner-warn"><span>The server is full, so new videos wait. Delete old clips in the <Link href="/library">Library</Link>.</span></div> : null}

      <section className="card make">
        <div className="make-row">
          {mode === 'file' && file ? (
            <span className="make-file"><span className="truncate grow">{file.name}</span><button type="button" className="icon-btn" aria-label="Remove this file" onClick={() => { setFile(null); setMode('link'); }}><IconX /></button></span>
          ) : (
            <input className="input" placeholder="Paste a YouTube or Twitch link" aria-label="Video link" value={link} onChange={(e) => { setMode('link'); setLink(e.target.value); }} onKeyDown={(e) => e.key === 'Enter' && !busy && start()} />
          )}
          <label className="btn btn-ghost">
            <IconUpload /> Upload a file
            <input type="file" accept="video/*" className="sr-only" onChange={(e) => { const f = e.target.files?.[0] || null; e.target.value = ''; if (f) { setFile(f); setMode('file'); } }} />
          </label>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={start}>{upPct !== null ? `Uploading ${upPct}%` : busy ? 'Starting…' : 'Make clips'}</button>
        </div>
        <Folds plain>
          <Fold id="clips-options" title="Options" meta={`${target ? pname(target) : 'No project yet'}, ${!clips || clips === 'auto' ? 'Nova picks 3 to 6 clips' : `${clips} clips`}${est ? `, about ${est.now.label.replace(/^about |^~/i, '')}` : ''}`}>
            <div className="form-grid">
              <label className="field"><span>Project</span>
                <select className="select" value={target} onChange={(e) => (e.target.value === '+' ? void addProject() : pickTarget(e.target.value))}>
                  {!projects.length ? <option value="">No project yet</option> : null}
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  <option value="+">New project…</option>
                </select>
              </label>
              <label className="field"><span>Whose video is it?</span>
                <select className="select" value={rights} onChange={(e) => setRights(e.target.value)}>
                  <option value="">Not sure</option>
                  <option value="own">My own recording</option>
                  {(s?.campaigns || []).map((c) => <option key={c.id} value={`campaign:${c.id}`}>Campaign: {c.name}</option>)}
                </select>
              </label>
              <label className="field"><span>How many clips?</span>
                <select className="select" value={clips || 'auto'} onChange={(e) => setClips(e.target.value)}>
                  <option value="auto">Nova decides, 3 to 6</option>
                  {[1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              {est ? <div className="field"><span>Ready in</span><p style={{ minHeight: 50, display: 'flex', alignItems: 'center' }}>{est.now.label}{est.busy ? `, longer now because ${est.busy} other ${est.busy > 1 ? 'videos are' : 'video is'} running` : ''}</p></div> : null}
            </div>
            {est ? <p className="hint">{est.seconds ? `For a ${Math.round(est.seconds / 60)} minute video${est.title ? `, “${est.title.slice(0, 60)}”` : ''}.` : 'For a 30 minute video. Paste a link or pick a file for a better guess.'} If there are not enough good moments, Nova makes fewer clips.{Number(clips) > 6 ? ' YouTube allows about 6 uploads a day for free, so extra clips wait for the next days.' : ''}</p> : null}
            <div className="row wrap">
              {target ? <button type="button" className="btn btn-ghost" onClick={() => renameProject(target)}>Rename project</button> : null}
              {est ? <button type="button" className="btn btn-text" onClick={() => setShowTable((v) => !v)}>{showTable ? 'Hide the times' : 'Compare times'}</button> : null}
            </div>
            {est && showTable ? <div className="kv">{est.table.map((r) => <div key={r.clips}><p>{r.clips} clips</p><p>{r.label}</p></div>)}</div> : null}
          </Fold>
        </Folds>
      </section>

      <Folds label="Progress">
        {listed.length ? (
          <Fold id="clips-progress" title="In progress" meta={failedJobs.length ? <span style={{ color: 'var(--warn)' }}>{jobLine}</span> : jobLine}>
            {activeJobs.map(jobCard)}
            {doneJobs.length || failedJobs.length ? (
              <div className="st-tabs" role="tablist" aria-label="Finished videos">
                <button type="button" role="tab" aria-selected={jt === 'success'} onClick={() => setJobTab('success')}>Finished <span className="count">{doneJobs.length}</span></button>
                <button type="button" role="tab" aria-selected={jt === 'failed'} onClick={() => setJobTab('failed')}>Failed <span className={`count${failedJobs.length ? ' hot' : ''}`}>{failedJobs.length}</span></button>
              </div>
            ) : null}
            {(jt === 'success' ? doneJobs : failedJobs).map(jobCard)}
          </Fold>
        ) : null}
        {s ? <DriveStatus jobs={s.jobs} /> : null}
      </Folds>

      <section className="split">
        <div className="split-main">
          <div className="tabs" role="tablist" aria-label="Clips by status">
            {TABS.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => { tabTouched.current = true; setTab(t.key); setCur(null); setSel(new Set()); }}>
                {t.label} <b className={t.key === 'needs' && counts[t.key] ? 'hot' : ''}>{counts[t.key]}</b>
              </button>
            ))}
          </div>
          <div className="row wrap">
            <select className="select sel-sm" aria-label="Kind of clip" value={kind} onChange={(e) => { kindTouched.current = true; setKind(e.target.value as Kind); setCur(null); setSel(new Set()); }}>
              <option value="montages">Montages ({kindCount('montages')})</option>
              <option value="stories">Stories ({kindCount('stories')})</option>
              <option value="clips">Single clips ({kindCount('clips')})</option>
              <option value="all">Every kind ({kindCount('all')})</option>
            </select>
            {projects.length > 1 ? (
              <select className="select sel-sm" aria-label="Project" value={project} onChange={(e) => { setProject(e.target.value); setCur(null); setSel(new Set()); }}>
                <option value="all">Every project</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            ) : null}
            {shown.length ? <span className="hint">{shown.length} {shown.length === 1 ? 'clip' : 'clips'}, {(shownBytes / GB).toFixed(1)} GB</span> : null}
            {shown.some(deletable) ? <button type="button" className="btn btn-text" style={{ marginLeft: 'auto' }} onClick={() => { setSelecting(!selecting); setSel(new Set()); }}>{selecting ? 'Done' : 'Select'}</button> : null}
          </div>
          {!s ? <ClipGridSkeleton /> : !shown.length ? (
            <div className="empty"><p>{tab === 'needs' ? 'Nothing needs you here. New clips that need a yes show up in this list.' : 'No clips here yet. Paste a video link above to make some.'}</p></div>
          ) : (
            <div className="picks">
              {shown.map((c) => (
                <button key={c.id} type="button" className={`pick${!selecting && !cur ? ' auto' : ''}`} aria-pressed={selecting ? sel.has(c.id) : open?.id === c.id} onClick={() => (selecting ? deletable(c) && tick(c.id) : setCur(c.id))}>
                  <ClipPic src={c.preview} len={c.duration} score={c.currentScore}>{selecting && deletable(c) ? <span className={`pick-check${sel.has(c.id) ? ' on' : ''}`}><IconCheck size={16} /></span> : null}</ClipPic>
                  <span className="pick-t">{c.title}</span>
                  <span className="pick-n">{note(c)}</span>
                </button>
              ))}
            </div>
          )}
          {selecting ? (
            <div className="bar-sel" role="region" aria-label="Selected clips">
              <p><b className="num">{sel.size}</b> selected</p>
              <span className="row wrap">
                <button type="button" className="btn btn-text" onClick={() => setSel(new Set(shown.filter(deletable).map((c) => c.id)))}>Select all</button>
                <button type="button" className="btn btn-ghost" style={{ color: 'var(--danger)' }} disabled={!sel.size} onClick={() => bulkDelete(Array.from(sel)).then(() => setSelecting(false))}>Delete</button>
              </span>
            </div>
          ) : null}
        </div>

        {open && !selecting ? (
          <>
            {cur ? <button type="button" className="side-scrim" aria-label="Close" onClick={() => setCur(null)} /> : null}
            <aside className={`card side${cur ? ' open' : ''}`} aria-label="Chosen clip">
              <ClipPanel key={open.id} c={open} project={pname(open.projectId)} note={note(open)} when={when[open.id] || ''} setWhen={(v) => setWhen((w) => ({ ...w, [open.id]: v }))} act={act} onClose={() => setCur(null)}
                onDelete={async () => { if (await ask({ title: 'Delete this clip?', text: 'Its video files are deleted from the server. A record stays.', ok: 'Delete', danger: true })) await act(open.id, 'delete'); }} />
            </aside>
          </>
        ) : null}
      </section>

      <Folds>
        <Fold id="clips-rules" title="How posting works" meta={`85 or more ${s?.settings.autoPost ? 'posts by itself' : 'asks you first'}, lower scores ask you`}>
          <div className="kv">
            <div><p>85 and up</p><p>{s?.settings.autoPost ? 'Posts by itself' : 'Asks you first'}</p></div>
            <div><p>70 to 84</p><p>Asks you to confirm, here or by email</p></div>
            <div><p>50 to 69</p><p>Waits for your approval</p></div>
            <div><p>Under 50</p><p>Goes on hold</p></div>
          </div>
          <p className="hint">Every clip passes a copyright and guidelines check first, and posts go out 5 minutes apart. Clips you don’t post in 7 days go on hold. Posted clips are deleted from the server after 7 days; a record stays. <Link href="/settings#automation">Change</Link></p>
        </Fold>
      </Folds>

      {remind && remind.length ? (
        <div className="modal-back" role="dialog" aria-modal="true" aria-label="Delete old posted clips?">
          <div className="card modal">
            <h2 style={{ fontSize: 20 }}>Delete old posted clips?</h2>
            <p className="muted" style={{ fontSize: 14 }}>These are already on YouTube or Instagram. Deleting frees space on the server; a record of each stays.</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {remind.map((id) => {
                const c = s?.library.find((x) => x.id === id);
                if (!c) return null;
                return (
                  <label key={id} className="check-row">
                    <input type="checkbox" checked={picked.has(id)} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(id); else n.delete(id); return n; })} />
                    <span className="grow">{c.title}<br /><span className="hint">{c.postedTo.map(platformName).join(' and ')}, {fmt(c.postedAt)}</span></span>
                  </label>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-ghost" onClick={() => reminder('skip')}>Skip for now</button>
              <button type="button" className="btn btn-primary" disabled={!picked.size} onClick={() => reminder('delete')}>Delete {picked.size} selected</button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="toast-wrap" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.tone || ''}`}>{t.text}{t.undo ? <button type="button" onClick={() => { t.undo?.(); setToasts((x) => x.filter((y) => y.id !== t.id)); }}>Undo</button> : null}</div>)}
      </div>
    </>
  );
}

/** The clip you picked: watch it, say yes or no; everything else folds away. */
function ClipPanel({ c, project, note, when, setWhen, act, onClose, onDelete }: {
  c: Clip; project: string; note: string; when: string; setWhen: (v: string) => void;
  act: (id: string, action: string, extra?: Record<string, unknown>) => Promise<void>; onClose: () => void; onDelete: () => void;
}) {
  const [title, setTitle] = useState(c.title);
  const [tags, setTags] = useState(c.hashtags.join(' '));
  const postable = !!(c.montage || c.story);
  const waiting = ['confirm', 'approval', 'ready', 'on_hold'].includes(c.status);
  const sf = c.safety;
  const checking = !sf || sf.status === 'pending' || sf.status === 'checking';
  const safe = checking ? 'Checking now' : sf.verdict === null ? 'Tries again soon' : `${sf.verdict === 'pass' ? 'Safe' : sf.verdict === 'warn' ? 'Warning' : 'Not safe'}, ${sf.score} of 100`;
  const layout = c.layoutText !== undefined ? c.layoutText : layoutText(c.layout);
  const canFace = waiting && c.watermarked === true && ((c.layout !== 'done' && c.layout !== 'pending' && c.layout !== 'working') || !['done', 'pending', 'working'].includes(String(c.narration || '')));
  const edited = title.trim() !== c.title || tags.trim() !== c.hashtags.join(' ');
  return (
    <>
      <div className="row" style={{ marginBottom: 12, alignItems: 'flex-start' }}>
        <div className="grow">
          <h2 style={{ fontSize: 20 }}>{c.title}</h2>
          <p className="hint" style={{ marginTop: 6 }}>{note}{c.autoPending ? '. Posts by itself after the check' : ''}</p>
        </div>
        <button type="button" className="icon-btn side-close" aria-label="Close" onClick={onClose}><IconX /></button>
      </div>
      {c.status !== 'deleted' ? c.preview ? <video className="side-video" src={`${c.preview}#t=0.6`} controls playsInline preload="metadata" /> : <div className="empty"><p>The preview is being made.</p></div> : null}

      <div className="row wrap" style={{ margin: '16px 0 8px' }}>
        {postable && (c.status === 'confirm' || c.status === 'ready') ? <button type="button" className="btn btn-primary grow" onClick={() => act(c.id, 'post', { at: when ? new Date(when).toISOString() : null })}>{when ? 'Post at that time' : 'Post it'}</button> : null}
        {postable && (c.status === 'approval' || c.status === 'on_hold') ? <button type="button" className="btn btn-primary grow" onClick={() => act(c.id, 'approve')}>Approve</button> : null}
        {postable && ['approval', 'confirm', 'ready'].includes(c.status) ? <button type="button" className="btn btn-ghost" onClick={() => act(c.id, 'hold')}>Skip</button> : null}
        {!postable && waiting ? <p className="hint">Single clips are material for montages. They are not posted alone.</p> : null}
        {c.status === 'deleted' ? <button type="button" className="btn btn-ghost" onClick={() => act(c.id, 'remove')}>Remove from the list</button> : null}
      </div>

      <Folds plain>
        <Fold id="clip-score" title="Viral score" meta={`${c.currentScore} of 100`}>
          <div className="kv">
            <div><p>When it was made</p><p className="big-num">{c.viralScore}</p></div>
            {c.currentScore !== c.viralScore ? <div><p>Now, it drops with age</p><p className="big-num">{c.currentScore}</p></div> : null}
          </div>
          {c.montage ? <p className="hint">{c.montage.moments} moments: {c.montage.labels.join(', ')}</p> : null}
        </Fold>
        {c.status !== 'deleted' ? (
          <Fold id="clip-safety" title="Safety check" meta={<span style={sf?.verdict && sf.verdict !== 'pass' ? { color: 'var(--warn)' } : undefined}>{safe}</span>}>
            <div className="kv">
              <div><p>Copyright</p><p>{sf?.copyright != null ? `${sf.copyright} of 100` : 'Not checked yet'}</p></div>
              <div><p>Platform rules</p><p>{sf?.guidelines != null ? `${sf.guidelines} of 100` : 'Not checked yet'}</p></div>
              <div><p>Watermark</p><p>{c.watermarked === true ? 'Added' : c.watermarked === false ? 'Could not be added, so it is not posted by itself' : 'Being added'}</p></div>
            </div>
            {sf?.reasons.length ? <ul className="plain-list">{sf.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
            {sf?.override ? <p className="hint">You chose to post it anyway.</p> : null}
          </Fold>
        ) : null}
        {c.status !== 'deleted' && c.status !== 'posted' ? (
          <Fold id="clip-text" title="Title and hashtags" meta="Written by Nova">
            <label className="field"><span>Title</span><input className="input" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} /></label>
            <label className="field"><span>Hashtags</span><input className="input" value={tags} onChange={(e) => setTags(e.target.value)} /></label>
            {edited ? <button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} disabled={!title.trim()} onClick={() => act(c.id, 'edit', { title, hashtags: tags })}>Save</button> : null}
          </Fold>
        ) : null}
        {postable && (c.status === 'confirm' || c.status === 'ready') ? (
          <Fold id="clip-time" title="Post at another time" meta={when ? fmt(new Date(when).toISOString()) : 'As soon as possible'}>
            <label className="field"><span>Day and time</span><input className="input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></label>
            {when ? <button type="button" className="btn btn-text" style={{ alignSelf: 'flex-start' }} onClick={() => setWhen('')}>Clear the time</button> : null}
          </Fold>
        ) : null}
        <Fold id="clip-more" title="More" meta="Details, download, delete">
          <div className="kv">
            <div><p>Project</p><p>{project}</p></div>
            <div><p>Made</p><p>{fmt(c.createdAt)}</p></div>
            {c.size ? <div><p>Size</p><p>{(c.size / 1024 ** 2).toFixed(1)} MB</p></div> : null}
            {c.postedTo.length ? <div><p>Posted to</p><p>{c.postedTo.map(platformName).join(' and ')}{c.autoPosted ? ', by itself' : ''}</p></div> : null}
            {layout ? <div><p>Face cam</p><p>{layout.replace(/^🎮\s*/, '')}</p></div> : null}
          </div>
          {c.layoutError && (c.layout === 'failed' || c.layout === 'pending') ? <p className="hint">Reason: {c.layoutError}</p> : null}
          {c.layout === 'done' && c.layoutPhoto ? <span className="row hint">{c.layoutPhoto.startsWith('v:') ? <video src={`/api/gallery/file?kind=videos&id=${encodeURIComponent(c.layoutPhoto.slice(2))}`} muted playsInline preload="metadata" width={44} height={44} style={{ borderRadius: 10, objectFit: 'cover' }} /> : <img src={`/api/gallery/file?kind=photos&id=${encodeURIComponent(c.layoutPhoto)}`} alt="" width={44} height={44} style={{ borderRadius: 10, objectFit: 'cover' }} />}Used on this clip</span> : null}
          <div className="row wrap">
            {c.download ? <a className="btn btn-ghost" href={c.download}>Download</a> : null}
            {canFace ? <button type="button" className="btn btn-ghost" onClick={() => act(c.id, 'character')}>Add face cam</button> : null}
            {['posted', 'on_hold', 'ready', 'approval', 'confirm'].includes(c.status) ? <button type="button" className="btn btn-text" style={{ color: 'var(--danger)' }} onClick={onDelete}>Delete</button> : null}
          </div>
        </Fold>
      </Folds>
    </>
  );
}
