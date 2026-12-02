'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useAsk } from './Ask';

type Kind = 'trending' | 'cc' | 'approved';
type Cand = {
  id: string; url: string; title: string; channel: string; channelId: string; views: number | null; publishedAt: string | null;
  seconds: number | null; kind: Kind; keyword: string | null; score: number; why: string; subs?: number | null; platform?: 'youtube' | 'twitch'; thumb?: string | null;
  status: 'new' | 'clipping' | 'skipped'; jobId: string | null; foundAt: string;
  job: { status: string; progress: number; clipCount: number; position: number | null; stage: string | null } | null;
};
type Camp = {
  id: string; name: string; platform: string; url: string; footage: string[]; clipped: string[]; brief: string;
  hashtags: string; disclosure: string; rate: string; active: boolean; createdAt: string; clips: number; posted: number;
  overlayAt?: string | null; overlayPos?: string; overlaySize?: number;
  cr?: { status: string; org: string; budgetCents: number; spentCents: number; creators: number; views: number; rates: { platform: string; rate: number; min: number; max: number; budget?: number }[]; checkedAt: string; error: string | null } | null;
};

const usd = (cents: number) => `$${Math.round(cents / 100).toLocaleString('en-US')}`;
const PNAME: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok', x: 'X' };

/** Live numbers from Content Rewards: budget bar, status, pay per platform. */
function CrLive({ cr }: { cr: NonNullable<Camp['cr']> }) {
  const pct = cr.budgetCents ? Math.min(100, Math.round((cr.spentCents / cr.budgetCents) * 100)) : 0;
  const left = cr.budgetCents - cr.spentCents;
  const tone = cr.status !== 'active' || pct >= 97 ? 'bad' : pct >= 85 ? 'warn' : 'ok';
  return (
    <div className="cr-live">
      <div className="cr-live-top">
        <span className={`chip ${cr.status === 'active' ? 'chip-ok' : 'chip-danger'}`}>{cr.status === 'active' ? 'Accepting clips' : cr.status}</span>
        <span className="hint"><b>{usd(left)}</b> left of {usd(cr.budgetCents)} · {cr.creators} clippers · checked {new Date(cr.checkedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
      </div>
      <span className={`cr-bar ${tone}`}><span style={{ width: `${pct}%` }} /></span>
      <div className="cr-rates">
        {cr.rates.map((r) => (
          <span key={r.platform} className={`chip ${r.platform === 'youtube' || r.platform === 'instagram' ? '' : 'chip-muted'}`} title={r.platform === 'youtube' || r.platform === 'instagram' ? 'Nova posts here' : 'Nova doesn’t post here — you would post it yourself'}>
            {PNAME[r.platform] || r.platform} ${(r.rate / 100).toFixed(2)}/1K · min ${(r.min / 100).toFixed(0)}{r.budget ? ` · ${usd(r.budget)}` : ''}
          </span>
        ))}
      </div>
      {cr.error ? <span className="error" style={{ fontSize: 12 }}>Last check: {cr.error}</span> : null}
    </div>
  );
}

const POS: [string, string][] = [['full', 'Full frame'], ['top', 'Top'], ['bottom', 'Bottom'], ['center', 'Center'], ['top-left', 'Top left'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-right', 'Bottom right']];

// The campaign's required overlay: upload it once, pick where it sits; Nova burns it into every clip.
function OverlayBox({ c, onDone, toast }: { c: Camp; onDone: () => void; toast: (t: string, tone?: 'ok' | 'warn') => void }) {
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState(c.overlayPos || 'full');
  const [size, setSize] = useState(c.overlaySize || 100);
  const ask = useAsk();
  const src = c.overlayAt ? `/api/nova-ai/overlay?id=${c.id}&v=${encodeURIComponent(c.overlayAt)}` : null;

  async function send(body: Blob | null, p = pos, sz = size) {
    setBusy(true);
    try {
      const r = await fetch(`/api/nova-ai/overlay?id=${c.id}&pos=${p}&size=${sz}`, { method: 'POST', headers: body ? { 'Content-Type': body.type || 'application/octet-stream' } : {}, body: body || undefined });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error || 'Upload failed.');
      toast(body ? 'Overlay saved — it goes on every new clip of this campaign.' : 'Overlay position saved.');
      onDone();
    } catch (e) { toast((e as Error).message, 'warn'); } finally { setBusy(false); }
  }

  async function remove() {
    if (!(await ask({ title: 'Remove this overlay?', text: 'New clips of this campaign will be posted without it.', ok: 'Remove', danger: true }))) return;
    await fetch(`/api/nova-ai/overlay?id=${c.id}`, { method: 'DELETE' });
    toast('Overlay removed.');
    onDone();
  }

  const place: Record<string, CSSProperties> = {
    full: { inset: 0, width: '100%', height: '100%', objectFit: 'fill' },
    top: { top: '3%', left: '50%', transform: 'translateX(-50%)' },
    bottom: { bottom: '3%', left: '50%', transform: 'translateX(-50%)' },
    center: { top: '50%', left: '50%', transform: 'translate(-50%,-50%)' },
    'top-left': { top: '3%', left: '3%' }, 'top-right': { top: '3%', right: '3%' },
    'bottom-left': { bottom: '3%', left: '3%' }, 'bottom-right': { bottom: '3%', right: '3%' },
  };

  return (
    <div className="ai-ov">
      <div className="ai-ov-phone" aria-label="Where the overlay sits on a clip">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="Campaign overlay" style={{ position: 'absolute', ...(pos === 'full' ? {} : { width: `${size}%` }), ...place[pos] }} />
        ) : <span className="hint" style={{ padding: 8, textAlign: 'center' }}>No overlay</span>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 200 }}>
        <b style={{ fontSize: 14 }}>Required overlay {c.overlayAt ? <span className="chip chip-ok">On every clip</span> : <span className="chip">None</span>}</b>
        <span className="hint">If the brief asks for an overlay (a Twitch banner, a logo), download it from the brief and upload it here. Nova burns it into every clip of this campaign for the whole video, after your watermark.</span>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <label className="btn btn-ghost" style={{ minHeight: 34, fontSize: 13, cursor: busy ? 'wait' : 'pointer' }}>
            {busy ? 'Uploading…' : c.overlayAt ? 'Replace image' : 'Upload overlay (PNG)'}
            <input type="file" accept="image/png,image/webp,image/jpeg" hidden disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) send(f); }} />
          </label>
          {c.overlayAt ? <button type="button" className="btn btn-ghost" style={{ minHeight: 34, fontSize: 13 }} onClick={remove}>Remove</button> : null}
        </div>
        {c.overlayAt ? (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <select className="select" style={{ width: 'auto' }} value={pos} onChange={(e) => { setPos(e.target.value); send(null, e.target.value, size); }}>
              {POS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            {pos !== 'full' ? (
              <label className="hint" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                Width {size}%
                <input type="range" min={10} max={100} step={5} value={size} onChange={(e) => setSize(Number(e.target.value))} onMouseUp={() => send(null)} onTouchEnd={() => send(null)} onKeyUp={() => send(null)} />
              </label>
            ) : <span className="hint">Use “Full frame” for a 1080×1920 transparent overlay.</span>}
          </div>
        ) : null}
      </div>
    </div>
  );
}
type Auto = { enabled: boolean; perDay: number; minScore: number; time: string; minSubs: number; minTwitchViews?: number; allow: { campaigns: boolean; approved: boolean; cc: boolean; trending: boolean } };
type QItem = { id: string; title: string; state: 'clipping' | 'waiting'; progress: number; stage: string | null; position: number; byNovaAi: boolean };
type State = {
  queue: QItem[]; maxParallel: number; ranToday: boolean;
  busy: boolean; youtube: boolean; twitch?: boolean; helper?: { set: boolean; online: boolean }; keywords: string[]; auto: Auto;
  approved: { channelId: string; title: string; url: string }[];
  blocked: { channelId: string; title: string }[];
  campaigns: Camp[]; candidates: Cand[]; lastRunAt: string | null; lastError: string | null;
  log: { at: string; kind: 'found' | 'picked' | 'posted' | 'error' | 'info'; text: string }[];
};

