// Ideas agent: looks at what's trending / going viral on YouTube right now,
// then the AI suggests clip ideas for your channel, each with real reference
// videos (only links that came back from YouTube, never made-up ones).
// Runs at the times you pick (India time), researches 2 of your keywords each run (taking turns)
// from the Ideas page. Suggestions only — nothing is posted.
import { askJson } from './llm';
import { accessToken } from './youtube';
import { sendMail } from './mail';
import { APP_URL } from './role';
import { newId, readDb, updateDb, type Idea, type IdeaRef, type IdeaRun, type Keyword } from './store';

const YT = 'https://www.googleapis.com/youtube/v3';
type G = { __novaIdeasBusy?: boolean; __novaIdeasTriedAt?: number; __novaIdeasError?: string | null };
const g = globalThis as unknown as G;
const PER_RUN = 2; // keywords researched per run

type Vid = IdeaRef & { id: string; duration: number | null; likes: number | null };

function secs(iso?: string): number | null {
  const m = iso?.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

async function ytGet(path: string, token: string) {
  const r = await fetch(`${YT}/${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`YouTube ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return r.json();
}

type VideoItem = {
  id: string;
  snippet?: { title?: string; channelTitle?: string; publishedAt?: string };
  statistics?: { viewCount?: string; likeCount?: string };
  contentDetails?: { duration?: string };
};

function toVid(v: VideoItem): Vid {
  return {
    id: v.id,
    title: v.snippet?.title || '',
    url: `https://www.youtube.com/watch?v=${v.id}`,
    channel: v.snippet?.channelTitle || '',
    views: v.statistics?.viewCount ? Number(v.statistics.viewCount) : null,
    likes: v.statistics?.likeCount ? Number(v.statistics.likeCount) : null,
    publishedAt: v.snippet?.publishedAt || null,
    duration: secs(v.contentDetails?.duration),
  };
}

type Found = Vid & { kw: string | null };

/** Which keywords this run researches: 2 active ones, taking turns each run. */
function pickKeywords(kws: Keyword[], cursor: number): { pick: Keyword[]; next: number } {
  const active = kws.filter((k) => k.active);
  if (!active.length) return { pick: [], next: 0 };
  const n = Math.min(PER_RUN, active.length);
  const start = cursor % active.length;
  const pick = Array.from({ length: n }, (_, i) => active[(start + i) % active.length]);
  return { pick, next: (start + n) % active.length };
}

async function searchShorts(token: string, region: string, q: string, days: number): Promise<VideoItem[]> {
  const after = new Date(Date.now() - days * 86_400_000).toISOString();
  const search = (await ytGet(`search?part=id&type=video&videoDuration=short&order=viewCount&maxResults=15&publishedAfter=${after}&regionCode=${region}&q=${encodeURIComponent(q)}`, token)) as { items?: { id?: { videoId?: string } }[] };
  const ids = (search.items || []).map((i) => i.id?.videoId).filter(Boolean) as string[];
  if (!ids.length) return [];
  const vids = (await ytGet(`videos?part=snippet,statistics,contentDetails&id=${ids.join(',')}`, token)) as { items?: VideoItem[] };
  return vids.items || [];
}

/**
 * Trending gaming videos + the most-viewed recent Shorts for this run's keywords.
 * YouTube quota: 1 unit for trending + ~101 per keyword searched (2 per run),
 * so a run costs ~200 of the 10,000 daily units and leaves room for uploads.
 */
async function research(region: string, niche: string, kws: Keyword[]): Promise<Found[]> {
  const token = await accessToken();
  const out: Found[] = [];
  const pop = (await ytGet(`videos?part=snippet,statistics,contentDetails&chart=mostPopular&regionCode=${region}&videoCategoryId=20&maxResults=20`, token)) as { items?: VideoItem[] };
  out.push(...(pop.items || []).map((v) => ({ ...toVid(v), kw: null })));
  if (kws.length) {
    for (const k of kws) {
      const q = `${k.name} ${k.story ? 'story ' : ''}shorts`;
      // Movies / slower topics: look back a bit further.
      const items = await searchShorts(token, region, q, k.category === 'games' ? 5 : 10).catch(() => []);
      out.push(...items.map((v) => ({ ...toVid(v), kw: k.name })));
    }
  } else {
    const q = `${niche.split(/[:(,]/)[0].replace(/shorts?/i, '').trim() || 'gaming'} shorts`;
    out.push(...(await searchShorts(token, region, q, 4)).map((v) => ({ ...toVid(v), kw: null })));
  }
  const seen = new Set<string>();
  return out.filter((v) => (seen.has(v.id) ? false : (seen.add(v.id), true))).slice(0, 50);
}

const schema = {
  type: 'OBJECT',
  properties: {
    ideas: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          hook: { type: 'STRING' },
          why: { type: 'STRING' },
          format: { type: 'STRING' },
          findFootage: { type: 'STRING' },
          score: { type: 'INTEGER' },
          refs: { type: 'ARRAY', items: { type: 'INTEGER' } },
          keyword: { type: 'STRING' },
        },
        required: ['title', 'hook', 'why', 'format', 'findFootage', 'score', 'refs', 'keyword'],
      },
    },
  },
  required: ['ideas'],
};

