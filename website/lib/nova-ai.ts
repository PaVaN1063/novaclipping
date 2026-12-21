// Nova AI: the agent that finds source videos to clip, and (if you turn
// Auto-pilot on) picks the best ones every day and starts clipping them.
// From there the usual Studio flow runs: watermark → safety check → your
// 85 / 70 / 50 posting rules. Clips only auto-post when the source allows it:
// your own recordings, campaigns you joined, approved creators, Creative Commons.
import { accessToken } from './youtube';
import { gameId, topVods, twitchConfigured, twitchSeconds, type TwitchVideo } from './twitch';
import { sendMail } from './mail';
import { newId, readDb, updateDb, type Candidate, type Db, type NovaAiLog, type Permit, type StudioJob } from './store';

type G = { __novaAiRunning?: boolean };
const g = globalThis as unknown as G;
const PER_RUN = 2; // keywords searched per run (each search costs 100 of 10,000 daily YouTube units)
const KEEP = 150; // candidates kept in the list

const istDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
const istTime = (d = new Date()) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function log(d: Db, kind: NovaAiLog['kind'], text: string) {
  d.novaAi.log = [{ at: new Date().toISOString(), kind, text }, ...d.novaAi.log].slice(0, 200);
}

async function yt(path: string, token: string) {
  const r = await fetch(`https://www.googleapis.com/youtube/v3/${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(j.error?.message || `YouTube said ${r.status}`);
  }
  return r.json();
}

type Item = {
  id: string;
  snippet?: { title?: string; channelTitle?: string; channelId?: string; publishedAt?: string; liveBroadcastContent?: string };
  statistics?: { viewCount?: string };
  contentDetails?: { duration?: string };
  status?: { license?: string };
};

const seconds = (iso?: string) => {
  const m = iso?.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return m ? Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0) : null;
};

/** 0–100: how good a clipping source it looks — growing fast, a good length, fresh. */
function score(views: number | null, publishedAt: string | null, secs: number | null): { score: number; why: string } {
  const hours = publishedAt ? Math.max(6, (Date.now() - Date.parse(publishedAt)) / 3_600_000) : 72;
  const perHour = (views || 0) / hours;
  const speed = Math.max(0, Math.min(1, (Math.log10(Math.max(1, perHour)) - 1) / 3)); // 10/h → 0, 10k/h → 1
  const min = (secs || 0) / 60;
  const length = min >= 15 && min <= 180 ? 1 : min >= 8 && min < 15 ? 0.6 : min > 180 ? 0.65 : 0.2;
  const fresh = Math.max(0, 1 - hours / (24 * 14));
  const s = Math.round(100 * (0.55 * speed + 0.3 * length + 0.15 * fresh));
  const why = `${Math.round(perHour).toLocaleString('en-IN')} views/hour · ${min ? `${Math.round(min)} min` : 'length ?'} · ${Math.round(hours / 24)} days old`;
  return { score: s, why };
}

function toCandidate(v: Item, kind: Candidate['kind'], keyword: string | null): Candidate {
  const views = v.statistics?.viewCount ? Number(v.statistics.viewCount) : null;
  const secs = seconds(v.contentDetails?.duration);
  const sc = score(views, v.snippet?.publishedAt || null, secs);
  return {
    id: v.id,
    url: `https://www.youtube.com/watch?v=${v.id}`,
    title: v.snippet?.title || 'Untitled',
    channel: v.snippet?.channelTitle || '',
    channelId: v.snippet?.channelId || '',
    views,
    publishedAt: v.snippet?.publishedAt || null,
    seconds: secs,
    kind: v.status?.license === 'creativeCommon' ? 'cc' : kind,
    keyword,
    score: sc.score,
    why: sc.why,
    status: 'new',
    jobId: null,
    foundAt: new Date().toISOString(),
  };
}

