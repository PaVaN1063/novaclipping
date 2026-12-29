'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Fold, Folds } from './Accordion';
import { useAsk } from './Ask';
import CategoryIdeas from './CategoryIdeas';
import { IconRefresh } from './Icons';
import KeywordsApp from './KeywordsApp';

type Kind = 'trending' | 'cc' | 'approved';
type Cand = {
  id: string; url: string; title: string; channel: string; channelId: string; views: number | null; publishedAt: string | null;
  seconds: number | null; kind: Kind; keyword: string | null; score: number; why: string; subs?: number | null; platform?: 'youtube' | 'twitch'; thumb?: string | null;
  status: 'new' | 'clipping' | 'skipped'; jobId: string | null; foundAt: string;
  job: { status: string; progress: number; clipCount: number; position: number | null; stage: string | null } | null;
};
type Auto = { enabled: boolean; perDay: number; minScore: number; time: string; minSubs: number; minTwitchViews?: number; allow: { campaigns?: boolean; approved: boolean; cc: boolean; trending: boolean } };
type QItem = { id: string; title: string; state: 'clipping' | 'waiting'; progress: number; stage: string | null; position: number; byNovaAi: boolean };
type State = {
  queue: QItem[]; maxParallel: number; ranToday: boolean;
  busy: boolean; youtube: boolean; twitch?: boolean; helper?: { set: boolean; online: boolean }; keywords: string[]; auto: Auto;
  approved: { channelId: string; title: string; url: string }[];
  blocked: { channelId: string; title: string }[];
  candidates: Cand[]; lastRunAt: string | null; lastError: string | null;
  log: { at: string; kind: 'found' | 'picked' | 'posted' | 'error' | 'info'; text: string }[];
};

