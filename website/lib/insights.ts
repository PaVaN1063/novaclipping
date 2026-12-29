// Dashboard insights: what Nova Clipping made and posted, and what YouTube and
// Instagram say about it (followers, views, likes, comments per post).
// Measured at most every 10 minutes; each platform can fail on its own.
import { accessToken } from './youtube';
import { freshToken, hostOf, IG_V } from './instagram';
import { storage } from './studio-engine';
import { readDb, type Db } from './store';

type PostStat = { title: string; url: string | null; at: string | null; views: number | null; likes: number | null; comments: number | null; shares?: number | null; saves?: number | null; kind?: string };
export type KindStat = { kind: string; posts: number; youtube: { posts: number; avg: number } | null; instagram: { posts: number; avg: number } | null; best: { title: string; url: string | null; views: number } | null };
export type Insights = {
  at: string;
  kinds: KindStat[]; // views of each type of video, best first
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

type G = { __novaInsights?: Insights };
const g = globalThis as unknown as G;
const num = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));

const SHOWN = 12; // posts in the tables; the views per type use more
const kindOf = (db: Db, libraryId?: string | null) => {
  const c = libraryId ? db.library.find((x) => x.id === libraryId) : null;
  return !c ? 'Other' : c.story ? 'Stories' : c.montage ? 'Montages' : c.song ? 'Songs' : 'Single clips';
};
function byKind(yt: PostStat[], ig: PostStat[]): KindStat[] {
  const avg = (l: PostStat[]) => (l.length ? { posts: l.length, avg: Math.round(l.reduce((n, x) => n + (x.views || 0), 0) / l.length) } : null);
  const seen = (l: PostStat[], k: string) => l.filter((x) => x.kind === k && x.views !== null);
  return Array.from(new Set([...yt, ...ig].map((x) => x.kind || 'Other'))).map((kind) => {
    const y = seen(yt, kind), i = seen(ig, kind);
    const top = [...y, ...i].sort((a, b) => (b.views || 0) - (a.views || 0))[0];
    return { kind, posts: y.length + i.length, youtube: avg(y), instagram: avg(i), best: top ? { title: top.title, url: top.url, views: top.views || 0 } : null };
  }).filter((k) => k.posts).sort((a, b) => Math.max(b.youtube?.avg || 0, b.instagram?.avg || 0) - Math.max(a.youtube?.avg || 0, a.instagram?.avg || 0));
}

function postsFor(db: Db, platform: 'youtube' | 'instagram') {
  return db.posts
    .filter((p) => p.platform === platform && p.status === 'done' && p.externalId)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    .slice(0, platform === 'youtube' ? 50 : 36)
    .map((p) => ({ p, clip: db.clips.find((c) => c.id === p.clipId) }));
}

async function youtube(db: Db): Promise<Insights['youtube']> {
  if (!db.connections.youtube.connected) return { ok: false, error: 'YouTube is not connected.', recent: [] };
  try {
    const token = await accessToken();
    const h = { Authorization: `Bearer ${token}` };
    const ch = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true', { headers: h, signal: AbortSignal.timeout(15000) });
    if (!ch.ok) throw new Error(`YouTube ${ch.status}`);
    const c = ((await ch.json()) as { items?: { snippet?: { title?: string }; statistics?: { subscriberCount?: string; viewCount?: string; videoCount?: string } }[] }).items?.[0];
    const mine = postsFor(db, 'youtube');
    let recent: PostStat[] = [];
    if (mine.length) {
      const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${mine.map((m) => m.p.externalId).join(',')}`, { headers: h, signal: AbortSignal.timeout(15000) });
      const items = r.ok ? (((await r.json()) as { items?: { id: string; snippet?: { title?: string; publishedAt?: string }; statistics?: { viewCount?: string; likeCount?: string; commentCount?: string } }[] }).items || []) : [];
      recent = mine.map(({ p, clip }) => {
        const v = items.find((i) => i.id === p.externalId);
        return {
          title: v?.snippet?.title || clip?.title || 'Video',
          kind: kindOf(db, clip?.libraryId),
          url: p.externalUrl || `https://youtube.com/shorts/${p.externalId}`,
          at: v?.snippet?.publishedAt || p.publishAt,
          views: num(v?.statistics?.viewCount), likes: num(v?.statistics?.likeCount), comments: num(v?.statistics?.commentCount),
        };
      });
    }
    const sum = (k: 'views' | 'likes' | 'comments') => recent.reduce((n, x) => n + (x[k] || 0), 0);
    return {
      ok: true,
      channel: c?.snippet?.title,
      subscribers: num(c?.statistics?.subscriberCount),
      views: num(c?.statistics?.viewCount),
      videos: num(c?.statistics?.videoCount),
      recent,
      totals: { views: sum('views'), likes: sum('likes'), comments: sum('comments') },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), recent: [] };
  }
}