function twitchCandidate(v: TwitchVideo, keyword: string): Candidate {
  const secs = twitchSeconds(v.duration);
  const sc = score(v.view_count, v.created_at, secs);
  return {
    id: `tw-${v.id}`, url: v.url || `https://www.twitch.tv/videos/${v.id}`, title: v.title || 'Twitch stream', channel: v.user_name,
    channelId: `tw:${v.user_id}`, views: v.view_count, publishedAt: v.created_at, seconds: secs, kind: 'trending', keyword,
    score: sc.score, why: `Twitch · ${sc.why}`, status: 'new', jobId: null, foundAt: new Date().toISOString(),
    platform: 'twitch', thumb: v.thumbnail_url && !v.thumbnail_url.includes('_404') ? v.thumbnail_url.replace('%{width}', '320').replace('%{height}', '180') : null,
  };
}

const gameIds = new Map<string, { id: string; name: string } | null>();
/** The week's most-watched Twitch stream recordings for each of your game keywords. */
async function twitchFinds(names: string[]): Promise<{ found: Candidate[]; games: string[] }> {
  const found: Candidate[] = [];
  const games: string[] = [];
  for (const name of names.slice(0, 12)) {
    try {
      if (!gameIds.has(name)) gameIds.set(name, await gameId(name));
      const gm = gameIds.get(name);
      if (!gm) continue;
      games.push(gm.name);
      found.push(...(await topVods(gm.id, 10)).map((v) => twitchCandidate(v, name)));
    } catch {}
  }
  return { found, games };
}

const isTwitch = (c: Candidate) => c.platform === 'twitch' || c.id.startsWith('tw-');
/** Too small a creator: YouTube under your subscriber floor, Twitch under your views floor. */
function tooSmallFor(c: Candidate, minSubs: number, minTwitchViews: number, subs?: number | null) {
  if (c.kind !== 'trending') return false;
  if (isTwitch(c)) return minTwitchViews > 0 && (c.views ?? 0) < minTwitchViews;
  return minSubs > 0 && (c.subs ?? subs ?? 0) < minSubs;
}

const liveIds = new Set<string>(); // live streams seen in this process
async function details(ids: string[], token: string): Promise<Item[]> {
  const out: Item[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const j = (await yt(`videos?part=snippet,statistics,contentDetails,status&id=${ids.slice(i, i + 50).join(',')}`, token)) as { items?: Item[] };
    for (const v of j.items || []) { if (v.snippet?.liveBroadcastContent && v.snippet.liveBroadcastContent !== 'none') liveIds.add(v.id); else liveIds.delete(v.id); }
    out.push(...(j.items || []));
  }
  return out;
}

async function search(token: string, q: string, extra: string): Promise<string[]> {
  const after = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const j = (await yt(`search?part=id&type=video&order=viewCount&maxResults=12&publishedAfter=${after}&q=${encodeURIComponent(q)}${extra}`, token)) as { items?: { id?: { videoId?: string } }[] };
  return (j.items || []).map((i) => i.id?.videoId).filter(Boolean) as string[];
}

/**
 * Research: walkthroughs / full gameplay for 2 of your keywords (taking turns),
 * Creative Commons gameplay, and new uploads from creators you approved.
 * YouTube quota: ~300 units a run (of 10,000 a day; an upload costs ~1,600).
 */
