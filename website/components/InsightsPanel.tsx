'use client';

import Link from 'next/link';
import { Fold } from './Accordion';
import { useCallback, useEffect, useState } from 'react';

type PostStat = { title: string; url: string | null; at: string | null; views: number | null; likes: number | null; comments: number | null; shares?: number | null; saves?: number | null };
type Data = {
  ok: boolean; at: string;
  kinds?: { kind: string; posts: number; youtube: { posts: number; avg: number } | null; instagram: { posts: number; avg: number } | null; best: { title: string; url: string | null; views: number } | null }[];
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

  const refresh = (
    <div className="row wrap" style={{ justifyContent: 'space-between' }}>
      <span className="hint">{d ? `Updated ${new Date(d.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : ''}</span>
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => load(true)}>{busy ? 'Refreshing…' : 'Refresh'}</button>
    </div>
  );
  const { nova, youtube: yt, instagram: ig } = d || {};
  const views = [yt?.ok && yt.totals ? `YouTube ${n(yt.totals.views)}` : '', ig?.ok && ig.totals ? `Instagram ${n(ig.totals.views)}` : ''].filter(Boolean).join(', ');
  const kinds = d?.kinds || [];
  return (
    <>
      <Fold id="home-kinds" title="What works best" meta={!d ? err || 'Loading…' : kinds.length ? `${kinds[0].kind} get the most views` : 'Shows after your first posts'}>
        {kinds.length ? (
          <>
            <div className="ins-table kinds" role="table" aria-label="Average views for each type of video">
              <div className="ins-row ins-head" role="row"><span>Type</span><span>YouTube</span><span>Instagram</span></div>
              {kinds.map((k) => (
                <div key={k.kind} className="ins-row" role="row">
                  <span className="ins-title">{k.kind}{k.best ? <span className="hint" style={{ display: 'block' }}>Best: {k.best.url ? <a href={k.best.url} target="_blank" rel="noreferrer">{k.best.title}</a> : k.best.title}, {n(k.best.views)} views</span> : null}</span>
                  <span>{k.youtube ? <>{n(k.youtube.avg)}<span className="hint">{k.youtube.posts} {k.youtube.posts === 1 ? 'post' : 'posts'}</span></> : '–'}</span>
                  <span>{k.instagram ? <>{n(k.instagram.avg)}<span className="hint">{k.instagram.posts} {k.instagram.posts === 1 ? 'post' : 'posts'}</span></> : '–'}</span>
                </div>
              ))}
            </div>
            <p className="hint">Average views per post, from the latest 50 YouTube and 36 Instagram posts.</p>
          </>
        ) : <p className="muted">{err || (d ? 'Once videos are posted, this compares stories, montages, songs and clips.' : 'Loading the numbers…')}</p>}
      </Fold>
      <Fold id="home-channels" title="How your channels are doing" meta={!d ? err || 'Loading…' : views ? `Views on Nova posts: ${views}` : 'No numbers yet'}>
        {!yt || !ig ? <p className="muted">{err || 'Loading the numbers…'}</p> : (
          <div className="chan">
            <div className="col">
              <h3 style={{ fontSize: 17 }}>YouTube{yt.channel ? `, ${yt.channel}` : ''}</h3>
              {!yt.ok ? <p className="error">{yt.error}</p> : (
                <>
                  <div className="ins-grid">
                    <Stat label="Subscribers" value={n(yt.subscribers)} />
                    <Stat label="Channel views" value={n(yt.views)} />
                    <Stat label="Videos" value={n(yt.videos)} />
                    <Stat label="Views on Nova posts" value={n(yt.totals?.views)} note={`${n(yt.totals?.likes)} likes, ${n(yt.totals?.comments)} comments`} />
                  </div>
                  <PostTable rows={yt.recent} />
                </>
              )}
            </div>
            <div className="col">
              <h3 style={{ fontSize: 17 }}>Instagram{ig.account ? `, ${ig.account}` : ''}</h3>
              {!ig.ok ? <p className="error">{ig.error}</p> : (
                <>
                  <div className="ins-grid">
                    <Stat label="Followers" value={n(ig.followers)} />
                    <Stat label="Posts" value={n(ig.posts)} />
                    <Stat label="Views on Nova Reels" value={n(ig.totals?.views)} note={`${n(ig.totals?.likes)} likes, ${n(ig.totals?.comments)} comments`} />
                  </div>
                  <PostTable rows={ig.recent} ig />
                </>
              )}
            </div>
          </div>
        )}
        {refresh}
      </Fold>
      <Fold id="home-made" title="What Nova has made" meta={!nova ? 'Loading…' : `${nova.clipsMade} clips made, ${nova.postedYoutube + nova.postedInstagram} posts, ${nova.storageGb} of ${nova.storageLimitGb} GB used`}>
        {nova ? (
          <div className="ins-grid">
            <Stat label="Clips made" value={nova.clipsMade} note={`${nova.jobsDone} videos clipped${nova.jobsFailed ? `, ${nova.jobsFailed} failed` : ''}`} />
            <Stat label="Posted" value={nova.postedYoutube + nova.postedInstagram} note={`YouTube ${nova.postedYoutube}, Instagram ${nova.postedInstagram}, ${nova.last7Posts} this week`} />
            <Stat label="Waiting for you" value={nova.waiting} note={`${nova.onHold} on hold`} />
            <Stat label="Average viral score" value={nova.avgViral ?? '–'} note={nova.bestClip ? `Best: ${nova.bestClip.viral}, ${nova.bestClip.title}` : undefined} />
            <Stat label="Safety checks" value={nova.safetyChecked} note={`${nova.safetyPass} safe, ${nova.safetyWarn} warnings, ${nova.safetyFail} not safe`} />
            <Stat label="Posting queue" value={nova.postsQueued} note={nova.postsFailed ? `${nova.postsFailed} failed` : nova.clippingNow ? `${nova.clippingNow} clipping now` : 'All clear'} />
            <Stat label="Storage" value={`${nova.storageGb} GB`} note={`of ${nova.storageLimitGb} GB`} href="/library" />
          </div>
        ) : <p className="muted">Loading…</p>}
      </Fold>
    </>
  );
}
