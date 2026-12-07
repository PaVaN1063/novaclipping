'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useAsk } from './Ask';
import { RowsSkeleton } from './Skeleton';

type ClipStatus = 'confirm' | 'approval' | 'ready' | 'scheduled' | 'posted' | 'on_hold' | 'deleted';
type Clip = {
  id: string; projectId: string; jobId: string; title: string; size: number; duration: number | null;
  viralScore: number; status: ClipStatus; statusAt: string; createdAt: string;
  scheduledFor: string | null; postedAt: string | null; postedTo: string[];
  safety: { status: string; score: number | null; verdict: 'pass' | 'warn' | 'fail' | null } | null;
  montage?: { moments: number; labels: string[] } | null;
  layout?: string | null;
  layoutPhoto?: string | null; layoutError?: string | null; layoutText?: string | null;
};
const layoutText = (l?: string | null) => l === 'done' ? '🎮 Character on top ✓' : l === 'pending' || l === 'working' ? '🎮 Adding character on top…' : l === 'skipped' ? '🎮 No character on this clip — press Add character' : l === 'failed' ? '🎮 Character could not be added' : '';
type Job = {
  id: string; projectId: string; status: 'waiting' | 'sending' | 'clipping' | 'done' | 'failed';
  progress: number; stage: string | null; error: string | null; clipCount: number;
  createdAt: string; startedAt: string | null; finishedAt: string | null;
  source: { kind: 'url'; url: string } | { kind: 'file'; fileName: string };
  sourceTitle?: string | null; sourceSeconds?: number | null; purgedAt?: string | null; targetClips?: number | null;
};
type Project = { id: string; name: string };
type State = { projects: Project[]; jobs: Job[]; library: Clip[]; storage: { usedBytes: number; limitBytes: number } | null };
type Tone = '' | 'ok' | 'warn' | 'accent' | 'danger' | 'muted';

const KEEP_MS = 48 * 3600_000; // the engine cleans its own copy of a source after ~2 days
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '–');
const gb = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`);
const mins = (s: number | null | undefined) => (!s ? '' : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`);
const secs = (s: number | null) => (s ? `${Math.round(s)} s` : '');
const plat = (p: string) => (p === 'youtube' ? 'YouTube' : p === 'instagram' ? 'Instagram' : p);

function sourceName(j: Job) {
  if (j.source.kind === 'file') return j.source.fileName;
  if (j.sourceTitle) return j.sourceTitle;
  try { const u = new URL(j.source.url); return `${u.hostname.replace(/^www\./, '')}${u.pathname}${u.search}`.slice(0, 80); } catch { return j.source.url; }
}

function sourceStatus(j: Job, liveClips: number): { label: string; tone: Tone; note?: string } {
  if (j.status === 'sending' || j.status === 'clipping') return { label: `Clipping · ${j.progress}%`, tone: 'accent', note: j.stage || undefined };
  if (j.status === 'waiting') return { label: 'Not clipped · in line', tone: '' };
  if (j.status === 'failed') return { label: 'Not clipped · failed', tone: 'danger', note: j.error || undefined };
  if (!j.clipCount) return { label: 'Clipped · no clips found', tone: 'warn' };
  return { label: 'Clipped', tone: 'ok', note: liveClips < j.clipCount ? `${j.clipCount - liveClips} of its clips deleted` : undefined };
}

function vmCopy(j: Job): { label: string; tone: Tone } {
  if (j.purgedAt) return { label: `Deleted from VM · ${when(j.purgedAt)}`, tone: 'muted' };
  if (j.status === 'waiting' || j.status === 'sending' || j.status === 'clipping') return { label: 'On VM', tone: '' };
  const end = Date.parse(j.finishedAt || j.createdAt) + KEEP_MS;
  return end > Date.now() ? { label: `On VM until ${when(new Date(end).toISOString())}`, tone: '' } : { label: 'Auto-cleaned by the engine', tone: 'muted' };
}

function clipStatus(c: Clip): { label: string; tone: Tone } {
  switch (c.status) {
    case 'confirm': return { label: 'Needs your confirm', tone: 'accent' };
    case 'approval': return { label: 'Needs approval', tone: 'warn' };
    case 'ready': return { label: 'Ready to post', tone: 'ok' };
    case 'scheduled': return { label: `Scheduled · ${when(c.scheduledFor)}`, tone: 'accent' };
    case 'posted': return { label: `Posted · ${c.postedTo.map(plat).join(', ') || '—'}`, tone: 'ok' };
    case 'on_hold': return { label: 'On hold', tone: 'warn' };
    default: return { label: 'Deleted from VM', tone: 'muted' };
  }
}