export async function discover(): Promise<{ found: number }> {
  const db = await readDb();
  const hasTwitch = await twitchConfigured();
  const token = db.secrets.youtube.refreshToken ? await accessToken().catch((e) => { if (!hasTwitch) throw e; return null; }) : null;
  if (!token && !hasTwitch) throw new Error('Connect YouTube or Twitch (Settings) so Nova AI can research.');
  const active = db.keywords.filter((k) => k.active && k.category !== 'movies');
  const n = Math.min(PER_RUN, active.length);
  const start = active.length ? db.novaAi.kwCursor % active.length : 0;
  const pick = Array.from({ length: n }, (_, i) => active[(start + i) % active.length]);

  const found: Candidate[] = [];
  // Twitch first: stream recordings download without the YouTube "not a bot" block.
  const tw = hasTwitch ? await twitchFinds(active.filter((k) => k.category === 'games').map((k) => k.name)) : { found: [], games: [] };
  found.push(...tw.found);
  if (token) {
  for (const k of pick) {
    const ids = await search(token, `${k.name} ${k.story ? 'walkthrough full game' : 'full gameplay'}`, '&videoDuration=long').catch(() => [] as string[]);
    found.push(...(await details(ids, token)).map((v) => toCandidate(v, 'trending', k.name)));
  }
  // Every trending gaming video right now (India + US), whatever the game: 1 unit each.
  for (const region of ['IN', 'US']) {
    try {
      const j = (await yt(`videos?part=snippet,statistics,contentDetails,status&chart=mostPopular&videoCategoryId=20&regionCode=${region}&maxResults=25`, token)) as { items?: Item[] };
      for (const v of j.items || []) if (v.snippet?.liveBroadcastContent && v.snippet.liveBroadcastContent !== 'none') liveIds.add(v.id);
      found.push(...(j.items || []).map((v) => toCandidate(v, 'trending', `Trending ${region === 'IN' ? 'India' : 'US'}`)));
    } catch {}
  }
  if (pick.length) {
    const ids = await search(token, `${pick[0].name} gameplay`, '&videoLicense=creativeCommon').catch(() => [] as string[]);
    found.push(...(await details(ids, token)).map((v) => toCandidate(v, 'cc', pick[0].name)));
  }
  // Approved creators: their latest uploads (about 2 units each).
  for (const ch of db.novaAi.approved.slice(0, 15)) {
    try {
      const c = (await yt(`channels?part=contentDetails&id=${ch.channelId}`, token)) as { items?: { contentDetails?: { relatedPlaylists?: { uploads?: string } } }[] };
      const pl = c.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
      if (!pl) continue;
      const p = (await yt(`playlistItems?part=contentDetails&maxResults=5&playlistId=${pl}`, token)) as { items?: { contentDetails?: { videoId?: string } }[] };
      const ids = (p.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean) as string[];
      found.push(...(await details(ids, token)).map((v) => ({ ...toCandidate(v, 'approved', null), kind: 'approved' as const })));
    } catch {}
  }

  }

  // Channel sizes (1 unit per 50 channels): trending videos only from big channels.
  const subs = new Map<string, number | null>();
  const chIds = token ? Array.from(new Set(found.filter((c) => !isTwitch(c)).map((c) => c.channelId).filter(Boolean))) : [];
  for (let i = 0; i < chIds.length; i += 50) {
    try {
      const j = (await yt(`channels?part=statistics&id=${chIds.slice(i, i + 50).join(',')}`, token!)) as { items?: { id: string; statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean } }[] };
      for (const c of j.items || []) subs.set(c.id, c.statistics?.hiddenSubscriberCount ? null : Number(c.statistics?.subscriberCount || 0));
    } catch {}
  }
  for (const c of found) if (!isTwitch(c)) c.subs = subs.get(c.channelId) ?? null;
  const minSubs = db.novaAi.auto.minSubs || 0;
  const minTw = db.novaAi.auto.minTwitchViews ?? 20_000;
  const blocked = new Set(db.novaAi.blocked.map((b) => b.channelId));
  const tooSmall = (c: Candidate) => tooSmallFor(c, minSubs, minTw);
  const live = new Set(found.filter((c) => liveIds.has(c.id)).map((c) => c.id));
  let added = 0;
  await updateDb((d) => {
    d.novaAi.candidates = d.novaAi.candidates.filter((c) => c.status !== 'new' || (!live.has(c.id) && !blocked.has(c.channelId) && !tooSmallFor(c, minSubs, minTw, subs.get(c.channelId))));
    const byId = new Map(d.novaAi.candidates.map((c) => [c.id, c]));
    for (const c of found) {
      if ((c.seconds || 0) < 300) continue; // under 5 minutes: not worth clipping
      if (live.has(c.id)) continue; // still live / upcoming: wait for the recording
      if (blocked.has(c.channelId) || tooSmall(c)) continue;
      const old = byId.get(c.id);
      if (old) { old.views = c.views; old.score = c.score; old.why = c.why; old.subs = c.subs; if (c.thumb) old.thumb = c.thumb; if (c.kind !== 'trending') old.kind = c.kind; continue; }
      byId.set(c.id, c);
      added++;
    }
    d.novaAi.candidates = Array.from(byId.values())
      .sort((a, b) => (a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1) || b.foundAt.localeCompare(a.foundAt) || b.score - a.score)
      .slice(0, KEEP);
    d.novaAi.kwCursor = active.length ? (start + n) % active.length : 0;
    d.novaAi.lastRunAt = new Date().toISOString();
    d.novaAi.lastError = null;
    const where = [
      tw.games.length ? `Twitch (${tw.games.length} game${tw.games.length === 1 ? '' : 's'})` : '',
      token && pick.length ? `YouTube for ${pick.map((k) => k.name).join(', ')}` : '',
      token ? 'trending gaming (India, US)' : '',
      token && d.novaAi.approved.length ? `${d.novaAi.approved.length} approved creator${d.novaAi.approved.length === 1 ? '' : 's'}` : '',
    ].filter(Boolean).join(' + ');
    log(d, 'found', `Found ${added} new video${added === 1 ? '' : 's'}${where ? ` — ${where}` : ''}.`);
  });
  return { found: added };
}