const TABS = [
  { key: 'discover', label: 'Discover' },
  { key: 'campaigns', label: 'Campaigns' },
  { key: 'auto', label: 'Auto-pilot' },
  { key: 'log', label: 'Activity' },
] as const;
type Tab = (typeof TABS)[number]['key'];

const KIND: Record<Kind, { label: string; tone: string; tip: string }> = {
  cc: { label: 'Creative Commons', tone: 'chip-ok', tip: 'Reuse allowed with credit — its clips can auto-post' },
  approved: { label: 'Approved creator', tone: 'chip-ok', tip: 'A creator you approved — its clips can auto-post' },
  trending: { label: 'Trending · needs approval', tone: 'chip-warn', tip: 'Someone else’s video: Nova clips it, but you approve each clip before it posts' },
};
const views = (n: number | null) => (n == null ? '–' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
const len = (s: number | null) => (!s ? '' : s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m` : `${Math.round(s / 60)} min`);
const ago = (iso: string | null) => {
  if (!iso) return '';
  const h = (Date.now() - Date.parse(iso)) / 3_600_000;
  return h < 24 ? `${Math.max(1, Math.round(h))}h ago` : `${Math.round(h / 24)}d ago`;
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'never');

const emptyCamp = { id: '', name: '', platform: 'Content Rewards', url: '', footage: '', brief: '', hashtags: '', disclosure: '#ad', rate: '' };

export default function NovaAiApp() {
  const [s, setS] = useState<State | null>(null);
  const [tab, setTab] = useState<Tab>('discover');
  const [filter, setFilter] = useState<'all' | 'ok' | 'trending' | 'clipping' | 'skipped'>('all');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [form, setForm] = useState<typeof emptyCamp | null>(null);
  const [crLink, setCrLink] = useState('');
  const [crBusy, setCrBusy] = useState(false);
  async function importLink() {
    if (!crLink.trim()) return;
    setCrBusy(true);
    const r = await act({ action: 'campaign-import', url: crLink.trim() });
    setCrBusy(false);
    if (r) { toast(r.created ? `Added “${String(r.name)}” — check its rules, add footage if needed, then Resume.` : `Updated “${String(r.name)}” with the latest numbers.`); setCrLink(''); }
  }
  const [creator, setCreator] = useState('');
  const [auto, setAuto] = useState<Auto | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set()); // clicked, waiting for the server
  const [toasts, setToasts] = useState<{ id: number; text: string; tone: 'ok' | 'warn' }[]>([]);
  const tid = useRef(0);
  const ask = useAsk();
  const toast = useCallback((text: string, tone: 'ok' | 'warn' = 'ok') => {
    const id = ++tid.current;
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);

  const load = useCallback(async () => {
    const r = await fetch('/api/nova-ai', { cache: 'no-store' });
    const j = (await r.json().catch(() => null)) as (State & { ok?: boolean; error?: string }) | null;
    if (j?.ok) { setS(j); setAuto((a) => a ?? j.auto); } else setMsg({ ok: false, text: j?.error || 'Could not load Nova AI.' });
  }, []);
  useEffect(() => { load(); }, [load]);
  const live = !!s?.busy || !!s?.queue.length || pending.size > 0;
  useEffect(() => {
    if (!live) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [live, load]);

  async function act(body: Record<string, unknown>, done?: string): Promise<(Record<string, unknown> & { ok?: boolean }) | false> {
    setMsg(null);
    try {
      const r = await fetch('/api/nova-ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = (await r.json().catch(() => ({}))) as Record<string, unknown> & { ok?: boolean; error?: string };
      if (!j.ok) { toast(j.error || 'Something went wrong.', 'warn'); return false; }
      if (done) toast(done);
      await load();
      return j;
    } catch {
      toast('Could not reach Nova. Check your connection and try again.', 'warn');
      return false;
    }
  }

  async function clip(c: Cand) {
    if (c.kind === 'trending' && !(await ask({
      title: 'Clip someone else’s video?',
      text: `“${c.title}” is from ${c.channel || 'another channel'}. Nova will clip it, but every clip waits for your approval before posting (copyright).`,
      ok: 'Add to queue',
    }))) return;
    setBusyId(c.id);
    setPending((p) => new Set(p).add(c.id));
    const r = await act({ action: 'clip', id: c.id });
    setPending((p) => { const n = new Set(p); n.delete(c.id); return n; });
    setBusyId(null);
    if (r) {
      const busy = (s?.queue.filter((q) => q.state === 'clipping').length || 0) >= (s?.maxParallel || 2);
      toast(busy ? `Added to the queue: “${c.title.slice(0, 50)}”. It starts when a slot frees up.` : `Added to the queue: “${c.title.slice(0, 50)}”. Clipping starts within a minute.`);
    }
  }

  async function setAutoOn(on: boolean) {
    if (!s || !auto) return;
    setAuto({ ...auto, enabled: on });
    const r = await act({ action: 'auto', auto: { enabled: on } });
    if (!r) { setAuto({ ...auto, enabled: !on }); return; }
    toast(on ? `Auto-pilot on — it picks videos every day at ${auto.time}${s.ranToday ? ' (today’s run already happened; use “Run Auto-pilot now” for today)' : ''}.` : 'Auto-pilot off — nothing starts by itself.');
  }

  async function runAutoNow() {
    const r = await act({ action: 'autopick' });
    if (!r) return;
    const picked = (r.picked as string[]) || [];
    toast(picked.length ? `Auto-pilot added ${picked.length} video${picked.length === 1 ? '' : 's'} to the queue.` : 'Nothing matched your Auto-pilot rules right now.', picked.length ? 'ok' : 'warn');
  }

  const shown = useMemo(() => (s?.candidates || []).filter((c) => {
    if (filter === 'all') return c.status !== 'skipped';
    if (filter === 'ok') return c.status === 'new' && c.kind !== 'trending';
    if (filter === 'trending') return c.status === 'new' && c.kind === 'trending';
    if (filter === 'clipping') return c.status === 'clipping';
    return c.status === 'skipped';
  }).sort((a, b) => (a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1) || b.score - a.score), [s, filter]);

  async function saveCamp() {
    if (!form) return;
    if (await act({ action: 'campaign-save', ...form, id: form.id || undefined }, form.id ? 'Campaign saved.' : 'Campaign added.')) setForm(null);
  }

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display"><span className="grad-ai">Nova AI</span></h1>
          <p className="muted">Finds videos worth clipping — trending walkthroughs and full gameplay for your Keywords, Creative Commons videos, creators you approve and campaigns you joined. Turn on Auto-pilot and it picks and clips by itself every day.</p>
        </div>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {s && auto ? (
            <label className="ai-switch ai-switch-sm" data-tip={auto.enabled ? `Picks videos daily at ${auto.time}` : 'Turn on to pick and clip by itself'}>
              <input type="checkbox" checked={auto.enabled} onChange={(e) => setAutoOn(e.target.checked)} />
              <span className="ai-switch-ui" aria-hidden="true" />
              <span>Auto-pilot <b>{auto.enabled ? 'on' : 'off'}</b></span>
            </label>
          ) : null}
          {s ? <button type="button" className="linkish" onClick={() => setTab('auto')}>settings</button> : null}
          <button type="button" className="btn btn-primary" disabled={!s || s.busy || (!s.youtube && !s.twitch)} onClick={() => act({ action: 'discover' }, `Researching ${[s?.twitch ? 'Twitch' : '', s?.youtube ? 'YouTube' : ''].filter(Boolean).join(' + ')}… about a minute.`)}>
            {s?.busy ? 'Researching…' : 'Research now'}
          </button>
        </span>
      </div>

      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      {s && !s.youtube && !s.twitch ? <p className="error">Connect YouTube or Twitch in Settings — Nova AI researches with them.</p> : null}
      {s ? (
        <p className="hint">
          Sources: <b>{s.twitch ? 'Twitch on' : 'Twitch off'}</b>{!s.twitch ? <> (<a href="/settings#twitch">connect</a> — Twitch streams download without the YouTube block)</> : null}
          {' · '}<b>{s.youtube ? 'YouTube on' : 'YouTube off'}</b>
          {' · '}PC helper: <b>{s.helper?.online ? 'running' : s.helper?.set ? 'not running' : 'not set up'}</b>{!s.helper?.online ? <> (<a href="/settings#helper">{s.helper?.set ? 'start it' : 'set up'}</a> — rescues videos YouTube blocks)</> : null}
          {' · '}Kick: paste a kick.com video link in the Studio.
        </p>
      ) : null}
      {s?.lastError ? <p className="error">Last research failed: {s.lastError}</p> : null}

      <AnimatePresence>
        {s && s.queue.length ? (
          <motion.section className="ai-queue" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            <div className="ai-queue-head">
              <h2>Clipping queue</h2>
              <span className="hint">{s.queue.filter((q) => q.state === 'clipping').length} of {s.maxParallel} clipping · {s.queue.filter((q) => q.state === 'waiting').length} waiting · one after another</span>
            </div>
            <AnimatePresence initial={false}>
              {s.queue.map((q) => (
                <motion.div key={q.id} layout className="ai-q" initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 12 }}>
                  <span className={`ai-q-badge ${q.state}`}>{q.state === 'clipping' ? `${q.progress}%` : `#${q.position}`}</span>
                  <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="truncate" style={{ fontWeight: 500 }}>{q.title}</span>
                    {q.state === 'clipping' ? (
                      <span className="bar"><motion.span initial={false} animate={{ width: `${Math.max(3, q.progress)}%` }} /></span>
                    ) : null}
                    <span className="hint">{q.state === 'clipping' ? q.stage || 'Clipping' : q.position === 1 ? 'Next — starts when a slot frees up' : `Waiting · ${q.position - 1} ahead`}{q.byNovaAi ? ' · picked by Auto-pilot' : ''}</span>
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
          </motion.section>
        ) : null}
      </AnimatePresence>

      <div className="segx" role="tablist" aria-label="Nova AI">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)}>
            {tab === t.key ? <motion.span layoutId="ai-seg" className="seg-bg" transition={{ type: 'spring', stiffness: 420, damping: 34 }} /> : null}
            <span className="seg-t">{t.label}{t.key === 'campaigns' && s?.campaigns.length ? <span className="n">{s.campaigns.length}</span> : null}{t.key === 'discover' && s ? <span className="n">{s.candidates.filter((c) => c.status === 'new').length}</span> : null}</span>
          </button>
        ))}
      </div>

      {!s ? <p className="muted">Loading…</p> : null}

      <AnimatePresence mode="wait">
        {s && tab === 'discover' ? (
          <motion.div key="discover" className="page" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2 }}>
            <div className="lib-tools">
              <div className="lib-filters">
                {([['all', 'All'], ['ok', 'Can auto-post'], ['trending', 'Trending'], ['clipping', 'Sent to clip'], ['skipped', 'Skipped']] as const).map(([k, l]) => (
                  <button key={k} type="button" className="st-proj" aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>
                ))}
              </div>
              <span className="hint">Last research {when(s.lastRunAt)} · Keywords: {s.keywords.join(', ') || 'none switched on'}</span>
            </div>
            {shown.length === 0 ? (
              <div className="empty"><p>{s.candidates.length ? 'Nothing in this filter.' : 'No videos yet. Press “Research now”, or wait for the daily run.'}</p></div>
            ) : (
              <motion.div className="ai-grid" initial="hidden" animate="show" variants={{ hidden: {}, show: { transition: { staggerChildren: 0.03 } } }}>
                {shown.map((c) => (
                  <motion.article key={c.id} layout className={`ai-card${c.status === 'skipped' ? ' gone' : ''}`} variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }}>
                    <a href={c.url} target="_blank" rel="noreferrer" className="ai-thumb">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {c.platform === 'twitch' ? (c.thumb ? <img src={c.thumb} alt="" loading="lazy" /> : <span className="ai-thumb-tw">Twitch</span>) : <img src={`https://i.ytimg.com/vi/${c.id}/mqdefault.jpg`} alt="" loading="lazy" />}
                      <span className="ai-len">{len(c.seconds)}</span>
                      <span className={`ai-score ${c.score >= 75 ? 'hi' : c.score >= 55 ? 'mid' : 'lo'}`} title="How good a clipping source it looks">{c.score}</span>
                    </a>
                    <div className="ai-body">
                      <a href={c.url} target="_blank" rel="noreferrer" className="ai-title">{c.title}</a>
                      <span className="hint">{c.channel}{c.subs ? <> · <b>{views(c.subs)}</b> subs</> : null} · {views(c.views)} views · {ago(c.publishedAt)}</span>
                      <div className="ai-chips">
                        {c.platform === 'twitch' ? <span className="chip chip-twitch" title="A Twitch stream recording — downloads without the YouTube block">Twitch</span> : null}
                        <span className={`chip ${KIND[c.kind].tone}`} title={KIND[c.kind].tip}>{KIND[c.kind].label}</span>
                        {c.keyword ? <span className="kw-tag">{c.keyword}</span> : null}
                      </div>
                      <span className="hint">{c.why}</span>
                    </div>
                    <div className="ai-acts">
                      {pending.has(c.id) ? (
                        <span className="chip chip-accent ai-pulse">Adding to queue…</span>
                      ) : c.status === 'clipping' ? (
                        c.job?.status === 'done' ? <a className="chip chip-ok" href="/studio">✓ Clipped · {c.job.clipCount} clips — open Studio</a>
                          : c.job?.status === 'failed' ? <a className="chip chip-danger" href="/studio">Clipping failed — see Studio</a>
                          : c.job?.status === 'waiting' ? <span className="chip chip-accent">⏳ Queued · #{c.job.position ?? '?'} in line</span>
                          : c.job ? <span className="chip chip-accent ai-pulse">✂ Clipping · {c.job.progress}%</span>
                          : <span className="chip">Sent to Studio</span>
                      ) : c.status === 'skipped' ? (
                        <button type="button" className="btn btn-ghost" onClick={() => act({ action: 'unskip', id: c.id })}>Undo skip</button>
                      ) : (
                        <>
                          <button type="button" className="btn btn-primary" disabled={busyId === c.id} onClick={() => clip(c)}>{busyId === c.id ? 'Adding…' : 'Clip this'}</button>
                          <button type="button" className="btn btn-ghost" onClick={() => act({ action: 'skip', id: c.id })}>Skip</button>
                          <button type="button" className="btn btn-ghost" data-tip="Never show or clip this channel" onClick={async () => {
                            if (await ask({ title: `Block ${c.channel || 'this channel'}?`, text: 'Nova will never show or clip their videos again — use it for creators who file copyright claims. You can unblock them in Auto-pilot.', ok: 'Block', danger: true })) act({ action: 'block', channelId: c.channelId, title: c.channel }, `Blocked ${c.channel}.`);
                          }}>Block</button>
                        </>
                      )}
                    </div>
                  </motion.article>
                ))}
              </motion.div>
            )}
          </motion.div>
        ) : null}

        {s && tab === 'campaigns' ? (
          <motion.div key="campaigns" className="page" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2 }}>
            <section className="ai-help">
              <div>
                <h2 style={{ fontSize: 17 }}>How campaigns work</h2>
                <ol className="ai-steps">
                  <li>Find a gaming campaign on a clipping marketplace (Content Rewards is the biggest; Vyro and others too) and press <b>Join</b> with your own account.</li>
                  <li>Connect the same YouTube / Instagram accounts there that Nova posts to, so your views count.</li>
                  <li>Add it here: the campaign link, the footage links it gives you, and the hashtags the brief asks for.</li>
                  <li>Nova clips the footage, puts the ad disclosure first, adds the hashtags, turns on YouTube’s paid-promotion label and posts by your rules.</li>
                  <li>When a clip goes live, Nova emails you the links — submit them on the campaign page within 30 minutes.</li>
                </ol>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
                <a className="btn btn-ghost" href="https://contentrewards.com/discover" target="_blank" rel="noreferrer">Browse Content Rewards</a>
                <button type="button" className="btn btn-primary" onClick={() => setForm({ ...emptyCamp })}>Add a campaign</button>
              </div>
            </section>

            <section className="card cr-import">
              <div style={{ flex: 1, minWidth: 240 }}>
                <h2 style={{ fontSize: 16 }}>Add from a Content Rewards link</h2>
                <span className="hint">Paste the campaign link — Nova fills in the name, pay per platform, budget left and the brief. Nova checks every campaign’s budget daily and emails you (and pauses it) when it runs out or stops.</span>
              </div>
              <div className="cr-import-row">
                <input className="input" placeholder="https://contentrewards.com/c/campaigns/…" value={crLink} onChange={(e) => setCrLink(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') importLink(); }} />
                <button type="button" className="btn btn-primary" disabled={crBusy || !crLink.trim()} onClick={importLink}>{crBusy ? 'Reading…' : 'Add'}</button>
                <button type="button" className="btn btn-ghost" disabled={crBusy} onClick={async () => { setCrBusy(true); await act({ action: 'campaign-check' }, 'Checked every campaign — budgets are up to date.'); setCrBusy(false); }}>Check budgets now</button>
              </div>
            </section>

            <AnimatePresence>
              {form ? (
                <motion.section className="card ai-form" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
                  <h2 style={{ fontSize: 17 }}>{form.id ? 'Edit campaign' : 'New campaign'}</h2>
                  <div className="ai-form-grid">
                    <label className="field"><span>Name</span><input className="input" value={form.name} placeholder="SEGA Metaphor trailer" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
                    <label className="field"><span>Where you joined</span><input className="input" value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })} /></label>
                    <label className="field"><span>Campaign page (where you submit links)</span><input className="input" value={form.url} placeholder="https://…" onChange={(e) => setForm({ ...form, url: e.target.value })} /></label>
                    <label className="field"><span>Pays (for your reference)</span><input className="input" value={form.rate} placeholder="$2 per 1,000 views" onChange={(e) => setForm({ ...form, rate: e.target.value })} /></label>
                    <label className="field"><span>Ad disclosure (goes first)</span><input className="input" value={form.disclosure} onChange={(e) => setForm({ ...form, disclosure: e.target.value })} /></label>
                    <label className="field"><span>Required hashtags / mentions</span><input className="input" value={form.hashtags} placeholder="#MetaphorReFantazio @SEGA" onChange={(e) => setForm({ ...form, hashtags: e.target.value })} /></label>
                  </div>
                  <label className="field"><span>Footage links (one per line — YouTube, Google Drive or Dropbox file links)</span>
                    <textarea className="input" rows={3} value={form.footage} onChange={(e) => setForm({ ...form, footage: e.target.value })} />
                  </label>
                  <label className="field"><span>Brief / rules to remember</span>
                    <textarea className="input" rows={3} value={form.brief} placeholder="e.g. no music, strong first second, YouTube + Instagram only" onChange={(e) => setForm({ ...form, brief: e.target.value })} />
                  </label>
                  <span className="hint">If the footage is a folder or won’t download, download it and upload the file in Studio with “Rights: Campaign …” selected.</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn btn-primary" onClick={saveCamp}>Save</button>
                    <button type="button" className="btn btn-ghost" onClick={() => setForm(null)}>Cancel</button>
                  </div>
                </motion.section>
              ) : null}
            </AnimatePresence>

            {s.campaigns.length === 0 && !form ? <div className="empty"><p>No campaigns yet.</p></div> : null}
            <div className="ai-camps">
              {s.campaigns.map((c) => (
                <motion.section key={c.id} layout className={`ai-camp${c.active ? '' : ' gone'}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
                  <div className="ai-camp-head">
                    <div style={{ minWidth: 0 }}>
                      <h3 className="truncate">{c.name}</h3>
                      <span className="hint">{c.platform}{c.rate ? ` · ${c.rate}` : ''} · {c.clips} clips · {c.posted} posted</span>
                    </div>
                    <span style={{ display: 'flex', gap: 6 }}>
                      {c.url ? <a className="btn btn-ghost" href={c.url} target="_blank" rel="noreferrer">Open</a> : null}
                      <button type="button" className="btn btn-ghost" onClick={() => setForm({ id: c.id, name: c.name, platform: c.platform, url: c.url, footage: c.footage.join('\n'), brief: c.brief, hashtags: c.hashtags, disclosure: c.disclosure, rate: c.rate })}>Edit</button>
                      <button type="button" className="btn btn-ghost" onClick={() => act({ action: 'campaign-save', id: c.id, name: c.name, platform: c.platform, url: c.url, footage: c.footage.join('\n'), brief: c.brief, hashtags: c.hashtags, disclosure: c.disclosure, rate: c.rate, active: !c.active })}>{c.active ? 'Pause' : 'Resume'}</button>
                      <button type="button" className="btn btn-ghost" onClick={async () => (await ask({ title: `Delete “${c.name}”?`, text: 'Its clips stay in your Library.', ok: 'Delete', danger: true })) && act({ action: 'campaign-delete', id: c.id }, 'Campaign deleted.')}>Delete</button>
                    </span>
                  </div>
                  <div className="ai-camp-tags">
                    {c.disclosure ? <span className="chip chip-accent">{c.disclosure}</span> : null}
                    {c.overlayAt ? <span className="chip chip-ok">Overlay ✓</span> : null}
                    {c.hashtags ? <span className="chip">{c.hashtags}</span> : null}
                  </div>
                  {c.cr ? <CrLive cr={c.cr} /> : null}
                  {c.brief ? <p className="hint" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{c.brief}</p> : null}
                  <OverlayBox c={c} onDone={load} toast={toast} />
                  <div className="ai-foot">
                    {c.footage.length === 0 ? <span className="hint">No footage links yet — Edit to add them.</span> : c.footage.map((f) => (
                      <div key={f} className="ai-foot-row">
                        <a href={f} target="_blank" rel="noreferrer" className="truncate">{f}</a>
                        {c.clipped.includes(f) ? <span className="chip chip-ok">Sent to clip</span> : (
                          <button type="button" className="btn btn-primary" style={{ minHeight: 32 }} onClick={() => act({ action: 'campaign-clip', id: c.id, link: f }, `Added “${c.name}” footage to the clipping queue.`)}>Clip</button>
                        )}
                      </div>
                    ))}
                  </div>
                </motion.section>
              ))}
            </div>
          </motion.div>
        ) : null}

        {s && auto && tab === 'auto' ? (
          <motion.div key="auto" className="page" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2 }}>
            <section className="card" style={{ gap: 16 }}>
              <label className="ai-switch">
                <input type="checkbox" checked={auto.enabled} onChange={(e) => setAuto({ ...auto, enabled: e.target.checked })} />
                <span className="ai-switch-ui" aria-hidden="true" />
                <span><b>Auto-pilot</b> — every day Nova AI researches, picks the best videos and starts clipping them by itself.<br /><span className="hint">{auto.enabled ? `Next run: ${s.ranToday ? 'tomorrow' : 'today'} at ${auto.time} (India time).` : 'Off — nothing starts by itself. Switch on, then Save.'}</span></span>
              </label>
              <div className="ai-form-grid">
                <label className="field"><span>Run every day at (India time)</span><input className="input" type="time" value={auto.time} onChange={(e) => setAuto({ ...auto, time: e.target.value })} /></label>
                <label className="field"><span>Videos to start per day</span>
                  <select className="select" value={auto.perDay} onChange={(e) => setAuto({ ...auto, perDay: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}</select>
                </label>
                <label className="field"><span>Trending videos only from channels with</span>
                  <select className="select" value={auto.minSubs} onChange={(e) => setAuto({ ...auto, minSubs: Number(e.target.value) })}>
                    {[[0, 'Any size'], [500000, '500K+ subscribers'], [1000000, '1M+ subscribers'], [2000000, '2M+ subscribers (recommended)'], [5000000, '5M+ subscribers'], [10000000, '10M+ subscribers']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </label>
                <label className="field"><span>Twitch streams only with</span>
                  <select className="select" value={auto.minTwitchViews ?? 20000} onChange={(e) => setAuto({ ...auto, minTwitchViews: Number(e.target.value) })}>
                    {[[0, 'Any views'], [5000, '5K+ views'], [20000, '20K+ views (recommended)'], [50000, '50K+ views'], [100000, '100K+ views']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </label>
                <label className="field"><span>Only videos scoring at least {auto.minScore}</span>
                  <input type="range" min={0} max={100} step={5} value={auto.minScore} onChange={(e) => setAuto({ ...auto, minScore: Number(e.target.value) })} />
                </label>
              </div>
              <div className="field">
                <span>It may pick from</span>
                <div className="ai-allow">
                  {([
                    ['campaigns', 'Campaign footage', 'Campaigns you joined — clips auto-post'],
                    ['approved', 'Approved creators', 'Creators who allow clipping — clips auto-post'],
                    ['cc', 'Creative Commons', 'Reuse allowed with credit — clips auto-post'],
                    ['trending', 'Trending videos', 'Other people’s videos — clipped, but every clip waits for your approval'],
                  ] as const).map(([k, l, d]) => (
                    <label key={k} className={`ai-allow-item${auto.allow[k] ? ' on' : ''}`}>
                      <input type="checkbox" checked={auto.allow[k]} onChange={(e) => setAuto({ ...auto, allow: { ...auto.allow, [k]: e.target.checked } })} />
                      <span><b>{l}</b><span className="hint">{d}</span></span>
                    </label>
                  ))}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-primary" onClick={() => act({ action: 'auto', auto }, 'Auto-pilot settings saved.')}>Save</button>
                <button type="button" className="btn btn-ghost" onClick={runAutoNow} data-tip="Pick and queue videos now using these rules">Run Auto-pilot now</button>
                <span className="hint">After clipping, your posting rules apply: 85+ posts by itself (every 5 min), 70–84 waits for “Confirm”, 50–69 for approval. About 6 YouTube uploads a day fit the free quota.</span>
              </div>
            </section>

            <section className="card" style={{ gap: 12 }}>
              <h2 style={{ fontSize: 17 }}>Blocked channels</h2>
              <p className="hint" style={{ margin: 0 }}>Never shown or clipped — for creators who file copyright claims. Block from any video card in Discover.</p>
              <div className="pillbar">
                {s.blocked.length === 0 ? <span className="hint">None yet.</span> : s.blocked.map((b) => (
                  <span key={b.channelId} className="npill"><span className="npill-in">{b.title}
                    <button type="button" className="linkish" aria-label={`Unblock ${b.title}`} onClick={() => act({ action: 'unblock', channelId: b.channelId }, `Unblocked ${b.title}.`)}>Unblock</button></span></span>
                ))}
              </div>
            </section>

            <section className="card" style={{ gap: 12 }}>
              <h2 style={{ fontSize: 17 }}>Approved creators</h2>
              <p className="hint" style={{ margin: 0 }}>Only add creators who allow clipping (many streamers say so in their channel or run clipping programs). Nova checks their new uploads every day.</p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input className="input" style={{ flex: '1 1 260px' }} value={creator} placeholder="Channel link, @handle or one of their videos" onChange={(e) => setCreator(e.target.value)} />
                <button type="button" className="btn btn-primary" disabled={!creator.trim()} onClick={async () => { if (await act({ action: 'approved-add', input: creator }, 'Creator approved.')) setCreator(''); }}>Approve</button>
              </div>
              <div className="pillbar">
                {s.approved.length === 0 ? <span className="hint">None yet.</span> : s.approved.map((a) => (
                  <span key={a.channelId} className="npill"><span className="npill-in"><a href={a.url} target="_blank" rel="noreferrer">{a.title}</a>
                    <button type="button" className="linkish" aria-label={`Remove ${a.title}`} onClick={() => act({ action: 'approved-remove', channelId: a.channelId })}>✕</button></span></span>
                ))}
              </div>
            </section>
          </motion.div>
        ) : null}

        {s && tab === 'log' ? (
          <motion.div key="log" className="page" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2 }}>
            <section className="card" style={{ gap: 0, padding: 0, overflow: 'hidden' }}>
              {s.log.length === 0 ? <p className="muted" style={{ padding: 16 }}>Nothing yet.</p> : s.log.map((l, i) => (
                <div key={i} className="ai-log">
                  <span className={`ai-log-dot ${l.kind}`} />
                  <span style={{ flex: 1, minWidth: 0 }}>{l.text}</span>
                  <span className="hint" style={{ whiteSpace: 'nowrap' }}>{when(l.at)}</span>
                </div>
              ))}
            </section>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div className="toast-wrap" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div key={t.id} className={`toast ${t.tone}`} initial={{ opacity: 0, y: 16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, x: 40 }}>
              {t.tone === 'ok' ? '✓' : '!'} <span>{t.text}</span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </>
  );
}
