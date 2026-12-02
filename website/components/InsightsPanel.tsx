'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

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

function Stat({ label, value, note, href }: { label: string; value: string | number; note?: string; href?: string }) {
  const inner = (
    <>
      <span className="ins-label">{label}{href ? ' →' : ''}</span>
      <span className="ins-value">{value}</span>
      {note ? <span className="hint">{note}</span> : null}
    </>
  );
  return href ? <Link href={href} className="ins-stat" title={`Open ${label}`}>{inner}</Link> : <div className="ins-stat">{inner}</div>;
}

function PostTable({ rows, ig }: { rows: PostStat[]; ig?: boolean }) {
  if (!rows.length) return <p className="hint">No posts from Nova yet.</p>;
  return (
    <div className={`ins-table${ig ? ' ig' : ''}`} role="table">
      <div className="ins-row ins-head" role="row"><span>Post</span><span>Views</span><span>Likes</span><span>Comments</span>{ig ? <span>Shares</span> : null}</div>
      {rows.map((r, i) => (
        <div key={i} className="ins-row" role="row">
          <span className="ins-title">{r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> : r.title} <span className="hint">{day(r.at)}</span></span>
          <span>{n(r.views)}</span><span>{n(r.likes)}</span><span>{n(r.comments)}</span>{ig ? <span>{n(r.shares)}</span> : null}
        </div>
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

  if (!d) return <section className="card"><p className="muted">{err || 'Loading insights…'}</p></section>;
  const { nova, youtube: yt, instagram: ig } = d;
  return (
    <>
      <section className="card" style={{ gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h2 style={{ fontSize: 18 }}>Nova Clipping</h2>
          <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <span className="hint">Updated {new Date(d.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span>
            <button type="button" className="btn btn-ghost" style={{ minHeight: 32 }} disabled={busy} onClick={() => load(true)}>{busy ? 'Refreshing…' : 'Refresh'}</button>
          </span>
        </div>
        <div className="ins-grid">
          <Stat label="Clips made" value={nova.clipsMade} note={`${nova.jobsDone} videos clipped${nova.jobsFailed ? ` · ${nova.jobsFailed} failed` : ''}`} />
          <Stat label="Posted" value={nova.postedYoutube + nova.postedInstagram} note={`YouTube ${nova.postedYoutube} · Instagram ${nova.postedInstagram} · ${nova.last7Posts} this week`} />
          <Stat label="Waiting for you" value={nova.waiting} note={`${nova.onHold} on hold`} />
          <Stat label="Avg viral score" value={nova.avgViral ?? '–'} note={nova.bestClip ? `Best: ${nova.bestClip.viral} · ${nova.bestClip.title}` : undefined} />
          <Stat label="Safety checks" value={nova.safetyChecked} note={`✓ ${nova.safetyPass} · ⚠ ${nova.safetyWarn} · ✕ ${nova.safetyFail}`} />
          <Stat label="Posting queue" value={nova.postsQueued} note={nova.postsFailed ? `${nova.postsFailed} failed` : nova.clippingNow ? `${nova.clippingNow} clipping now` : 'All clear'} />
          <Stat label="Storage" value={`${nova.storageGb} GB`} note={`of ${nova.storageLimitGb} GB · manage in Library`} href="/library" />
          <Stat label="Idea runs" value={nova.ideasRuns} />
        </div>
      </section>

      <div className="cols" style={{ gap: 24 }}>
        <section className="card col-1" style={{ gap: 12 }}>
          <h2 style={{ fontSize: 18 }}>YouTube{yt.channel ? ` · ${yt.channel}` : ''}</h2>
          {!yt.ok ? <p className="error">{yt.error}</p> : (
            <>
              <div className="ins-grid">
                <Stat label="Subscribers" value={n(yt.subscribers)} />
                <Stat label="Channel views" value={n(yt.views)} />
                <Stat label="Videos" value={n(yt.videos)} />
                <Stat label="Nova posts" value={n(yt.totals?.views)} note={`views · ${n(yt.totals?.likes)} likes · ${n(yt.totals?.comments)} comments`} />
              </div>
              <PostTable rows={yt.recent} />
            </>
          )}
        </section>
        <section className="card col-1" style={{ gap: 12 }}>
          <h2 style={{ fontSize: 18 }}>Instagram{ig.account ? ` · ${ig.account}` : ''}</h2>
          {!ig.ok ? <p className="error">{ig.error}</p> : (
            <>
              <div className="ins-grid">
                <Stat label="Followers" value={n(ig.followers)} />
                <Stat label="Posts" value={n(ig.posts)} />
                <Stat label="Nova Reels" value={n(ig.totals?.views)} note={`views · ${n(ig.totals?.likes)} likes · ${n(ig.totals?.comments)} comments`} />
              </div>
              <PostTable rows={ig.recent} ig />
            </>
          )}
        </section>
      </div>
    </>
  );
}
