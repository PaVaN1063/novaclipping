'use client';

import { AnimatePresence, motion } from 'framer-motion';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Fold } from './Accordion';
import { useAsk } from './Ask';
import ClipPic from './ClipPic';
import { LibraryTabs } from './PageTabs';
import { RowsSkeleton } from './Skeleton';

type ClipStatus = 'confirm' | 'approval' | 'ready' | 'scheduled' | 'posted' | 'on_hold' | 'deleted';
type Clip = {
  id: string; projectId: string; jobId: string; title: string; size: number; duration: number | null;
  viralScore: number; status: ClipStatus; statusAt: string; createdAt: string;
  scheduledFor: string | null; postedAt: string | null; postedTo: string[];
  safety: { status: string; score: number | null; verdict: 'pass' | 'warn' | 'fail' | null } | null;
  preview?: string | null;
  montage?: { moments: number; labels: string[] } | null;
  layout?: string | null;
  layoutPhoto?: string | null; layoutError?: string | null; layoutText?: string | null;
};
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
  if (j.status === 'sending' || j.status === 'clipping') return { label: `Clipping, ${j.progress}%`, tone: 'accent', note: j.stage || undefined };
  if (j.status === 'waiting') return { label: 'In line', tone: '' };
  if (j.status === 'failed') return { label: 'Failed', tone: 'danger', note: j.error || undefined };
  if (!j.clipCount) return { label: 'No clips found', tone: 'warn' };
  return { label: 'Clipped', tone: 'ok', note: liveClips < j.clipCount ? `${j.clipCount - liveClips} of its clips deleted` : undefined };
}

function vmCopy(j: Job): { label: string; tone: Tone } {
  if (j.purgedAt) return { label: `Deleted ${when(j.purgedAt)}`, tone: 'muted' };
  if (j.status === 'waiting' || j.status === 'sending' || j.status === 'clipping') return { label: 'On the server', tone: '' };
  const end = Date.parse(j.finishedAt || j.createdAt) + KEEP_MS;
  return end > Date.now() ? { label: `On the server until ${when(new Date(end).toISOString())}`, tone: '' } : { label: 'Already cleaned up', tone: 'muted' };
}

function clipStatus(c: Clip): { label: string; tone: Tone } {
  switch (c.status) {
    case 'confirm': return { label: 'Needs a yes', tone: 'warn' };
    case 'approval': return { label: 'Needs approval', tone: 'warn' };
    case 'ready': return { label: 'Ready', tone: 'ok' };
    case 'scheduled': return { label: `Goes out ${when(c.scheduledFor)}`, tone: 'accent' };
    case 'posted': return { label: 'Posted', tone: '' };
    case 'on_hold': return { label: 'On hold', tone: '' };
    default: return { label: 'Deleted', tone: 'muted' };
  }
}

const CLIP_FILTERS: { key: string; label: string; match: (c: Clip) => boolean }[] = [
  { key: 'all', label: 'Every status', match: (c) => c.status !== 'deleted' },
  { key: 'needs', label: 'Needs you', match: (c) => c.status === 'confirm' || c.status === 'approval' },
  { key: 'ready', label: 'Ready', match: (c) => c.status === 'ready' },
  { key: 'scheduled', label: 'Scheduled', match: (c) => c.status === 'scheduled' },
  { key: 'posted', label: 'Posted', match: (c) => c.status === 'posted' },
  { key: 'hold', label: 'On hold', match: (c) => c.status === 'on_hold' },
  { key: 'deleted', label: 'Deleted', match: (c) => c.status === 'deleted' },
];
const SRC_FILTERS: { key: string; label: string; match: (j: Job) => boolean }[] = [
  { key: 'all', label: 'Every status', match: () => true },
  { key: 'clipped', label: 'Clipped', match: (j) => j.status === 'done' },
  { key: 'running', label: 'Clipping', match: (j) => j.status === 'sending' || j.status === 'clipping' },
  { key: 'not', label: 'Not clipped yet', match: (j) => j.status === 'waiting' || j.status === 'failed' },
  { key: 'onvm', label: 'Still on the server', match: (j) => !j.purgedAt && vmCopy(j).tone !== 'muted' },
  { key: 'removed', label: 'Deleted', match: (j) => !!j.purgedAt },
];

