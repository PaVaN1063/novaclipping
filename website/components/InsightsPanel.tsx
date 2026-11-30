'use client';

import { motion } from 'framer-motion';
import { useCallback, useEffect, useState } from 'react';
import { IconInstagram, IconRefresh, IconYouTube } from './Icons';

type PostStat = { title: string; url: string | null; at: string | null; views: number | null; likes: number | null; comments: number | null; shares?: number | null; saves?: number | null };
type Data = {
  ok: boolean; at: string;
  nova: {
    clipsMade: number; postedYoutube: number; postedInstagram: number; waiting: number; onHold: number;
    avgViral: number | null; bestClip: { title: string; viral: number } | null;
    safetyChecked: number; safetyPass: number; safetyWarn: number; safetyFail: number;
    jobsDone: number; jobsFailed: number; clippingNow: number; postsQueued: number; postsFailed: number;
    storageGb: number; storageLimitGb: number; ideasRuns: number; last7Posts: number;
  };
  youtube: { ok: boolean; error?: string; channel?: string; subscribers?: number | null; views?: number | null; videos?: number | null; recent: PostStat[]; totals?: { views: number; likes: number; comments: number } };
  instagram: { ok: boolean; error?: string; account?: string; followers?: number | null; posts?: number | null; recent: PostStat[]; totals?: { views: number; likes: number; comments: number } };
};