const CLIP_FILTERS: { key: string; label: string; match: (c: Clip) => boolean }[] = [
  { key: 'all', label: 'All', match: (c) => c.status !== 'deleted' },
  { key: 'needs', label: 'Needs you', match: (c) => c.status === 'confirm' || c.status === 'approval' },
  { key: 'ready', label: 'Ready', match: (c) => c.status === 'ready' },
  { key: 'scheduled', label: 'Scheduled', match: (c) => c.status === 'scheduled' },
  { key: 'posted', label: 'Posted', match: (c) => c.status === 'posted' },
  { key: 'hold', label: 'On hold', match: (c) => c.status === 'on_hold' },
  { key: 'deleted', label: 'Deleted', match: (c) => c.status === 'deleted' },
];
const SRC_FILTERS: { key: string; label: string; match: (j: Job) => boolean }[] = [
  { key: 'all', label: 'All', match: () => true },
  { key: 'clipped', label: 'Clipped', match: (j) => j.status === 'done' },
  { key: 'running', label: 'Clipping', match: (j) => j.status === 'sending' || j.status === 'clipping' },
  { key: 'not', label: 'Not clipped', match: (j) => j.status === 'waiting' || j.status === 'failed' },
  { key: 'onvm', label: 'Still on VM', match: (j) => !j.purgedAt && vmCopy(j).tone !== 'muted' },
  { key: 'removed', label: 'Deleted', match: (j) => !!j.purgedAt },
];

const Chip = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <span className={`chip${tone === 'muted' ? '' : tone ? ` chip-${tone}` : ''}`} style={tone === 'muted' ? { opacity: 0.7 } : undefined}>{children}</span>
);