function views(n: number | null) {
  if (n === null) return '?';
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);
}

/** Research + AI ideas. Saves the run and returns it. */
export async function makeIdeas(slot: IdeaRun['slot'], at: string | null = null): Promise<IdeaRun> {
  const db = await readDb();
  const { pick, next } = pickKeywords(db.keywords, db.agent.kwCursor || 0);
  const trending = await research(db.agent.region || 'IN', db.agent.niche, pick);
  await updateDb((d) => { d.agent.kwCursor = next; });
  const mine = db.library.slice(-15).map((c) => `- ${c.title} (viral ${c.viralScore})`).join('\n');
  const list = trending.map((v, i) => `[${i + 1}] ${v.kw ? `(${v.kw}) ` : ''}"${v.title}" — ${v.channel} · ${views(v.views)} views · ${v.duration ? `${v.duration}s` : '?'} · ${v.publishedAt?.slice(0, 10) || ''}`).join('\n');
  const label = (k: Keyword) => `${k.name}${k.terms ? ` (focus: ${k.terms})` : ''}${k.story ? ' [story mode]' : ''}`;
  const focus = pick.length ? pick : db.keywords.filter((k) => k.active).slice(0, 4);
  const others = db.keywords.filter((k) => k.active && !focus.includes(k));
  const prompt = `You are the content strategist for a YouTube Shorts / Instagram Reels channel.
Channel niche: ${db.agent.niche}
${focus.length ? `Focus this time on: ${focus.map(label).join('; ')}
Other topics the channel covers: ${others.map((k) => k.name).join(', ') || '(none)'}
For [story mode] topics, include story ideas: best cutscenes, endings, emotional or shocking moments, lore / "what you missed" recaps — told without spoiling the hook.
Movies: only ideas the channel can make legally (reactions, breakdowns, theories, trailers with commentary) — never re-uploading film scenes.` : ''}
Recent clips the channel made:
${mine || '(none yet)'}

What is trending or going viral on YouTube right now (numbered):
${list}

Suggest 6 specific, original clip ideas the channel can make in the next days to get views — based on what is working above, but NOT copying anyone's video.${focus.length ? ' Spread them over the focus topics.' : ''}
For each idea:
- title: a scroll-stopping Short title (under 60 characters)
- hook: what happens in the first 2 seconds
- why: one sentence on why it should get views now (point at the trend)
- format: length and structure (e.g. "30–40 s, start on the fail, freeze-frame + text")
- findFootage: what to record or clip yourself to make it (game, mission/moment, settings) — own gameplay only, no reuploads
- score: honest 1–100 chance it does well
- refs: the numbers [n] of 1–3 videos above that show the trend (only numbers from the list)
- keyword: the topic name it is for (exactly as written above), or "" if general
Mix safe bets and 1–2 bold/unique ideas.`;
  const { data, by } = await askJson<{ ideas: (Omit<Idea, 'refs'> & { refs: number[] })[] }>(db, prompt, schema);
  const ideas: Idea[] = (data.ideas || []).slice(0, 8).map((x) => ({
    title: String(x.title || '').slice(0, 120),
    hook: String(x.hook || '').slice(0, 300),
    why: String(x.why || '').slice(0, 300),
    format: String(x.format || '').slice(0, 200),
    findFootage: String(x.findFootage || '').slice(0, 300),
    score: Math.max(1, Math.min(100, Math.round(Number(x.score) || 50))),
    refs: (x.refs || []).map((n) => trending[Number(n) - 1]).filter(Boolean).slice(0, 3).map(({ title, url, channel, views: v, publishedAt }) => ({ title, url, channel, views: v, publishedAt })),
    keyword: db.keywords.find((k) => k.name.toLowerCase() === String((x as { keyword?: string }).keyword || '').toLowerCase())?.name || null,
  })).sort((a, b) => b.score - a.score);
  const run: IdeaRun = {
    id: newId(),
    createdAt: new Date().toISOString(),
    slot,
    at,
    ideas,
    trending: trending.slice(0, 15).map(({ title, url, channel, views: v, publishedAt }) => ({ title, url, channel, views: v, publishedAt })),
    by,
    mailed: false,
  };
  await updateDb((d) => { d.ideas = [run, ...d.ideas].slice(0, 40); });
  return run;
}

const esc = (t: string) => t.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] as string);