const n = (v: number | null | undefined) => (v === null || v === undefined ? '–' : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${(v / 1e3).toFixed(1)}K` : v.toLocaleString('en-IN'));
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '');

function Pill({ label, value, note, tone, href }: { label: string; value: string | number; note?: string; tone?: 'ok' | 'warn' | 'accent'; href?: string }) {
  const body = (
    <>
      <span className={`npill-dot${tone ? ` ${tone}` : ''}`} />
      <span className="npill-v">{value}</span>
      <span className="npill-k">{label}</span>
      {note ? <span className="npill-n">{note}</span> : null}
    </>
  );
  return (
    <motion.div variants={item} className="npill">
      {href ? <a href={href} className="npill-in">{body}</a> : <span className="npill-in">{body}</span>}
    </motion.div>
  );
}

const list = { hidden: {}, show: { transition: { staggerChildren: 0.04 } } };
const item = { hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0, transition: { duration: 0.25 } } };

function Ring({ value }: { value: number | null }) {
  const v = value ?? 0;
  const r = 34;
  const c = 2 * Math.PI * r;
  const tone = v >= 85 ? 'var(--ok)' : v >= 70 ? 'var(--accent)' : 'var(--warn)';
  return (
    <svg width="88" height="88" viewBox="0 0 88 88" role="img" aria-label={`Average viral score ${value ?? 'none'}`}>
      <circle cx="44" cy="44" r={r} fill="none" stroke="var(--border-2)" strokeWidth="8" />
      <motion.circle cx="44" cy="44" r={r} fill="none" stroke={tone} strokeWidth="8" strokeLinecap="round" transform="rotate(-90 44 44)"
        strokeDasharray={c} initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c * (1 - v / 100) }} transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }} />
      <text x="44" y="50" textAnchor="middle" className="ring-num">{value ?? '–'}</text>
    </svg>
  );
}

function Bars({ rows, ig }: { rows: PostStat[]; ig?: boolean }) {
  if (!rows.length) return <p className="hint">No posts from Nova yet.</p>;
  const max = Math.max(1, ...rows.map((r) => r.views || 0));
  return (
    <div className="barlist">
      {rows.map((r, i) => (
        <div key={i} className="barrow">
          <div className="barrow-top">
            <span className="barrow-title">{r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> : r.title}</span>
            <span className="barrow-v">{n(r.views)}<small> views</small></span>
          </div>
          <span className="bar"><motion.span initial={{ width: 0 }} animate={{ width: `${Math.max(2, ((r.views || 0) / max) * 100)}%` }} transition={{ duration: 0.7, delay: i * 0.04 }} /></span>
          <span className="barrow-meta">{day(r.at)} · ♥ {n(r.likes)} · 💬 {n(r.comments)}{ig ? ` · ↗ ${n(r.shares)}` : ''}</span>
        </div>
      ))}
    </div>
  );
}

function Metrics({ items }: { items: { label: string; value: string }[] }) {
  return (
    <div className="metrics">
      {items.map((m) => (
        <div key={m.label} className="metric"><span className="metric-v">{m.value}</span><span className="metric-k">{m.label}</span></div>
      ))}
    </div>
  );
}

// Everything Nova knows: what it made, and what YouTube and Instagram say.
export default function InsightsPanel() {
  const [d, setD] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const load = useCallback(async (fresh = false) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/insights${fresh ? '?fresh=1' : ''}`, { cache: 'no-store' });
      const j = (await r.json()) as Data & { error?: string };
      if (!j.ok) throw new Error(j.error || 'Could not load insights.');
      setD(j); setErr('');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!d) return <section className="ins-band"><p className="muted">{err || 'Loading insights…'}</p></section>;
  const { nova, youtube: yt, instagram: ig } = d;
  const safeTotal = Math.max(1, nova.safetyPass + nova.safetyWarn + nova.safetyFail);
  const storePct = Math.min(100, (nova.storageGb / Math.max(1, nova.storageLimitGb)) * 100);
  return (
    <>
      <section className="ins-band">
        <div className="ins-band-head">
          <h2 style={{ fontSize: 18 }}>Nova Clipping</h2>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className="hint">Updated {new Date(d.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span>
            <button type="button" className={`icon-btn${busy ? ' spin' : ''}`} aria-label="Refresh" data-tip={busy ? 'Refreshing…' : 'Refresh'} disabled={busy} onClick={() => load(true)}><IconRefresh /></button>
          </span>
        </div>

        <motion.div className="pillbar" variants={list} initial="hidden" animate="show">
          <Pill label="clips made" value={nova.clipsMade} note={`${nova.jobsDone} videos${nova.jobsFailed ? ` · ${nova.jobsFailed} failed` : ''}`} href="/library" />
          <Pill label="posted" value={nova.postedYoutube + nova.postedInstagram} note={`YT ${nova.postedYoutube} · IG ${nova.postedInstagram} · ${nova.last7Posts} this week`} tone="ok" />
          <Pill label="waiting for you" value={nova.waiting} note={nova.onHold ? `${nova.onHold} on hold` : undefined} tone={nova.waiting ? 'accent' : undefined} href="/studio" />
          <Pill label="in posting queue" value={nova.postsQueued} note={nova.postsFailed ? `${nova.postsFailed} failed` : nova.clippingNow ? `${nova.clippingNow} clipping now` : undefined} tone={nova.postsFailed ? 'warn' : undefined} />
          <Pill label="idea runs" value={nova.ideasRuns} href="/ideas" />
          <motion.div variants={item} className="npill npill-meter">
            <span className="npill-in">
              <span className="npill-k">Storage</span>
              <span className="npill-v">{nova.storageGb} GB</span>
              <span className="meter"><motion.span initial={{ width: 0 }} animate={{ width: `${storePct}%` }} transition={{ duration: 0.8 }} className={storePct > 85 ? 'full' : ''} /></span>
              <span className="npill-n">of {nova.storageLimitGb} GB</span>
            </span>
          </motion.div>
        </motion.div>

        <div className="ins-split">
          <div className="ins-ring">
            <Ring value={nova.avgViral} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
              <span className="metric-k">Average viral score</span>
              {nova.bestClip ? <span className="truncate" style={{ fontSize: 14 }}>Best: <b>{nova.bestClip.viral}</b> · {nova.bestClip.title}</span> : <span className="hint">No clips yet</span>}
            </div>
          </div>
          <div className="ins-safety">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span className="metric-k">Safety checks · {nova.safetyChecked}</span>
              <span className="hint">guidelines + copyright</span>
            </div>
            <div className="stack" role="img" aria-label={`${nova.safetyPass} passed, ${nova.safetyWarn} warnings, ${nova.safetyFail} failed`}>
              <motion.span className="ok" initial={{ width: 0 }} animate={{ width: `${(nova.safetyPass / safeTotal) * 100}%` }} transition={{ duration: 0.7 }} />
              <motion.span className="warn" initial={{ width: 0 }} animate={{ width: `${(nova.safetyWarn / safeTotal) * 100}%` }} transition={{ duration: 0.7, delay: 0.1 }} />
              <motion.span className="bad" initial={{ width: 0 }} animate={{ width: `${(nova.safetyFail / safeTotal) * 100}%` }} transition={{ duration: 0.7, delay: 0.2 }} />
            </div>
            <div className="legend"><span><i className="ok" /> {nova.safetyPass} passed</span><span><i className="warn" /> {nova.safetyWarn} need you</span><span><i className="bad" /> {nova.safetyFail} on hold</span></div>
          </div>
        </div>
      </section>

      <div className="plat-grid">
        <motion.section className="plat plat-yt" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
          <div className="plat-head"><span className="plat-ico" style={{ color: 'var(--yt)' }}><IconYouTube size={22} /></span><h2>YouTube</h2>{yt.channel ? <span className="hint truncate">{yt.channel}</span> : null}</div>
          {!yt.ok ? <p className="error">{yt.error}</p> : (
            <>
              <Metrics items={[
                { label: 'subscribers', value: n(yt.subscribers) },
                { label: 'channel views', value: n(yt.views) },
                { label: 'videos', value: n(yt.videos) },
                { label: 'views on Nova posts', value: n(yt.totals?.views) },
              ]} />
              <Bars rows={yt.recent} />
            </>
          )}
        </motion.section>
        <motion.section className="plat plat-ig" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, delay: 0.08 }}>
          <div className="plat-head"><span className="plat-ico" style={{ color: 'var(--ig)' }}><IconInstagram size={22} /></span><h2>Instagram</h2>{ig.account ? <span className="hint truncate">{ig.account}</span> : null}</div>
          {!ig.ok ? <p className="error">{ig.error}</p> : (
            <>
              <Metrics items={[
                { label: 'followers', value: n(ig.followers) },
                { label: 'posts', value: n(ig.posts) },
                { label: 'views on Nova Reels', value: n(ig.totals?.views) },
                { label: 'likes', value: n(ig.totals?.likes) },
              ]} />
              <Bars rows={ig.recent} ig />
            </>
          )}
        </motion.section>
      </div>
    </>
  );
}