// Every source video and every clip on the VM, with what state each is in.
export default function LibraryApp() {
  const ask = useAsk();
  const [s, setS] = useState<State | null>(null);
  const [err, setErr] = useState('');
  const [view, setView] = useState<'sources' | 'clips'>('sources');
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [withClips, setWithClips] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [hl, setHl] = useState<string | null>(null); // a clip opened from the Schedule (?clip=<id>)

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/studio/state', { cache: 'no-store' });
      const j = (await r.json()) as State & { ok?: boolean; error?: string };
      if (!r.ok || j.ok === false) throw new Error(j.error || 'Could not load the library.');
      setS(j); setErr('');
    } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // Opened from the Schedule: show that clip, scroll to it and light it up for a few seconds.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('clip');
    if (!id) return;
    setView('clips'); setFilter('all'); setQ(''); setHl(id);
    const t = setTimeout(() => setHl(null), 6000);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!hl || !s) return;
    const t = setTimeout(() => document.getElementById(`clip-${hl}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 250);
    return () => clearTimeout(t);
  }, [hl, s]);
  // Keep running jobs' progress fresh.
  const running = !!s?.jobs.some((j) => j.status === 'sending' || j.status === 'clipping');
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [running, load]);

  const projects = useMemo(() => new Map((s?.projects || []).map((p) => [p.id, p.name])), [s]);
  const jobs = useMemo(() => new Map((s?.jobs || []).map((j) => [j.id, j])), [s]);
  const liveByJob = useMemo(() => {
    const m = new Map<string, Clip[]>();
    for (const c of s?.library || []) if (c.status !== 'deleted') m.set(c.jobId, [...(m.get(c.jobId) || []), c]);
    return m;
  }, [s]);

  const needle = q.trim().toLowerCase();
  const sources = useMemo(() => {
    const f = SRC_FILTERS.find((x) => x.key === filter) || SRC_FILTERS[0];
    return [...(s?.jobs || [])]
      .filter(f.match)
      .filter((j) => !needle || sourceName(j).toLowerCase().includes(needle) || (projects.get(j.projectId) || '').toLowerCase().includes(needle))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [s, filter, needle, projects]);
  const clips = useMemo(() => {
    const f = CLIP_FILTERS.find((x) => x.key === filter) || CLIP_FILTERS[0];
    return [...(s?.library || [])]
      .filter(f.match)
      .filter((c) => !needle || c.title.toLowerCase().includes(needle) || (projects.get(c.projectId) || '').toLowerCase().includes(needle))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [s, filter, needle, projects]);

  const rows = view === 'sources' ? sources.map((j) => j.id) : clips.map((c) => c.id);
  const selectable = view === 'sources'
    ? sources.filter((j) => j.status !== 'sending' && j.status !== 'clipping').map((j) => j.id)
    : clips.map((c) => c.id);
  const picked = rows.filter((id) => sel.has(id));
  const allOn = selectable.length > 0 && selectable.every((id) => sel.has(id));

  function switchView(v: 'sources' | 'clips') { setView(v); setFilter('all'); setSel(new Set()); setMsg(null); }
  function toggle(id: string) { setSel((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; }); }

  async function post(url: string, body: Record<string, unknown>) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown> & { ok?: boolean; error?: string };
    if (!j.ok) throw new Error(j.error || 'Something went wrong.');
    return j;
  }

  async function del() {
    if (!picked.length) return;
    setBusy(true); setMsg(null);
    try {
      if (view === 'sources') {
        const alreadyGone = picked.every((id) => jobs.get(id)?.purgedAt);
        if (alreadyGone) {
          if (!(await ask({ title: `Remove ${picked.length} deleted video${picked.length > 1 ? 's' : ''} from this list?`, ok: 'Remove' }))) return;
          await post('/api/library/sources', { action: 'forget', ids: picked });
          setMsg({ ok: true, text: 'Removed from the list.' });
        } else {
          const clipsToo = withClips ? ` and ${picked.reduce((n, id) => n + (liveByJob.get(id)?.filter((c) => c.status !== 'scheduled').length || 0), 0)} clips made from them` : '';
          if (!(await ask({ title: `Delete ${picked.length} source video${picked.length > 1 ? 's' : ''}${clipsToo} from the VM?`, text: 'This can’t be undone.', ok: 'Delete', danger: true }))) return;
          const r = (await post('/api/library/sources', { action: 'delete', ids: picked, withClips })) as { done?: number; skipped?: number; freed?: number; clipsDeleted?: number; errors?: string[] };
          setMsg({
            ok: !r.errors?.length,
            text: `Deleted ${r.done} from the VM${r.freed ? ` · freed ${gb(r.freed)}` : ''}${r.clipsDeleted ? ` · ${r.clipsDeleted} clips deleted` : ''}${r.skipped ? ` · ${r.skipped} still clipping, skipped` : ''}${r.errors?.length ? ` · engine said: ${r.errors[0]}` : ''}.`,
          });
        }
      } else {
        const gone = picked.filter((id) => s?.library.find((c) => c.id === id)?.status === 'deleted');
        const live = picked.filter((id) => !gone.includes(id));
        const sched = live.filter((id) => s?.library.find((c) => c.id === id)?.status === 'scheduled').length;
        if (live.length) {
          if (!(await ask({ title: `Delete ${live.length} clip${live.length > 1 ? 's' : ''} from the VM?`, text: `${sched ? `${sched} scheduled ${sched > 1 ? 'ones stay' : 'one stays'} until posted. ` : ''}This can’t be undone.`, ok: 'Delete', danger: true }))) return;
          await post('/api/library/bulk', { action: 'delete', ids: live });
        }
        if (gone.length) await post('/api/library/bulk', { action: 'remove', ids: gone });
        setMsg({ ok: true, text: `${live.length ? `Deleted ${live.length - sched} clip${live.length - sched === 1 ? '' : 's'} from the VM.` : ''}${gone.length ? ` Removed ${gone.length} from the list.` : ''}`.trim() });
      }
      setSel(new Set());
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally { setBusy(false); }
  }

  const used = s?.storage?.usedBytes ?? 0;
  const limit = s?.storage?.limitBytes ?? 0;
  const filters = view === 'sources' ? SRC_FILTERS : CLIP_FILTERS;
  const countFor = (key: string) => view === 'sources'
    ? (s?.jobs || []).filter((SRC_FILTERS.find((x) => x.key === key) || SRC_FILTERS[0]).match).length
    : (s?.library || []).filter((CLIP_FILTERS.find((x) => x.key === key) || CLIP_FILTERS[0]).match).length;

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display">Library</h1>
          <p className="muted">Every video you gave Nova and every clip it made — what state each one is in, and what’s still taking space on the VM.</p>
        </div>
        {s?.storage ? (
          <div className="npill npill-meter" title={`${gb(used)} of ${gb(limit)} used`}>
            <span className="npill-k">Storage</span>
            <span className="npill-v">{gb(used)}</span>
            <span className="meter"><span style={{ width: `${Math.min(100, (used / Math.max(1, limit)) * 100)}%` }} /></span>
            <span className="hint">of {gb(limit)}</span>
          </div>
        ) : null}
      </div>

      <div className="segx" role="tablist" aria-label="Library view">
        {(['sources', 'clips'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? 'on' : ''} onClick={() => switchView(v)}>
            {view === v ? <motion.span layoutId="seg-bg" className="seg-bg" transition={{ type: 'spring', stiffness: 420, damping: 34 }} /> : null}
            <span className="seg-t">{v === 'sources' ? 'Source videos' : 'Clips'} <span className="n">{v === 'sources' ? s?.jobs.length ?? 0 : s?.library.filter((c) => c.status !== 'deleted').length ?? 0}</span></span>
          </button>
        ))}
      </div>

      <div className="lib-tools">
        <div className="lib-filters">
          {filters.map((f) => (
            <button key={f.key} type="button" className="st-proj" aria-pressed={filter === f.key} onClick={() => { setFilter(f.key); setSel(new Set()); }}>
              {f.label} <span className="n">{countFor(f.key)}</span>
            </button>
          ))}
        </div>
        <input className="input lib-search" type="search" placeholder={view === 'sources' ? 'Search videos or projects' : 'Search clip titles or projects'} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {err ? <p className="error">{err}</p> : null}
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}

      <section className="card lib-card">
        <div className="lib-head">
          <label className="lib-check">
            <input type="checkbox" checked={allOn} disabled={!selectable.length} onChange={() => setSel(allOn ? new Set() : new Set(selectable))} />
            <span>{picked.length ? `${picked.length} selected` : 'Select all'}</span>
          </label>
          <span className="hint">{view === 'sources' ? `${sources.length} video${sources.length === 1 ? '' : 's'}` : `${clips.length} clip${clips.length === 1 ? '' : 's'}`}</span>
        </div>

        {!s ? <RowsSkeleton n={7} /> : rows.length === 0 ? (
          <p className="muted" style={{ padding: 16 }}>{needle ? 'Nothing matches that search.' : 'Nothing here.'}</p>
        ) : (
          <div className="lib-list">
            <AnimatePresence initial={false}>
              {view === 'sources' ? sources.map((j) => {
                const live = liveByJob.get(j.id) || [];
                const st = sourceStatus(j, live.length);
                const vm = vmCopy(j);
                const locked = j.status === 'sending' || j.status === 'clipping';
                return (
                  <motion.div key={j.id} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2 }}
                    className={`lib-row${sel.has(j.id) ? ' on' : ''}`}>
                    <input type="checkbox" aria-label={`Select ${sourceName(j)}`} checked={sel.has(j.id)} disabled={locked} title={locked ? 'Still clipping' : undefined} onChange={() => toggle(j.id)} />
                    <div className="lib-main">
                      <span className="lib-title">
                        {j.source.kind === 'url' ? <a href={j.source.url} target="_blank" rel="noreferrer">{sourceName(j)}</a> : sourceName(j)}
                      </span>
                      <span className="lib-meta">
                        <span>{projects.get(j.projectId) || 'No project'}</span>
                        <span>{j.source.kind === 'url' ? 'Link' : 'Uploaded file'}{j.sourceSeconds ? ` · ${mins(j.sourceSeconds)}` : ''}</span>
                        <span>Added {when(j.createdAt)}</span>
                        {j.finishedAt ? <span>{j.status === 'done' ? 'Clipped' : 'Ended'} {when(j.finishedAt)}</span> : null}
                      </span>
                      {st.note ? <span className="hint lib-note">{st.note}</span> : null}
                      {j.status === 'clipping' || j.status === 'sending' ? <span className="meter lib-progress"><motion.span initial={false} animate={{ width: `${j.progress}%` }} /></span> : null}
                    </div>
                    <div className="lib-side">
                      <Chip tone={st.tone}>{st.label}</Chip>
                      <span className="lib-count" title="Clips found / still on the VM">
                        <b>{j.clipCount}</b> clips found{j.status === 'done' && j.clipCount ? <> · {live.length} on VM</> : null}
                      </span>
                      <Chip tone={vm.tone}>{vm.label}</Chip>
                    </div>
                  </motion.div>
                );
              }) : clips.map((c) => {
                const st = clipStatus(c);
                const job = jobs.get(c.jobId);
                return (
                  <motion.div key={c.id} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2 }}
                    id={`clip-${c.id}`} className={`lib-row${sel.has(c.id) ? ' on' : ''}${c.status === 'deleted' ? ' gone' : ''}${hl === c.id ? ' hl' : ''}`}>
                    <input type="checkbox" aria-label={`Select ${c.title}`} checked={sel.has(c.id)} onChange={() => toggle(c.id)} />
                    <div className="lib-main">
                      <span className="lib-title">{c.montage ? <span className="chip chip-accent" style={{ marginRight: 6 }} title={c.montage.labels.join(' → ')}>🎬 Montage</span> : null}{c.title}</span>
                      {(c.layoutText !== undefined ? c.layoutText : layoutText(c.layout)) ? <span className="lib-meta"><span style={{ fontWeight: 600 }}>{c.layoutText !== undefined ? c.layoutText : layoutText(c.layout)}</span></span> : null}
                      {c.layoutError && (c.layout === 'failed' || c.layout === 'pending') ? <span className="lib-meta"><span>Reason: {c.layoutError}</span></span> : null}
                      {c.layout === 'done' && c.layoutPhoto ? <span className="lib-meta" style={{ alignItems: 'center', gap: 8 }}>{c.layoutPhoto.startsWith('v:') ? <video src={`/api/gallery/file?kind=videos&id=${encodeURIComponent(c.layoutPhoto.slice(2))}`} muted playsInline preload="metadata" width={32} height={32} style={{ borderRadius: 8, objectFit: 'cover' }} /> : <img src={`/api/gallery/file?kind=photos&id=${encodeURIComponent(c.layoutPhoto)}`} alt="Character on this clip" width={32} height={32} style={{ borderRadius: 8, objectFit: 'cover' }} />}<span>Character used</span></span> : null}
                      <span className="lib-meta">
                        <span>{projects.get(c.projectId) || 'No project'}</span>
                        {job ? <span title={sourceName(job)}>From: {sourceName(job).slice(0, 48)}</span> : null}
                        <span>Made {when(c.createdAt)}</span>
                        {c.postedAt ? <span>Posted {when(c.postedAt)}</span> : null}
                        {c.status === 'deleted' ? <span>Deleted {when(c.statusAt)}</span> : <span>{[secs(c.duration), c.size ? gb(c.size) : ''].filter(Boolean).join(' · ')}</span>}
                      </span>
                    </div>
                    <div className="lib-side">
                      <Chip tone={st.tone}>{st.label}</Chip>
                      <span className="lib-scores">
                        <span className={`score ${c.viralScore >= 85 ? 'hi' : c.viralScore >= 70 ? 'mid' : 'lo'}`} title="Viral score">{c.viralScore}<small>viral</small></span>
                        {c.safety?.score != null ? (
                          <span className={`score ${c.safety.verdict === 'pass' ? 'hi' : c.safety.verdict === 'warn' ? 'mid' : 'lo'}`} title="Safety (guidelines + copyright)">{c.safety.score}<small>safe</small></span>
                        ) : <span className="hint">{c.safety?.status === 'checking' ? 'Checking…' : 'Not checked'}</span>}
                      </span>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )}
      </section>

      <AnimatePresence>
        {picked.length ? (
          <motion.div className="lib-bar" initial={{ y: 80, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 80, opacity: 0 }} transition={{ type: 'spring', stiffness: 380, damping: 32 }}>
            <span><b>{picked.length}</b> selected</span>
            {view === 'sources' && !picked.every((id) => jobs.get(id)?.purgedAt) ? (
              <label className="lib-check"><input type="checkbox" checked={withClips} onChange={(e) => setWithClips(e.target.checked)} /> <span>Also delete their clips</span></label>
            ) : null}
            <button type="button" className="btn btn-danger" disabled={busy} onClick={del}>
              {busy ? 'Deleting…' : view === 'sources' && picked.every((id) => jobs.get(id)?.purgedAt) ? 'Remove from list'
                : view === 'clips' && picked.every((id) => s?.library.find((c) => c.id === id)?.status === 'deleted') ? 'Remove from list' : 'Delete from VM'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setSel(new Set())}>Clear</button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