function permitFor(db: Db, c: Candidate): Permit | null {
  if (c.kind === 'cc') return { kind: 'cc', label: c.channel || 'the creator' };
  if (c.kind === 'approved' || db.novaAi.approved.some((a) => a.channelId === c.channelId)) return { kind: 'approved', label: c.channel || 'approved creator' };
  return null;
}

async function novaProject(): Promise<string> {
  return updateDb((d) => {
    let p = d.projects.find((x) => x.name.toLowerCase() === 'nova ai');
    if (!p) { p = { id: newId(), name: 'Nova AI', createdAt: new Date().toISOString() }; d.projects.push(p); }
    return p.id;
  });
}

/** Start clipping a link, the way the Studio does. */
export async function startJob(url: string, opts: { permit: Permit | null; title?: string | null; seconds?: number | null; projectId?: string | null; auto?: boolean }): Promise<StudioJob> {
  const projectId = opts.projectId || (await novaProject());
  const job: StudioJob = {
    id: newId(), projectId, source: { kind: 'url', url }, studioJobId: null, status: 'waiting', progress: 0,
    stage: 'Waiting to start', error: null, clipCount: 0, createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
    targetClips: null, sourceSeconds: opts.seconds ?? null, sourceTitle: opts.title ?? null, permit: opts.permit, byNovaAi: !!opts.auto,
  };
  await updateDb((d) => { d.jobs.push(job); });
  return job;
}

export async function clipCandidate(id: string, auto = false): Promise<StudioJob> {
  const db = await readDb();
  const c = db.novaAi.candidates.find((x) => x.id === id);
  if (!c) throw new Error('That video is no longer in the list.');
  if (c.status === 'clipping' && c.jobId) throw new Error('Already sent for clipping.');
  const job = await startJob(c.url, { permit: permitFor(db, c), title: c.title, seconds: c.seconds, auto });
  await updateDb((d) => {
    const x = d.novaAi.candidates.find((y) => y.id === id);
    if (x) { x.status = 'clipping'; x.jobId = job.id; }
    log(d, 'picked', `${auto ? 'Auto-pilot picked' : 'You sent'} “${c.title}” (${c.channel}) for clipping${permitFor(db, c) ? '' : ' — not a permitted source, so its clips wait for your approval'}.`);
  });
  return job;
}