export async function mailIdeas(run: IdeaRun) {
  const label = { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', night: 'Night', manual: 'Fresh' }[run.slot] || 'Fresh';
  const link = `${APP_URL || ''}/ideas`;
  const text = [
    `${label} content ideas from Nova Clipping`,
    '',
    ...run.ideas.map((x, i) => [
      `${i + 1}. ${x.keyword ? `[${x.keyword}] ` : ''}${x.title}  (chance ${x.score}%)`,
      `   Hook: ${x.hook}`,
      `   Why now: ${x.why}`,
      `   Format: ${x.format}`,
      `   Make it: ${x.findFootage}`,
      ...x.refs.map((r) => `   Ref: ${r.title} — ${r.channel} (${views(r.views)} views) ${r.url}`),
    ].join('\n')),
    '',
    `All ideas and references: ${link}`,
  ].join('\n');
  const cards = run.ideas.map((x, i) => `<div style="border:1px solid #eee;border-radius:10px;padding:12px 14px;margin:0 0 10px">
<div style="display:flex;justify-content:space-between;gap:8px"><b>${i + 1}. ${x.keyword ? `<span style="color:#5b45e8">[${esc(x.keyword)}]</span> ` : ''}${esc(x.title)}</b><span style="color:${x.score >= 80 ? '#1a9e5c' : x.score >= 60 ? '#5b45e8' : '#b7791f'};font-weight:bold;white-space:nowrap">${x.score}%</span></div>
<div style="font-size:13px;color:#333;margin-top:6px"><b>Hook:</b> ${esc(x.hook)}<br><b>Why now:</b> ${esc(x.why)}<br><b>Format:</b> ${esc(x.format)}<br><b>Make it:</b> ${esc(x.findFootage)}</div>
${x.refs.length ? `<div style="font-size:12px;margin-top:6px">${x.refs.map((r) => `▶ <a href="${esc(r.url)}">${esc(r.title)}</a> <span style="color:#888">· ${esc(r.channel)} · ${views(r.views)} views</span>`).join('<br>')}</div>` : ''}
</div>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;max-width:680px;color:#111">
<h2 style="margin:0 0 4px">💡 ${label} content ideas</h2>
<p style="margin:0 0 12px;color:#666;font-size:13px">From what's trending on YouTube right now${run.by ? ` · by ${esc(run.by)}` : ''}. Suggestions only — nothing is posted.</p>
${cards}
<p><a href="${link}" style="background:#5b45e8;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Open Ideas</a></p></div>`;
  await sendMail({ subject: `💡 ${label} content ideas · ${run.ideas[0]?.title || ''}`.slice(0, 140), text, html });
  await updateDb((d) => { const r = d.ideas.find((x) => x.id === run.id); if (r) r.mailed = true; });
}

export function slotFor(time: string): IdeaRun['slot'] {
  const h = Number(time.slice(0, 2));
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : h < 21 ? 'evening' : 'night';
}

/** At the times you picked (India time), once each a day. */
export async function runIdeasIfDue() {
  if (g.__novaIdeasBusy) return;
  const db = await readDb();
  if (!db.connections.youtube.connected) return;
  const ist = new Date(Date.now() + 5.5 * 3600_000);
  const today = ist.toISOString().slice(0, 10);
  const nowHm = ist.toISOString().slice(11, 16);
  const istDay = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3600_000).toISOString().slice(0, 10);
  const times = (db.agent.times || []).filter((t) => /^\d\d:\d\d$/.test(t)).sort();
  // The latest time that has passed today and hasn't run yet (no catching up on older ones).
  const due = times.filter((t) => t <= nowHm).pop();
  if (!due || db.ideas.some((r) => (r.at === due || (!r.at && r.slot === slotFor(due))) && istDay(r.createdAt) === today)) return;
  // If it fails (AI or YouTube busy), try again 30 minutes later.
  if (g.__novaIdeasTriedAt && Date.now() - g.__novaIdeasTriedAt < 30 * 60_000) return;
  g.__novaIdeasTriedAt = Date.now();
  g.__novaIdeasBusy = true;
  try {
    const run = await makeIdeas(slotFor(due), due);
    await mailIdeas(run).catch((e) => console.error('[nova-ideas] mail', e));
  } finally {
    g.__novaIdeasBusy = false;
  }
}

/** "Get ideas now" from the Ideas page: runs in the background, the page polls. */
export function startManualRun(): boolean {
  if (g.__novaIdeasBusy) return false;
  g.__novaIdeasBusy = true;
  void makeIdeas('manual')
    .then(async (run) => { if (process.env.NOVA_IDEAS_MAIL_MANUAL === '1') await mailIdeas(run); })
    .catch((e) => { g.__novaIdeasError = e instanceof Error ? e.message : String(e); })
    .finally(() => { g.__novaIdeasBusy = false; });
  g.__novaIdeasError = null;
  return true;
}

export function ideasStatus() {
  return { running: !!g.__novaIdeasBusy, error: g.__novaIdeasError || null };
}