const KIND: Record<Kind, string> = { cc: 'free to reuse', approved: 'a creator you approved', trending: 'trending, you approve every clip' };
type Filter = 'all' | 'approved' | 'cc' | 'trending' | 'clipping' | 'skipped';
const FILTERS: { key: Filter; label: string; match: (c: Cand) => boolean }[] = [
  { key: 'all', label: 'All', match: (c) => c.status === 'new' },
  { key: 'approved', label: 'Approved creators', match: (c) => c.status === 'new' && c.kind === 'approved' },
  { key: 'cc', label: 'Free to reuse', match: (c) => c.status === 'new' && c.kind === 'cc' },
  { key: 'trending', label: 'Trending', match: (c) => c.status === 'new' && c.kind === 'trending' },
  { key: 'clipping', label: 'Sent to clip', match: (c) => c.status === 'clipping' },
  { key: 'skipped', label: 'Skipped', match: (c) => c.status === 'skipped' },
];
const views = (n: number | null) => (n == null ? '–' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
const len = (s: number | null) => (!s ? '' : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);
const ago = (iso: string | null) => {
  if (!iso) return '';
  const h = (Date.now() - Date.parse(iso)) / 3_600_000;
  return h < 24 ? `${Math.max(1, Math.round(h))} h ago` : `${Math.round(h / 24)} days ago`;
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'never');


export default function NovaAiApp() {
  const [s, setS] = useState<State | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [many, setMany] = useState(false); // show the whole list, not only the best few
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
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
    toast(on ? `Autopilot is on. It picks videos every day at ${auto.time}${s.ranToday ? ', starting tomorrow' : ''}.` : 'Autopilot is off. Nothing starts by itself.');
  }

  async function runAutoNow() {
    const r = await act({ action: 'autopick' });
    if (!r) return;
    const picked = (r.picked as string[]) || [];
    toast(picked.length ? `Autopilot added ${picked.length} video${picked.length === 1 ? '' : 's'} to the queue.` : 'Nothing matched your autopilot rules right now.', picked.length ? 'ok' : 'warn');
  }

  const shown = useMemo(() => (s?.candidates || []).filter(FILTERS.find((f) => f.key === filter)!.match).sort((a, b) => b.score - a.score), [s, filter]);
  const visible = many ? shown : shown.slice(0, 6);
  const running = s?.queue.filter((q) => q.state === 'clipping').length || 0;
  const last = s?.log[0];

  const action = (c: Cand) => {
    if (pending.has(c.id)) return <span className="chip chip-accent">Adding…</span>;
    if (c.status === 'clipping') {
      if (c.job?.status === 'done') return <a className="btn btn-ghost" href="/studio">See {c.job.clipCount} clips</a>;
      if (c.job?.status === 'failed') return <a className="chip chip-danger" href="/studio">Clipping failed</a>;
      if (c.job?.status === 'waiting') return <span className="chip">Number {c.job.position ?? '?'} in line</span>;
      return <span className="chip chip-accent">{c.job ? `Clipping, ${c.job.progress}%` : 'Sent to clip'}</span>;
    }
    if (c.status === 'skipped') return (
      <>
        <button type="button" className="btn btn-ghost" onClick={() => act({ action: 'unskip', id: c.id })}>Bring back</button>
        <button type="button" className="btn btn-text" onClick={() => block(c)}>Block channel</button>
      </>
    );
    return (
      <>
        <button type="button" className="btn btn-primary" disabled={busyId === c.id} onClick={() => clip(c)}>{busyId === c.id ? 'Adding…' : 'Clip this'}</button>
        <button type="button" className="btn btn-text" onClick={() => act({ action: 'skip', id: c.id }, 'Skipped. It is under “Skipped” if you change your mind.')}>Skip</button>
      </>
    );
  };
  async function block(c: Cand) {
    if (await ask({ title: `Block ${c.channel || 'this channel'}?`, text: 'Nova never shows or clips their videos again. Use it for creators who file copyright claims. You can unblock them below.', ok: 'Block', danger: true })) await act({ action: 'block', channelId: c.channelId, title: c.channel }, `Blocked ${c.channel}.`);
  }

  return (
    <>
      <header className="page-head">
        <div>
          <p className="muted">{s?.busy ? 'Nova AI is looking now' : s?.lastRunAt ? `Nova AI last looked ${when(s.lastRunAt)}` : 'Nova AI looks every day'}</p>
          <h1>Videos worth clipping</h1>
        </div>
        <button type="button" className="btn btn-ghost" disabled={!s || s.busy || (!s.youtube && !s.twitch)} onClick={() => act({ action: 'discover' }, 'Looking for new videos. It takes about a minute.')}><IconRefresh /> {s?.busy ? 'Looking…' : 'Look again'}</button>
      </header>

      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      {s && !s.youtube && !s.twitch ? <div className="banner banner-warn"><span>Connect YouTube or Twitch in <a href="/settings">Settings</a>. Nova AI searches with them.</span></div> : null}
      {s?.lastError ? <p className="error">The last search failed: {s.lastError}</p> : null}

      {s && auto ? (
        <section className="card" style={{ padding: '10px 24px' }}>
          <label className="switch-row">
            <span className="grow"><span style={{ fontWeight: 550 }}>Autopilot</span><span className="hint">{auto.enabled ? `Nova picks ${auto.perDay} ${auto.perDay === 1 ? 'video' : 'videos'} every day at ${auto.time} and clips ${auto.perDay === 1 ? 'it' : 'them'} without asking you.` : 'Turn it on and Nova picks and clips videos every day without asking you.'}</span></span>
            <span className="ai-switch"><input type="checkbox" role="switch" aria-label="Autopilot" checked={auto.enabled} onChange={(e) => setAutoOn(e.target.checked)} /><span className="ai-switch-ui" aria-hidden="true" /></span>
          </label>
        </section>
      ) : null}

      {s?.queue.length ? (
        <Folds>
          <Fold id="ai-queue" title="Being clipped" meta={`${running} running, ${s.queue.length - running} waiting`}>
            <div>
              {s.queue.map((q) => (
                <div key={q.id} className="line">
                  <div className="col grow" style={{ gap: 8 }}>
                    <span className="row" style={{ justifyContent: 'space-between' }}><span className="truncate">{q.title}</span><span className="hint num">{q.state === 'clipping' ? `${q.progress}%` : `Number ${q.position}`}</span></span>
                    {q.state === 'clipping' ? <span className="progress" style={{ flex: 'none' }}><span style={{ width: `${Math.max(3, q.progress)}%` }} /></span> : null}
                    <span className="hint">{q.state === 'clipping' ? q.stage || 'Clipping' : 'Waiting for its turn'}{q.byNovaAi ? ', picked by autopilot' : ''}</span>
                  </div>
                </div>
              ))}
            </div>
          </Fold>
        </Folds>
      ) : null}

      <section className="col" style={{ gap: 14 }}>
        <div className="tabs" role="tablist" aria-label="Which videos">
          {FILTERS.map((f) => <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} onClick={() => { setFilter(f.key); setMany(false); }}>{f.label} <b>{(s?.candidates || []).filter(f.match).length}</b></button>)}
        </div>
        {!s ? <p className="muted">Loading…</p> : !shown.length ? (
          <div className="empty"><p>{s.candidates.length ? 'No videos here.' : 'No videos yet. Press “Look again”, or wait for the daily search.'}</p></div>
        ) : (
          <div className="card" style={{ padding: '6px 24px', gap: 0 }}>
            <AnimatePresence initial={false}>
              {visible.map((c) => (
                <motion.article key={c.id} layout="position" className="find" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
                  <a href={c.url} target="_blank" rel="noreferrer" className="find-pic" aria-label={`Watch ${c.title}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {c.platform === 'twitch' ? (c.thumb ? <img src={c.thumb} alt="" loading="lazy" /> : <span>Twitch</span>) : <img src={`https://i.ytimg.com/vi/${c.id}/mqdefault.jpg`} alt="" loading="lazy" />}
                    {c.seconds ? <span className="pic-len">{len(c.seconds)}</span> : null}
                  </a>
                  <div className="find-text">
                    <h3><a href={c.url} target="_blank" rel="noreferrer">{c.title}</a></h3>
                    <p className="hint">{c.channel}, {KIND[c.kind]}. {views(c.views)} views{c.publishedAt ? `, ${ago(c.publishedAt)}` : ''}</p>
                    {c.why ? <p style={{ fontSize: 14 }}>{c.why}</p> : null}
                  </div>
                  <p className="find-score"><b>{c.score}</b><span className="hint">match</span></p>
                  <div className="row find-acts">{action(c)}</div>
                </motion.article>
              ))}
            </AnimatePresence>
            {shown.length > visible.length ? <button type="button" className="btn btn-text" style={{ minHeight: 60, borderTop: '1px solid var(--line)', borderRadius: 0 }} onClick={() => setMany(true)}>Show {shown.length - visible.length} more</button> : null}
          </div>
        )}
      </section>

      {s && auto ? (
        <Folds label="Nova AI settings">
          <Fold id="ai-rules" title="Autopilot rules" meta={`${auto.perDay} a day at ${auto.time}, match ${auto.minScore} or more`}>
            <div className="form-grid">
              <label className="field"><span>Run every day at</span><input className="input" type="time" value={auto.time} onChange={(e) => setAuto({ ...auto, time: e.target.value })} /></label>
              <label className="field"><span>Videos a day</span>
                <select className="select" value={auto.perDay} onChange={(e) => setAuto({ ...auto, perDay: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}</select>
              </label>
              <label className="field"><span>Lowest match</span>
                <select className="select" value={auto.minScore} onChange={(e) => setAuto({ ...auto, minScore: Number(e.target.value) })}>{Array.from(new Set([0, 25, 50, 55, 60, 65, 70, 75, 80, 85, 90, auto.minScore])).sort((x, y) => x - y).map((n) => <option key={n} value={n}>{n === 0 ? 'Any' : n}</option>)}</select>
              </label>
              <label className="field"><span>Smallest channel for trending videos</span>
                <select className="select" value={auto.minSubs} onChange={(e) => setAuto({ ...auto, minSubs: Number(e.target.value) })}>
                  {[[0, 'Any size'], [500000, '500,000 subscribers'], [1000000, '1 million subscribers'], [2000000, '2 million subscribers'], [5000000, '5 million subscribers'], [10000000, '10 million subscribers']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <label className="field"><span>Fewest views for Twitch streams</span>
                <select className="select" value={auto.minTwitchViews ?? 20000} onChange={(e) => setAuto({ ...auto, minTwitchViews: Number(e.target.value) })}>
                  {[[0, 'Any'], [5000, '5,000'], [20000, '20,000'], [50000, '50,000'], [100000, '100,000']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
            </div>
            <div>
              {([
                ['approved', 'Creators you approved', 'They allow clips, so good clips can post by themselves'],
                ['cc', 'Videos that are free to reuse', 'Creative Commons, with credit. Good clips can post by themselves'],
                ['trending', 'Trending videos', 'From other people, so every clip waits for your approval'],
              ] as const).map(([k, l, t]) => (
                <label key={k} className="switch-row">
                  <span className="grow">{l}<span className="hint">{t}</span></span>
                  <span className="ai-switch"><input type="checkbox" role="switch" aria-label={l} checked={auto.allow[k]} onChange={(e) => setAuto({ ...auto, allow: { ...auto.allow, [k]: e.target.checked } })} /><span className="ai-switch-ui" aria-hidden="true" /></span>
                </label>
              ))}
            </div>
            <div className="row wrap">
              <button type="button" className="btn btn-primary" onClick={() => act({ action: 'auto', auto }, 'Saved.')}>Save</button>
              <button type="button" className="btn btn-ghost" onClick={runAutoNow}>Pick videos now</button>
            </div>
          </Fold>
          <Fold id="ai-topics" title="Topics" meta={s.keywords.length ? s.keywords.join(', ') : 'None are switched on'}><KeywordsApp /></Fold>
          <Fold id="ai-approved" title="Creators you approved" meta={s.approved.length ? `${s.approved.length}, checked every day` : 'Nobody yet'}>
            <p className="hint">Only add creators who allow clips. Many streamers say so on their channel.</p>
            <div className="row wrap">
              <input className="input" style={{ flex: '1 1 240px' }} value={creator} placeholder="Channel link or @name" aria-label="Channel" onChange={(e) => setCreator(e.target.value)} />
              <button type="button" className="btn btn-ghost" disabled={!creator.trim()} onClick={async () => { if (await act({ action: 'approved-add', input: creator }, 'Creator approved.')) setCreator(''); }}>Approve</button>
            </div>
            {s.approved.length ? <div>{s.approved.map((a) => <div key={a.channelId} className="line"><a className="grow" href={a.url} target="_blank" rel="noreferrer">{a.title}</a><button type="button" className="btn btn-text" onClick={() => act({ action: 'approved-remove', channelId: a.channelId })}>Remove</button></div>)}</div> : null}
          </Fold>
          <Fold id="ai-blocked" title="Blocked channels" meta={s.blocked.length ? `${s.blocked.length}, never shown` : 'Nobody is blocked'}>
            {s.blocked.length ? <div>{s.blocked.map((b) => <div key={b.channelId} className="line"><span className="grow">{b.title}</span><button type="button" className="btn btn-text" onClick={() => act({ action: 'unblock', channelId: b.channelId }, `Unblocked ${b.title}.`)}>Unblock</button></div>)}</div> : <p className="muted">Skip a video, then press “Block channel” under Skipped. Use it for creators who file copyright claims.</p>}
          </Fold>
          <Fold id="ai-new" title="New content ideas" meta="Other kinds of videos your channel could try"><CategoryIdeas /></Fold>
          <Fold id="ai-sources" title="Where Nova looks" meta={[s.youtube ? 'YouTube' : '', s.twitch ? 'Twitch' : ''].filter(Boolean).join(' and ') || 'Nothing connected'}>
            <div className="kv">
              <div><p>YouTube</p><p>{s.youtube ? 'On' : <a href="/settings#youtube">Connect it</a>}</p></div>
              <div><p>Twitch</p><p>{s.twitch ? 'On' : <a href="/settings#twitch">Connect it</a>}</p></div>
              <div><p>Helper on your PC</p><p>{s.helper?.online ? 'Running' : <a href="/settings#helper">{s.helper?.set ? 'Not running, start it' : 'Set it up'}</a>}</p></div>
            </div>
            <p className="hint">The helper downloads videos that YouTube blocks on the server. For Kick, paste the video link in Create, Clips.</p>
          </Fold>
          <Fold id="ai-log" title="What Nova did" meta={last ? last.text : 'Nothing yet'}>
            {s.log.length ? <div>{s.log.slice(0, 30).map((l, i) => <div key={i} className="line"><span className="grow" style={l.kind === 'error' ? { color: 'var(--warn)' } : undefined}>{l.text}</span><span className="hint" style={{ whiteSpace: 'nowrap' }}>{when(l.at)}</span></div>)}</div> : <p className="muted">Every search and every pick is listed here.</p>}
          </Fold>
        </Folds>
      ) : null}

      <div className="toast-wrap" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => <motion.div key={t.id} className={`toast ${t.tone}`} initial={{ opacity: 0, y: -14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>{t.text}</motion.div>)}
        </AnimatePresence>
      </div>
    </>
  );
}