export async function clipCampaign(campaignId: string, link: string, auto = false): Promise<StudioJob> {
  const db = await readDb();
  const camp = db.novaAi.campaigns.find((x) => x.id === campaignId);
  if (!camp) throw new Error('Campaign not found.');
  const job = await startJob(link, { permit: { kind: 'campaign', label: camp.name, campaignId: camp.id }, title: `${camp.name} footage`, auto });
  await updateDb((d) => {
    const x = d.novaAi.campaigns.find((y) => y.id === campaignId);
    if (x && !x.clipped.includes(link)) x.clipped.push(link);
    log(d, 'picked', `${auto ? 'Auto-pilot started' : 'You started'} clipping footage from the campaign “${camp.name}”.`);
  });
  return job;
}

/** Auto-pilot: pick today's videos and start them. */
export async function autoPick(): Promise<string[]> {
  const db = await readDb();
  const a = db.novaAi.auto;
  const today = istDay();
  const startedToday = db.jobs.filter((j) => j.byNovaAi && istDay(new Date(j.createdAt)) === today).length;
  let budget = Math.max(0, a.perDay - startedToday);
  const waiting = db.jobs.filter((j) => j.status === 'waiting').length;
  if (db.studio.storageFull) { await updateDb((d) => log(d, 'info', 'Storage is full, so nothing was started today. Delete old clips in the Library.')); return []; }
  if (waiting >= 3) { await updateDb((d) => log(d, 'info', `${waiting} videos are already waiting to be clipped, so nothing new was started.`)); return []; }
  const picked: string[] = [];

  // 1) Campaign footage not clipped yet.
  if (false && a.allow.campaigns) { // campaigns were removed (Dec 2026)
    for (const camp of db.novaAi.campaigns.filter((x) => x.active)) {
      for (const link of camp.footage.filter((l) => !camp.clipped.includes(l))) {
        if (!budget) break;
        await clipCampaign(camp.id, link, true);
        picked.push(`Campaign “${camp.name}”: ${link}`);
        budget--;
      }
    }
  }
  // 2) The best allowed candidates.
  const allowed = (c: Candidate) =>
    c.status === 'new' && c.score >= a.minScore && !db.novaAi.blocked.some((b) => b.channelId === c.channelId) &&
    !tooSmallFor(c, a.minSubs, a.minTwitchViews ?? 20_000) &&
    ((c.kind === 'cc' && a.allow.cc) || (c.kind === 'approved' && a.allow.approved) || (c.kind === 'trending' && a.allow.trending));
  for (const c of [...db.novaAi.candidates].filter(allowed).sort((x, y) => y.score - x.score)) {
    if (!budget) break;
    await clipCandidate(c.id, true);
    picked.push(`“${c.title}” — ${c.channel} (score ${c.score}${c.kind === 'trending' ? ', needs your approval to post' : ''})`);
    budget--;
  }
  if (!picked.length) await updateDb((d) => log(d, 'info', 'Nothing matched your Auto-pilot rules today.'));
  return picked;
}