async function instagram(db: Db): Promise<Insights['instagram']> {
  if (!db.connections.instagram.connected || !db.secrets.instagram.userId) return { ok: false, error: 'Instagram is not connected.', recent: [] };
  try {
    const token = await freshToken(db);
    const base = `${hostOf(db)}/${IG_V}`;
    const q = (path: string) => fetch(`${base}/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(15000) });
    const me = await q(`${db.secrets.instagram.userId}?fields=username,followers_count,media_count`);
    if (!me.ok) throw new Error(`Instagram ${me.status}`);
    const a = (await me.json()) as { username?: string; followers_count?: number; media_count?: number };
    const recent: PostStat[] = [];
    const one = async ({ p, clip }: ReturnType<typeof postsFor>[number]): Promise<PostStat> => {
      let likes: number | null = null, comments: number | null = null, views: number | null = null, shares: number | null = null, saves: number | null = null;
      let url: string | null = p.externalUrl || null;
      let at: string | null = p.publishAt;
      try {
        const m = await q(`${p.externalId}?fields=like_count,comments_count,permalink,timestamp`);
        if (m.ok) {
          const j = (await m.json()) as { like_count?: number; comments_count?: number; permalink?: string; timestamp?: string };
          likes = num(j.like_count); comments = num(j.comments_count); url = j.permalink || url; at = j.timestamp || at;
        }
        const ins = await q(`${p.externalId}/insights?metric=views,shares,saved`);
        if (ins.ok) {
          const d = ((await ins.json()) as { data?: { name: string; values?: { value: number }[]; total_value?: { value: number } }[] }).data || [];
          const val = (n: string) => { const x = d.find((y) => y.name === n); return num(x?.total_value?.value ?? x?.values?.[0]?.value); };
          views = val('views'); shares = val('shares'); saves = val('saved');
        }
      } catch {}
      return { title: clip?.title || 'Reel', kind: kindOf(db, clip?.libraryId), url, at, views, likes, comments, shares, saves };
    };
    const mine = postsFor(db, 'instagram');
    for (let i = 0; i < mine.length; i += 6) recent.push(...(await Promise.all(mine.slice(i, i + 6).map(one))));
    const sum = (k: 'views' | 'likes' | 'comments') => recent.reduce((n, x) => n + (x[k] || 0), 0);
    return { ok: true, account: a.username ? `@${a.username}` : undefined, followers: num(a.followers_count), posts: num(a.media_count), recent, totals: { views: sum('views'), likes: sum('likes'), comments: sum('comments') } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), recent: [] };
  }
}

export async function getInsights(force = false): Promise<Insights> {
  if (!force && g.__novaInsights && Date.now() - Date.parse(g.__novaInsights.at) < 10 * 60_000) return g.__novaInsights;
  const db = await readDb();
  const lib = db.library;
  const checked = lib.filter((c) => c.safety?.status === 'done');
  const best = [...lib].sort((a, b) => b.viralScore - a.viralScore)[0];
  const st = await storage().catch(() => null);
  const weekAgo = Date.now() - 7 * 86_400_000;
  const [yt, ig] = await Promise.all([youtube(db), instagram(db)]);
  const kinds = byKind(yt.recent, ig.recent);
  yt.recent = yt.recent.slice(0, SHOWN);
  ig.recent = ig.recent.slice(0, SHOWN);
  const out: Insights = {
    at: new Date().toISOString(),
    kinds,
    nova: {
      clipsMade: lib.length,
      postedYoutube: lib.filter((c) => c.postedTo.includes('youtube')).length,
      postedInstagram: lib.filter((c) => c.postedTo.includes('instagram')).length,
      waiting: lib.filter((c) => ['confirm', 'approval', 'ready'].includes(c.status)).length,
      onHold: lib.filter((c) => c.status === 'on_hold').length,
      avgViral: lib.length ? Math.round(lib.reduce((n, c) => n + c.viralScore, 0) / lib.length) : null,
      bestClip: best ? { title: best.title, viral: best.viralScore } : null,
      safetyChecked: checked.length,
      safetyPass: checked.filter((c) => c.safety?.verdict === 'pass').length,
      safetyWarn: checked.filter((c) => c.safety?.verdict === 'warn').length,
      safetyFail: checked.filter((c) => c.safety?.verdict === 'fail').length,
      jobsDone: db.jobs.filter((j) => j.status === 'done').length,
      jobsFailed: db.jobs.filter((j) => j.status === 'failed').length,
      clippingNow: db.jobs.filter((j) => j.status === 'clipping' || j.status === 'sending').length,
      postsQueued: db.posts.filter((p) => ['queued', 'needs_connection', 'working'].includes(p.status)).length,
      postsFailed: db.posts.filter((p) => p.status === 'failed').length,
      storageGb: st ? +(st.usedBytes / 1024 ** 3).toFixed(1) : 0,
      storageLimitGb: db.studio.storageLimitGb,
      ideasRuns: db.ideas.length,
      last7Posts: db.posts.filter((p) => p.status === 'done' && Date.parse(p.updatedAt) > weekAgo).length,
    },
    youtube: yt,
    instagram: ig,
  };
  g.__novaInsights = out;
  return out;
}