// Every source video and every clip on the VM, with what state each is in.
export default function LibraryApp() {
  const ask = useAsk();
  const [s, setS] = useState<State | null>(null);
  const [err, setErr] = useState('');
  const [view, setView] = useState<'sources' | 'clips'>('clips');
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [withClips, setWithClips] = useState(false);
  const [limit, setLimit] = useState(40); // rows shown before "Show more"
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/studio/state', { cache: 'no-store' });
      const j = (await r.json()) as State & { ok?: boolean; error?: string };
      if (!r.ok || j.ok === false) throw new Error(j.error || 'Could not load the library.');
      setS(j); setErr('');
    } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // /library?tab=sources opens the source videos
  useEffect(() => { if (new URLSearchParams(window.location.search).get('tab') === 'sources') setView('sources'); }, []);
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

  function switchView(v: 'sources' | 'clips') {
    setView(v); setFilter('all'); setSel(new Set()); setMsg(null); setLimit(40);
    window.history.replaceState(null, '', v === 'sources' ? '/library?tab=sources' : '/library');
  }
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
          if (!(await ask({ title: `Delete ${picked.length} source video${picked.length > 1 ? 's' : ''}${clipsToo} from the server?`, text: 'This can’t be undone.', ok: 'Delete', danger: true }))) return;
          const r = (await post('/api/library/sources', { action: 'delete', ids: picked, withClips })) as { done?: number; skipped?: number; freed?: number; clipsDeleted?: number; errors?: string[] };
          setMsg({
            ok: !r.errors?.length,
            text: `Deleted ${r.done} from the server${r.freed ? `, ${gb(r.freed)} free again` : ''}${r.clipsDeleted ? `, ${r.clipsDeleted} clips deleted` : ''}${r.skipped ? `, ${r.skipped} still clipping and skipped` : ''}${r.errors?.length ? `. The server said: ${r.errors[0]}` : ''}.`,
          });
        }
      } else {
        const gone = picked.filter((id) => s?.library.find((c) => c.id === id)?.status === 'deleted');
        const live = picked.filter((id) => !gone.includes(id));
        const sched = live.filter((id) => s?.library.find((c) => c.id === id)?.status === 'scheduled').length;
        if (live.length) {
          if (!(await ask({ title: `Delete ${live.length} clip${live.length > 1 ? 's' : ''} from the server?`, text: `${sched ? `${sched} scheduled ${sched > 1 ? 'ones stay' : 'one stays'} until posted. ` : ''}This can’t be undone.`, ok: 'Delete', danger: true }))) return;
          await post('/api/library/bulk', { action: 'delete', ids: live });
        }
        if (gone.length) await post('/api/library/bulk', { action: 'remove', ids: gone });
        setMsg({ ok: true, text: `${live.length ? `Deleted ${live.length - sched} clip${live.length - sched === 1 ? '' : 's'} from the server.` : ''}${gone.length ? ` Removed ${gone.length} from the list.` : ''}`.trim() });
      }
      setSel(new Set());
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally { setBusy(false); }
  }

  const used = s?.storage?.usedBytes ?? 0;
  const space = s?.storage?.limitBytes ?? 0;
  const filters = view === 'sources' ? SRC_FILTERS : CLIP_FILTERS;
  const countFor = (key: string) => view === 'sources'
    ? (s?.jobs || []).filter((SRC_FILTERS.find((x) => x.key === key) || SRC_FILTERS[0]).match).length
    : (s?.library || []).filter((CLIP_FILTERS.find((x) => x.key === key) || CLIP_FILTERS[0]).match).length;
  const chip = (tone: Tone, text: string) => <span className={`chip${tone && tone !== 'muted' ? ` chip-${tone}` : ''}`}>{text}</span>;
  const onlyGone = view === 'sources' ? picked.every((id) => jobs.get(id)?.purgedAt) : picked.every((id) => s?.library.find((c) => c.id === id)?.status === 'deleted');

  return (
    <>
      <header className="page-head">
        <h1>Library</h1>
        {s?.storage ? (
          <div className="space">
            <span className="hint">{gb(used)} of {gb(space)} used</span>
            <span className="progress"><span style={{ width: `${Math.min(100, (used / Math.max(1, space)) * 100)}%`, background: used / Math.max(1, space) >= 0.9 ? 'var(--warn)' : undefined }} /></span>
          </div>
        ) : null}
      </header>

      <LibraryTabs at={view} onPick={(t) => { if (t !== 'clips' && t !== 'sources') return false; switchView(t); return true; }} />

      {err ? <p className="error">{err}</p> : null}
      {msg ? <div className={`banner ${msg.ok ? 'banner-ok' : 'banner-warn'}`} role="status">{msg.text}</div> : null}

      <section className="col" style={{ gap: 14 }}>
        <div className="row wrap">
          <input className="input on-page" style={{ flex: '1 1 220px' }} type="search" placeholder={view === 'sources' ? 'Search videos' : 'Search clips'} aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="select sel-sm" aria-label="Status" value={filter} onChange={(e) => { setFilter(e.target.value); setSel(new Set()); setLimit(40); }}>
            {filters.map((f) => <option key={f.key} value={f.key}>{f.label} ({countFor(f.key)})</option>)}
          </select>
        </div>

        <div className="card" style={{ padding: '6px 24px', gap: 0 }}>
          {!s ? <RowsSkeleton n={7} /> : !rows.length ? <p className="muted" style={{ padding: '20px 0' }}>{needle ? 'Nothing matches that search.' : 'Nothing here.'}</p> : (
            <>
              <label className="line lib-all"><input type="checkbox" checked={allOn} disabled={!selectable.length} onChange={() => setSel(allOn ? new Set() : new Set(selectable))} /><span className="hint">Select all {rows.length}</span></label>
              {view === 'clips' ? clips.slice(0, limit).map((c) => {
                const st = clipStatus(c);
                return (
                  <div key={c.id} className="line lib-line">
                    <input type="checkbox" aria-label={`Select ${c.title}`} checked={sel.has(c.id)} onChange={() => toggle(c.id)} />
                    <Link href={`/studio?clip=${c.id}`} className="lib-open">
                      <ClipPic src={c.preview} className="lib-pic" />
                      <span className="grow"><span className="lib-t">{c.title}</span><span className="hint lib-sub">{[c.montage ? 'Montage' : '', projects.get(c.projectId), c.postedAt ? `posted ${when(c.postedAt)}` : `made ${when(c.createdAt)}`, secs(c.duration), c.size && c.status !== 'deleted' ? gb(c.size) : ''].filter(Boolean).join(', ')}</span></span>
                    </Link>
                    {chip(st.tone, st.label)}
                    <span className="lib-score num" title="Viral score">{c.viralScore}</span>
                  </div>
                );
              }) : sources.slice(0, limit).map((j) => {
                const live = liveByJob.get(j.id) || [];
                const st = sourceStatus(j, live.length);
                const locked = j.status === 'sending' || j.status === 'clipping';
                return (
                  <div key={j.id} className="src-row">
                    <input type="checkbox" aria-label={`Select ${sourceName(j)}`} checked={sel.has(j.id)} disabled={locked} title={locked ? 'Still clipping' : undefined} onChange={() => toggle(j.id)} />
                    <Fold id={`src-${j.id}`} title={sourceName(j)} meta={<span style={st.tone === 'danger' ? { color: 'var(--warn)' } : undefined}>{j.status === 'done' && j.clipCount ? `${live.length} of ${j.clipCount} clips here` : st.label}, {vmCopy(j).label.replace(/^./, (x) => x.toLowerCase())}</span>}>
                      {live.length ? <div className="src-clips">{live.slice(0, 12).map((c) => <Link key={c.id} href={`/studio?clip=${c.id}`} aria-label={c.title}><ClipPic src={c.preview} score={c.viralScore} /></Link>)}</div> : null}
                      <div className="kv">
                        <div><p>Project</p><p>{projects.get(j.projectId) || 'No project'}</p></div>
                        <div><p>Added</p><p>{when(j.createdAt)}</p></div>
                        {j.finishedAt ? <div><p>{j.status === 'done' ? 'Clipped' : 'Stopped'}</p><p>{when(j.finishedAt)}</p></div> : null}
                        {j.sourceSeconds ? <div><p>Length</p><p>{mins(j.sourceSeconds)}</p></div> : null}
                      </div>
                      {st.note ? <p className="hint">{st.note}</p> : null}
                      {j.source.kind === 'url' ? <a className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} href={j.source.url} target="_blank" rel="noreferrer">Open the original</a> : null}
                    </Fold>
                  </div>
                );
              })}
              {rows.length > limit ? <button type="button" className="btn btn-text" style={{ minHeight: 60 }} onClick={() => setLimit(limit + 60)}>Show {Math.min(60, rows.length - limit)} more</button> : null}
            </>
          )}
        </div>
      </section>

      <AnimatePresence>
        {picked.length ? (
          <motion.div className="bar-sel" initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} transition={{ duration: 0.25 }}>
            <p><b className="num">{picked.length}</b> selected</p>
            <span className="row wrap">
              {view === 'sources' && !onlyGone ? <label className="row hint" style={{ gap: 8 }}><input type="checkbox" checked={withClips} onChange={(e) => setWithClips(e.target.checked)} /> Delete their clips too</label> : null}
              <button type="button" className="btn btn-text" onClick={() => setSel(new Set())}>Clear</button>
              <button type="button" className="btn btn-ghost" style={{ color: 'var(--danger)' }} disabled={busy} onClick={del}>{busy ? 'Deleting…' : onlyGone ? 'Remove from the list' : 'Delete from the server'}</button>
            </span>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