/** Once a day at your time: research, then (Auto-pilot on) pick and start. */
export async function runNovaAiIfDue() {
  if (g.__novaAiRunning) return;
  const db = await readDb();
  const today = istDay();
  if (db.novaAi.lastRunDay === today || istTime() < db.novaAi.auto.time) return;
  if (!db.secrets.youtube.refreshToken && !(await twitchConfigured())) return;
  g.__novaAiRunning = true;
  try {
    await updateDb((d) => { d.novaAi.lastRunDay = today; });
    const { found } = await discover();
    const picked = (await readDb()).novaAi.auto.enabled ? await autoPick() : [];
    if (picked.length || found) {
      const lines = picked.length ? picked : ['Auto-pilot is off — nothing was started. Open Nova AI to pick videos yourself.'];
      await sendMail({
        subject: `Nova AI: ${picked.length ? `started ${picked.length} video${picked.length === 1 ? '' : 's'}` : `${found} new videos to look at`}`,
        text: `${lines.map((l) => `• ${l}`).join('\n')}\n\nNew finds: ${found}. Open Nova AI on your Nova Clipping site to see them.`,
        html: `<p>${lines.map((l) => `• ${esc(l)}`).join('<br>')}</p><p>New finds today: <b>${found}</b>. Open <b>Nova AI</b> on your Nova Clipping site to see them.</p>`,
      }).catch(() => {});
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await updateDb((d) => { d.novaAi.lastError = msg; d.novaAi.lastRunDay = null; log(d, 'error', `Research failed: ${msg}`); });
  } finally {
    g.__novaAiRunning = false;
  }
}

export function startManualDiscover(): boolean {
  if (g.__novaAiRunning) return false;
  g.__novaAiRunning = true;
  void discover()
    .catch((e) => updateDb((d) => { d.novaAi.lastError = e instanceof Error ? e.message : String(e); log(d, 'error', `Research failed: ${d.novaAi.lastError}`); }))
    .finally(() => { g.__novaAiRunning = false; });
  return true;
}
export const novaAiBusy = () => !!g.__novaAiRunning;

/**
 * Campaign clips just went live: campaigns want the post link within ~30
 * minutes, so email the links straight away.
 */
export async function campaignAlerts() {
  const db = await readDb();
  const fresh = db.posts.filter((p) => {
    if (p.status !== 'done' || db.novaAi.alerted.includes(p.id)) return false;
    const clip = db.clips.find((c) => c.id === p.clipId);
    const lib = clip?.libraryId ? db.library.find((l) => l.id === clip.libraryId) : null;
    return !!lib?.campaignId;
  });
  if (!fresh.length) return;
  const rows = fresh.map((p) => {
    const clip = db.clips.find((c) => c.id === p.clipId)!;
    const lib = db.library.find((l) => l.id === clip.libraryId)!;
    const camp = db.novaAi.campaigns.find((c) => c.id === lib.campaignId);
    const link = p.platform === 'youtube' && p.externalId ? `https://youtube.com/shorts/${p.externalId}` : p.externalUrl || p.externalId || '';
    return { title: lib.title, platform: p.platform === 'youtube' ? 'YouTube' : 'Instagram', link, camp: camp?.name || 'campaign', campUrl: camp?.url || '' };
  });
  const ok = await sendMail({
    subject: `Nova AI: submit ${rows.length} campaign post${rows.length === 1 ? '' : 's'} now (30-minute window)`,
    text: `These campaign clips just went live. Submit each link on the campaign page now:\n\n${rows.map((r) => `• [${r.camp}] ${r.platform}: ${r.link}\n  ${r.title}\n  Submit at: ${r.campUrl}`).join('\n')}`,
    html: `<p>These campaign clips just went live. <b>Submit each link on the campaign page now</b> (most campaigns want it within 30 minutes):</p><ul>${rows.map((r) => `<li><b>${esc(r.camp)}</b> · ${r.platform}: <a href="${esc(r.link)}">${esc(r.link)}</a><br>${esc(r.title)}${r.campUrl ? `<br><a href="${esc(r.campUrl)}">Open the campaign</a>` : ''}</li>`).join('')}</ul>`,
  }).catch(() => false);
  await updateDb((d) => {
    d.novaAi.alerted = [...fresh.map((p) => p.id), ...d.novaAi.alerted].slice(0, 500);
    for (const r of rows) log(d, 'posted', `Campaign clip live on ${r.platform}: ${r.link}${ok ? ' — emailed you to submit it' : ' — submit it on the campaign page'}`);
  });
}
