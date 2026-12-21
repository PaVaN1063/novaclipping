'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JobDetails, { DetailsToggle } from './JobDetails';
import { IconPause, IconPencil, IconPlay, IconStop } from './Icons';
import { useAsk } from './Ask';
import DriveStatus from './DriveStatus';
import Accordion from './Accordion';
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
type Toast = { id: number; text: string; tone?: 'ok' | 'warn' };

const TABS: { key: string; label: string; statuses: Status[] }[] = [
  { key: 'all', label: 'All on VM', statuses: ['confirm', 'approval', 'ready', 'scheduled', 'posted', 'on_hold'] },
  { key: 'needs', label: 'Needs you', statuses: ['confirm', 'approval'] },
  { key: 'ready', label: 'Ready to post', statuses: ['ready'] },
  { key: 'scheduled', label: 'Scheduled', statuses: ['scheduled'] },
  { key: 'posted', label: 'Posted', statuses: ['posted'] },
  { key: 'hold', label: 'On hold', statuses: ['on_hold'] },
  { key: 'deleted', label: 'Deleted', statuses: ['deleted'] },
];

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
const tone = (n: number) => (n >= 85 ? 'hi' : n >= 70 ? 'mid' : 'lo');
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
  const [tab, setTab] = useState('needs');
  const [kind, setKind] = useState<'all' | 'clips' | 'montages' | 'stories'>('montages');
  // /studio?kind=stories (from Scripts → "waiting for your approval in Studio") opens the stories
  useEffect(() => { const k = new URLSearchParams(window.location.search).get('kind'); if (k === 'stories' || k === 'all') { setKind(k); setTab('needs' as typeof tab); tabTouched.current = true; } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [jobTab, setJobTab] = useState<'success' | 'failed' | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(false);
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

  const toast = useCallback((text: string, t?: Toast['tone']) => {
    const id = Date.now() + Math.random();
    setToasts((x) => [...x, { id, text, tone: t }]);
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), 7000);
  }, []);

  const load = useCallback(async () => {
    try {
      const j = await api<State & { ok: boolean }>('/api/studio/state', undefined, 'GET');
      setS(j);
      setErr('');
      if (j.reminder.length && remind === null) {
        setRemind(j.reminder);
        setPicked(new Set(j.reminder));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not load the Studio.');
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
  const counts = Object.fromEntries(TABS.map((t) => [t.key, lib.filter((c) => t.statuses.includes(c.status)).length]));

  // Open the first tab that has something, until you pick one yourself.
  useEffect(() => {
    if (tabTouched.current || !s) return;
    const first = TABS.find((t) => counts[t.key] > 0);
    if (first) setTab(first.key);
  }, [s]); // eslint-disable-line react-hooks/exhaustive-deps

  const montageCount = lib.filter((c) => c.montage && c.status !== 'deleted').length;
  const storyCount = lib.filter((c) => c.story && c.status !== 'deleted').length;
  const shown = lib.filter((c) => TABS.find((t) => t.key === tab)!.statuses.includes(c.status))
    .filter((c) => (kind === 'all' ? true : kind === 'montages' ? !!c.montage : kind === 'stories' ? !!c.story : !c.montage && !c.story))
    .sort((a, b) => (tab === 'all' ? b.createdAt.localeCompare(a.createdAt) : b.currentScore - a.currentScore));
  const shownBytes = shown.reduce((n, c) => n + (c.size || 0), 0);
  const deletable = (c: Clip) => ['posted', 'on_hold', 'ready', 'approval', 'confirm', 'scheduled'].includes(c.status);
  const pname = (id: string) => projects.find((p) => p.id === id)?.name || 'Project';

  async function addProject() {
    const name = newName.trim();
    if (!name) return;
    try {
      const j = await api<{ ok: boolean; project: Project }>('/api/studio/projects', { name });
      setNewName('');
      setAdding(false);
      setProject(j.project.id);
      await load();
    } catch (e) { toast((e as Error).message, 'warn'); }
  }

  async function start() {
    if (project === 'all') return toast('Pick or create a project first.', 'warn');
    setBusy(true);
    try {
      let body: Record<string, unknown> = { projectId: project, targetClips: clips === 'auto' ? null : Number(clips), sourceSeconds: mode === 'file' ? fileSecs : null, rights: rights || null };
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
      if (r.storageFull) toast('Storage is full. This project waits until you delete old clips.', 'warn');
      else if (r.waitingFor) toast(`Studio is busy with “${r.waitingFor}”. “${pname(project)}” starts as soon as it finishes.`, 'warn');
      else toast(`Clipping started for “${pname(project)}”.`, 'ok');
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
    if (!ids.length || !(await ask({ title: `Delete ${ids.length} clip${ids.length > 1 ? 's' : ''} from the VM?`, text: 'Their video files are deleted, and scheduled ones won’t be posted. A record of each stays under “Deleted”.', ok: 'Delete', danger: true }))) return;
    try {
      await api('/api/library/bulk', { action: 'delete', ids });
      setPicked(new Set());
      setSel(new Set());
      toast('Deleted from the VM.', 'ok');
      await load();
    } catch (e) { toast((e as Error).message, 'warn'); }
  }

  async function act(id: string, action: string, extra: Record<string, unknown> = {}) {
    try {
      await api(`/api/library/${id}`, { action, ...extra });
      if (action === 'post') toast(extra.at ? 'Scheduled. It goes out at its time.' : 'Queued — it goes out within minutes (5 minutes after the previous post).', 'ok');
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
                    {j.status === 'failed' ? (stoppedError(j.error) ? 'Stopped' : 'Failed') : j.status === 'waiting' ? (j.paused ? 'Paused' : 'Waiting') : j.status === 'done' ? `Done · ${j.clipCount} clip${j.clipCount === 1 ? '' : 's'}${j.montage?.made ? ` · 🎬 ${j.montage.made} montage${j.montage.made === 1 ? '' : 's'}` : ''}` : `${j.progress}%`}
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
                    <span className="hint">🎬 {j.montage.state === 'rendering' ? `Making montages ${Math.min(j.montage.made + 1, j.montage.total)}/${j.montage.total} · ${j.montage.moments} highlight moments found` : j.montage.state === 'finding' ? 'Finding the best moments for montages…' : 'Montages next'}</span>
                  </>
                ) : j.montage?.state === 'skipped' || j.montage?.state === 'failed' ? (
                  <span className="hint">
                    🎬 {j.montage.state === 'failed' ? 'Montages failed: ' : 'No montages: '}{j.montage.error}
                    {j.montage.state === 'failed' ? <> <button type="button" className="btn btn-ghost" style={{ minHeight: 30, padding: '2px 10px' }} onClick={async () => { try { await api(`/api/studio/jobs/${j.id}`, { action: 'montage-retry' }); toast('Montages will be made again in a minute.', 'ok'); await load(); } catch (e) { toast((e as Error).message, 'warn'); } }}>Retry montages</button></> : null}
                  </span>
                ) : null}
                <button type="button" className="btn btn-ghost" style={{ minHeight: 30, padding: '2px 10px', alignSelf: 'flex-start' }} onClick={async () => { if (!window.confirm('Delete this video\'s clips (posted and scheduled ones stay) and clip it again?')) return; try { await api(`/api/studio/jobs/${j.id}`, { action: 'reclip' }, 'POST'); toast('Clips removed. The video is clipping again.', 'ok'); await load(); } catch (e) { toast((e as Error).message, 'warn'); } }}>♻ Re-clip this video</button>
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

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display">Nova Studio</h1>
          <p className="muted">Give it a video or a link. Clipping runs on your VM; the best clips are scored, previewed and ready to post.</p>
        </div>
        {s?.storage ? (
          <div className="st-meter" title="Space used on the VM by your clips">
            <span>Storage · {(s.storage.usedBytes / GB).toFixed(1)} of {(s.storage.limitBytes / GB).toFixed(0)} GB</span>
            <span className={`progress${used >= 0.9 ? ' full' : ''}`}><span style={{ width: `${Math.min(100, used * 100)}%` }} /></span>
          </div>
        ) : null}
      </div>

      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {s && !s.gemini ? <div className="banner banner-warn">Add your Gemini key in <Link href="/settings#ai">Settings</Link> to start clipping.</div> : null}
      {s?.settings.storageFull ? <div className="banner banner-warn">Storage is full. New projects wait until you delete old clips.</div> : null}

      <section className="card" style={{ gap: 14 }}>
        <div className="st-bar">
          <button type="button" className="st-proj" aria-pressed={project === 'all'} onClick={() => setProject('all')}>
            All projects <span className="n">{s?.library.length ?? 0}</span>
          </button>
          {projects.map((p) => (
            <button key={p.id} type="button" className="st-proj" aria-pressed={project === p.id} onClick={() => setProject(p.id)}>
              {p.name} <span className="n">{s?.library.filter((c) => c.projectId === p.id).length ?? 0}</span>
            </button>
          ))}
          {project !== 'all' && projects.some((p) => p.id === project) ? (
            <button type="button" className="icon-btn" aria-label="Rename this project" data-tip="Rename" onClick={() => renameProject(project)}><IconPencil /></button>
          ) : null}
          {adding ? (
            <span style={{ display: 'inline-flex', gap: 6 }}>
              <input className="input" style={{ minHeight: 38, width: 180 }} autoFocus placeholder="Project name" value={newName}
                onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addProject()} />
              <button type="button" className="btn btn-primary" style={{ minHeight: 38 }} onClick={addProject}>Add</button>
            </span>
          ) : (
            <button type="button" className="st-proj" onClick={() => setAdding(true)}>+ New project</button>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <div className="seg" role="radiogroup" style={{ flex: '0 0 auto' }}>
            <button type="button" role="radio" aria-checked={mode === 'link'} onClick={() => setMode('link')} style={{ padding: '0 16px' }}>Video link</button>
            <button type="button" role="radio" aria-checked={mode === 'file'} onClick={() => setMode('file')} style={{ padding: '0 16px' }}>Upload a video</button>
          </div>
          {mode === 'link' ? (
            <input className="input" style={{ flex: '1 1 300px' }} placeholder="Paste a YouTube or Twitch link" value={link} onChange={(e) => setLink(e.target.value)} />
          ) : (
            <input className="input" style={{ flex: '1 1 300px', paddingTop: 10 }} type="file" accept="video/*" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          )}
          <label className="st-clips" title="Who owns this footage? Your own recordings and campaign footage can auto-post.">
            <span>Rights</span>
            <select className="select" value={rights} onChange={(e) => setRights(e.target.value)}>
              <option value="">Not sure</option>
              <option value="own">My own recording</option>
              {(s?.campaigns || []).map((c) => <option key={c.id} value={`campaign:${c.id}`}>Campaign: {c.name}</option>)}
            </select>
          </label>
          <label className="st-clips" title="How many clips to make from this video">
            <span>Clips</span>
            <select className="select" value={clips || 'auto'} onChange={(e) => setClips(e.target.value)}>
              <option value="auto">Auto (3–6)</option>
              {[1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <button type="button" className="btn btn-primary" disabled={busy || project === 'all'} onClick={start}>
            {upPct !== null ? `Uploading ${upPct}%` : busy ? 'Starting…' : 'Start clipping'}
          </button>
        </div>
        <span className="hint">
          {project === 'all' ? 'Pick a project (or create one) to start clipping into it. ' : `Clips go into “${pname(project)}”. `}
          Up to {s?.settings.maxParallel ?? 2} projects clip at the same time; others wait in line.
        </span>
        {est ? (
          <div className="st-est">
            <div>
              ⏱ <b>{est.now.label}</b> for {clips === 'auto' ? 'Auto (usually ~5 clips)' : `${est.now.clips} clip${est.now.clips > 1 ? 's' : ''}`}
              {est.seconds ? <> from a {Math.round(est.seconds / 60)}-min video{est.title ? <> · <span className="muted">{est.title.slice(0, 60)}</span></> : null}</> : <> (assuming a ~30-min video — paste a YouTube link or pick a file for a better guess)</>}
              {est.busy ? <span className="muted"> · {est.busy} other project{est.busy > 1 ? 's are' : ' is'} clipping now, so it can take longer</span> : null}
              <button type="button" className="linkish" onClick={() => setShowTable((v) => !v)}>{showTable ? 'hide' : 'compare counts'}</button>
            </div>
            {showTable ? (
              <div className="st-est-table">
                {est.table.map((r) => <span key={r.clips}><b>{r.clips}</b> clips · {r.label}</span>)}
              </div>
            ) : null}
            <span className="hint">
              {est.now.basis}. Nova makes up to this many — if the video doesn’t have enough good moments it makes fewer rather than weak clips.
              {Number(clips) > 6 ? ' YouTube allows about 6 uploads a day on the free quota, so extra clips wait in the queue for the next days (Instagram allows more).' : ''}
            </span>
          </div>
        ) : null}
      </section>

      {s ? <DriveStatus jobs={s.jobs} /> : null}

      {listed.length ? (
        <Accordion id="studio-videos" title="Videos" badge={listed.length} meta={<>{activeJobs.length ? `${activeJobs.length} running` : 'Nothing running'}{failedJobs.length ? <> · <span className="error">{failedJobs.length} failed</span></> : null}</>}>
          {activeJobs.map(jobCard)}
          <div className="st-tabs" role="tablist" aria-label="Videos">
            <button type="button" role="tab" aria-selected={jt === 'success'} onClick={() => setJobTab('success')}>✓ Success <span className="count">{doneJobs.length}</span></button>
            <button type="button" role="tab" aria-selected={jt === 'failed'} onClick={() => setJobTab('failed')}>✕ Failed <span className={`count${failedJobs.length ? ' bad' : ''}`}>{failedJobs.length}</span></button>
          </div>
          {(jt === 'success' ? doneJobs : failedJobs).length ? (jt === 'success' ? doneJobs : failedJobs).map(jobCard) : (
            <div className="empty"><p>{jt === 'success' ? 'No finished videos in the last 2 days.' : 'No failed videos. 🎉'}</p></div>
          )}
        </Accordion>
      ) : null}

      <section className="card" style={{ gap: 14 }}>
        <div className="st-tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => { tabTouched.current = true; setTab(t.key); }}>
              {t.label} <span className={`count${t.key === 'needs' && counts[t.key] ? ' hot' : ''}`}>{counts[t.key]}</span>
            </button>
          ))}
        </div>
        {montageCount || storyCount ? (
          <div className="st-kind" role="group" aria-label="Show">
            {(['all', 'clips', 'montages', 'stories'] as const).filter((k) => k !== 'stories' || storyCount).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
                {k === 'all' ? 'All' : k === 'clips' ? 'Clips' : k === 'stories' ? `🎭 Stories · ${storyCount}` : `🎬 Montages · ${montageCount}`}
              </button>
            ))}
          </div>
        ) : null}

        {shown.length ? (
          <div className="st-allbar">
            <span className="hint">{shown.length} clips on the VM · {(shownBytes / GB).toFixed(2)} GB · newest first. Watch, download or delete any of them. Source videos and every status: <Link href="/library">Library</Link>.</span>
            {!sel.size ? <button type="button" className="btn btn-ghost" style={{ minHeight: 34 }} onClick={() => setSel(new Set(shown.filter(deletable).map((c) => c.id)))}>Select all</button> : null}
          </div>
        ) : null}
        {sel.size ? (
          <div className="st-selbar" role="region" aria-label="Selected clips">
            <span className="st-selbar-count"><b>{sel.size}</b> selected</span>
            <span className="st-selbar-acts">
              <button type="button" className="btn btn-ghost" onClick={() => setSel(new Set())}>Clear selection</button>
              <button type="button" className="btn btn-danger" onClick={() => bulkDelete(Array.from(sel))}>Delete selected ({sel.size})</button>
            </span>
          </div>
        ) : null}
        {shown.length === 0 ? (
          s ? <div className="empty"><p>Nothing here yet.</p></div> : <ClipGridSkeleton />
        ) : (
          <div className="st-grid">
            {shown.map((c) => (
              <article key={c.id} className={`st-clip${sel.has(c.id) ? ' sel' : ''}`}>
                {c.status !== 'deleted' ? (
                  <div className="st-video">
                    {c.preview ? <video src={c.preview} controls preload="metadata" playsInline /> : <span>Making preview…</span>}
                    {c.montage ? <span className="st-montage" title={c.montage.labels.join(' → ')}>🎬 Montage · {c.montage.moments} moments</span> : null}
                    <div className="st-score">
                      <span>Viral score <b className={tone(c.viralScore)}>{c.viralScore}</b>/100</span>
                      {c.status !== 'posted' && c.currentScore !== c.viralScore ? <span>Now <b className={tone(c.currentScore)}>{c.currentScore}</b>/100</span> : null}
                    </div>
                  </div>
                ) : null}
                <div className="st-body">
                  {deletable(c) ? (
                    <label className="hint" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input type="checkbox" checked={sel.has(c.id)} onChange={(e) => setSel((p) => { const n = new Set(p); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n; })} />
                      Select · {c.status === 'posted' ? 'posted' : c.status.replace('_', ' ')} · {((c.size || 0) / 1024 ** 2).toFixed(1)} MB
                    </label>
                  ) : null}
                  <span className="st-title">{c.title}</span>
                  <span className="hint">
                    {project === 'all' ? `${pname(c.projectId)} · ` : ''}
                    {c.duration ? `${Math.round(c.duration)} s · ` : ''}
                    {c.status === 'scheduled' ? `Goes out ${fmt(c.scheduledFor)}` :
                      c.status === 'posted' ? `Posted ${fmt(c.postedAt)}` :
                      c.status === 'deleted' ? `Deleted · viral ${c.viralScore}/100` : `Made ${fmt(c.createdAt)}`}
                  </span>
                  {(c.layoutText !== undefined ? c.layoutText : layoutText(c.layout)) ? <span className="hint" style={{ fontWeight: 600 }}>{c.layoutText !== undefined ? c.layoutText : layoutText(c.layout)}</span> : null}
                  {c.layoutError && (c.layout === 'failed' || c.layout === 'pending') ? <span className="hint">Reason: {c.layoutError}</span> : null}
                  {c.layout === 'done' && c.layoutPhoto ? <span className="hint" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{c.layoutPhoto.startsWith('v:') ? <video src={`/api/gallery/file?kind=videos&id=${encodeURIComponent(c.layoutPhoto.slice(2))}`} muted playsInline preload="metadata" width={36} height={36} style={{ borderRadius: 8, objectFit: 'cover' }} /> : <img src={`/api/gallery/file?kind=photos&id=${encodeURIComponent(c.layoutPhoto)}`} alt="Character on this clip" width={36} height={36} style={{ borderRadius: 8, objectFit: 'cover' }} />}Character used</span> : null}
                  {['confirm', 'approval', 'ready', 'on_hold'].includes(c.status) && c.watermarked === true && ((c.layout !== 'done' && c.layout !== 'pending' && c.layout !== 'working') || !['done', 'pending', 'working'].includes(String(c.narration || ''))) ? (
                    <button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => act(c.id, 'character')}>🎮 Add character</button>
                  ) : null}
                  {c.status !== 'deleted' && c.status !== 'posted' ? (
                    <div className="st-actions">
                      {c.watermarked === true ? <span className="chip chip-ok">Watermark ✓</span>
                        : c.watermarked === false ? <span className="chip chip-danger" title="The watermark could not be added, so this clip is not posted automatically.">No watermark</span>
                        : <span className="chip chip-warn">Adding watermark…</span>}
                      {!c.safety || c.safety.status === 'pending' || c.safety.status === 'checking'
                        ? <span className="chip chip-warn" title="Copyright and guidelines check before posting">Safety check…</span>
                        : c.safety.status === 'failed' && c.safety.verdict === null
                          ? <span className="chip chip-warn" title={c.safety.reasons.join('\n')}>Safety check retrying</span>
                          : <span className={`chip ${c.safety.verdict === 'pass' ? 'chip-ok' : c.safety.verdict === 'warn' ? 'chip-warn' : 'chip-danger'}`}
                              title={`Copyright ${c.safety.copyright ?? '–'}/100 · Guidelines ${c.safety.guidelines ?? '–'}/100${c.safety.by ? ` · checked by ${c.safety.by}` : ''}${c.safety.reasons.length ? '\n' + c.safety.reasons.join('\n') : ''}`}>
                              Safety {c.safety.verdict === 'pass' ? '✓' : c.safety.verdict === 'warn' ? '⚠' : '✕'} {c.safety.score}/100{c.safety.override ? ' · override' : ''}
                            </span>}
                      {c.autoPending ? <span className="chip chip-accent">Auto-posts after the check</span> : null}
                    </div>
                  ) : null}
                  {c.safety && c.safety.verdict && c.safety.verdict !== 'pass' && c.safety.reasons.length && c.status !== 'posted' && c.status !== 'deleted' ? (
                    <span className="hint" style={{ color: c.safety.verdict === 'fail' ? 'var(--danger)' : 'var(--warn)' }}>⚠ {c.safety.reasons.slice(0, 2).join(' · ')}</span>
                  ) : null}
                  {c.postedTo.length || c.autoPosted ? (
                    <div className="st-actions">
                      {c.postedTo.map((p) => <span key={p} className={`chip ${p === 'youtube' ? 'chip-yt' : 'chip-ig'}`}>Posted · {platformName(p)}</span>)}
                      {c.autoPosted ? <span className="chip chip-accent">Auto 85+</span> : null}
                    </div>
                  ) : null}

                  {c.story ? <span className="st-montage">🎭 Story · {c.story.episode}</span> : null}
                  {!c.montage && !c.story && !c.postedTo.length ? <span className="hint">🧩 Montage material — single clips aren’t posted; the montages from this video are.</span> : null}
                  {(c.montage || c.story) && ['confirm', 'approval', 'ready', 'on_hold'].includes(c.status) ? (
                    <input className="input" type="datetime-local" style={{ minHeight: 36, fontSize: 13 }} value={when[c.id] || ''}
                      onChange={(e) => setWhen((w) => ({ ...w, [c.id]: e.target.value }))} title="Leave empty to post within minutes (5 minutes after the previous post)" />
                  ) : null}

                  <div className="st-actions">
                    {(c.montage || c.story) && c.status === 'ready' ? <span className="chip chip-ok">Ready — daily plan</span> : null}
                    {(c.montage || c.story) && (c.status === 'confirm' || c.status === 'ready') ? (
                      <button type="button" className="btn btn-primary" onClick={() => act(c.id, 'post', { at: when[c.id] ? new Date(when[c.id]).toISOString() : null })}>
                        {when[c.id] ? 'Schedule' : 'Post now'}
                      </button>
                    ) : null}
                    {(c.montage || c.story) && (c.status === 'approval' || c.status === 'on_hold') ? (
                      <button type="button" className="btn btn-primary" onClick={() => act(c.id, 'approve')}>Approve</button>
                    ) : null}
                    {(c.montage || c.story) && (c.status === 'approval' || c.status === 'confirm' || c.status === 'ready') ? (
                      <button type="button" className="btn btn-ghost" onClick={() => act(c.id, 'hold')}>Hold</button>
                    ) : null}
                    {c.download ? <a className="btn btn-ghost" href={c.download}>Download</a> : null}
                    {['posted', 'on_hold', 'ready', 'approval', 'confirm'].includes(c.status) ? (
                      <button type="button" className="btn btn-ghost" onClick={async () => (await ask({ title: 'Delete this clip?', text: 'Its video files are deleted from the VM. A record stays.', ok: 'Delete', danger: true })) && act(c.id, 'delete')}>Delete</button>
                    ) : null}
                    {c.status === 'deleted' ? <button type="button" className="btn btn-ghost" onClick={() => act(c.id, 'remove')}>Remove record</button> : null}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
        <span className="hint">
          Viral score 85+ {s?.settings.autoPost ? 'posts by itself' : 'asks you first'} · 70–84 asks you to confirm (or reply “Confirm” to the email) · 50–69 waits for your approval · under 50 goes on hold. Every clip passes a copyright &amp; guidelines check first; posts go out 5 minutes apart.
          Clips not posted in 7 days go on hold; posted clips are deleted 7 days after posting (a record stays). <Link href="/settings#automation">Change</Link>
        </span>
      </section>

      {remind && remind.length ? (
        <div className="modal-back" role="dialog" aria-modal="true" aria-label="Delete old posted clips?">
          <div className="card modal">
            <h2 style={{ fontSize: 20 }}>Delete old posted clips?</h2>
            <p className="muted" style={{ fontSize: 14 }}>These are already on YouTube or Instagram. Deleting frees space on the VM; a record of each stays.</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {remind.map((id) => {
                const c = s?.library.find((x) => x.id === id);
                if (!c) return null;
                return (
                  <label key={id} className="check-row">
                    <input type="checkbox" checked={picked.has(id)} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(id); else n.delete(id); return n; })} />
                    <span style={{ flex: 1 }}>{c.title}</span>
                    <span className="hint">{c.postedTo.map(platformName).join(' + ')} · {fmt(c.postedAt)}</span>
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
        {toasts.map((t) => <div key={t.id} className={`toast ${t.tone || ''}`}>{t.text}</div>)}
      </div>
    </>
  );
}
