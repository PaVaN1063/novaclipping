import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { checkCampaignsIfDue, importCr } from '@/lib/contentrewards';
import { autoPick, clipCampaign, clipCandidate, novaAiBusy, startManualDiscover } from '@/lib/nova-ai';
import { newId, readDb, updateDb, type Campaign } from '@/lib/store';
import { accessToken } from '@/lib/youtube';

export const dynamic = 'force-dynamic';

const clean = (t: unknown, max: number) => (typeof t === 'string' ? t.trim().slice(0, max) : '');
const links = (t: unknown) =>
  (typeof t === 'string' ? t : Array.isArray(t) ? t.join('\n') : '')
    .split(/[\s,]+/).map((x) => x.trim()).filter((x) => /^https?:\/\/\S+$/.test(x) && x.length <= 500).slice(0, 50);

export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const db = await readDb();
  const jobs = new Map(db.jobs.map((j) => [j.id, j]));
  // The clipping queue: running first, then waiting in the order they'll start.
  const running = db.jobs.filter((j) => j.status === 'sending' || j.status === 'clipping');
  const waiting = db.jobs.filter((j) => j.status === 'waiting').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const name = (j: (typeof db.jobs)[number]) => j.sourceTitle || (j.source.kind === 'file' ? j.source.fileName : j.source.url);
  const queue = [
    ...running.map((j) => ({ id: j.id, title: name(j), state: 'clipping' as const, progress: j.progress, stage: j.stage, position: 0, byNovaAi: !!j.byNovaAi })),
    ...waiting.map((j, i) => ({ id: j.id, title: name(j), state: 'waiting' as const, progress: 0, stage: null, position: i + 1, byNovaAi: !!j.byNovaAi })),
  ];
  const pos = new Map(queue.map((q) => [q.id, q.position]));
  return NextResponse.json({
    queue,
    maxParallel: db.studio.maxParallel,
    ranToday: db.novaAi.lastRunDay === new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
    ok: true,
    busy: novaAiBusy(),
    youtube: !!db.secrets.youtube.refreshToken,
    twitch: !!(db.secrets.twitch.clientId && db.secrets.twitch.clientSecret),
    helper: { set: !!db.helper.tokenHash, online: !!db.helper.lastSeenAt && Date.now() - Date.parse(db.helper.lastSeenAt) < 3 * 60_000 },
    keywords: db.keywords.filter((k) => k.active && k.category !== 'movies').map((k) => k.name),
    ...db.novaAi,
    candidates: db.novaAi.candidates.map((c) => {
      const j = c.jobId ? jobs.get(c.jobId) : null;
      return { ...c, job: j ? { status: j.status, progress: j.progress, clipCount: j.clipCount, position: pos.get(j.id) ?? null, stage: j.stage } : null };
    }),
    campaigns: db.novaAi.campaigns.map((c) => ({
      ...c,
      clips: db.library.filter((l) => l.campaignId === c.id && l.status !== 'deleted').length,
      posted: db.library.filter((l) => l.campaignId === c.id && l.status === 'posted').length,
    })),
  });
}

/** A YouTube channel from a channel link, @handle or video link. */
async function resolveChannel(input: string): Promise<{ channelId: string; title: string; url: string }> {
  const token = await accessToken();
  const get = async (p: string) => {
    const r = await fetch(`https://www.googleapis.com/youtube/v3/${p}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('YouTube could not look that up.');
    return r.json() as Promise<{ items?: { id?: string; snippet?: { title?: string; channelId?: string; channelTitle?: string } }[] }>;
  };
  const s = input.trim();
  const uc = s.match(/(UC[\w-]{22})/);
  const handle = s.match(/@([\w.-]{3,30})/);
  const vid = s.match(/(?:v=|youtu\.be\/|shorts\/|live\/)([\w-]{11})/);
  let j;
  if (uc) j = await get(`channels?part=snippet&id=${uc[1]}`);
  else if (handle) j = await get(`channels?part=snippet&forHandle=${encodeURIComponent('@' + handle[1])}`);
  else if (vid) {
    const v = (await get(`videos?part=snippet&id=${vid[1]}`)).items?.[0]?.snippet;
    if (v?.channelId) j = await get(`channels?part=snippet&id=${v.channelId}`);
  } else j = await get(`channels?part=snippet&forHandle=${encodeURIComponent(s.startsWith('@') ? s : '@' + s)}`);
  const ch = j?.items?.[0];
  if (!ch?.id) throw new Error('No YouTube channel found for that. Paste the channel link, its @handle, or one of its videos.');
  return { channelId: ch.id, title: ch.snippet?.title || ch.id, url: `https://www.youtube.com/channel/${ch.id}` };
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return badRequest('Bad request.');
  const ok = (extra: Record<string, unknown> = {}) => NextResponse.json({ ok: true, ...extra });
  try {
    switch (b.action) {
      case 'discover':
        return startManualDiscover() ? ok() : badRequest('Already researching — give it a minute.');

      case 'autopick': {
        const picked = await autoPick();
        return ok({ picked });
      }
      case 'clip': {
        const job = await clipCandidate(String(b.id));
        return ok({ jobId: job.id });
      }
      case 'skip':
      case 'unskip':
        await updateDb((d) => {
          const c = d.novaAi.candidates.find((x) => x.id === b.id);
          if (c && c.status !== 'clipping') c.status = b.action === 'skip' ? 'skipped' : 'new';
        });
        return ok();

      case 'campaign-save': {
        const name = clean(b.name, 80);
        if (!name) return badRequest('Give the campaign a name.');
        const data = {
          name,
          platform: clean(b.platform, 60) || 'Content Rewards',
          url: /^https?:\/\//.test(clean(b.url, 500)) ? clean(b.url, 500) : '',
          footage: links(b.footage),
          brief: clean(b.brief, 2000),
          hashtags: clean(b.hashtags, 300),
          disclosure: typeof b.disclosure === 'string' ? clean(b.disclosure, 40) : '#ad',
          rate: clean(b.rate, 60),
          active: b.active !== false,
        };
        let id = typeof b.id === 'string' ? b.id : '';
        await updateDb((d) => {
          const c = id ? d.novaAi.campaigns.find((x) => x.id === id) : null;
          if (c) Object.assign(c, data);
          else {
            id = newId();
            const camp: Campaign = { id, ...data, clipped: [], createdAt: new Date().toISOString() };
            d.novaAi.campaigns = [camp, ...d.novaAi.campaigns];
          }
        });
        return ok({ id });
      }
      case 'campaign-import': {
        // Add (or refresh) a campaign from its Content Rewards link: name, pay, budget, rules.
        const r = await importCr(clean(b.url, 500));
        return ok({ id: r.id, created: r.created, name: r.name });
      }
      case 'campaign-check':
        // Re-read every Content Rewards campaign now (it also runs by itself once a day).
        await checkCampaignsIfDue(true);
        return ok();
      case 'campaign-delete':
        await updateDb((d) => { d.novaAi.campaigns = d.novaAi.campaigns.filter((x) => x.id !== b.id); });
        return ok();
      case 'campaign-clip': {
        const link = links(b.link)[0];
        if (!link) return badRequest('That footage link doesn’t look right.');
        const job = await clipCampaign(String(b.id), link);
        return ok({ jobId: job.id });
      }

      case 'approved-add': {
        const ch = await resolveChannel(clean(b.input, 300));
        const db = await readDb();
        if (db.novaAi.approved.some((a) => a.channelId === ch.channelId)) return badRequest(`${ch.title} is already approved.`);
        await updateDb((d) => { d.novaAi.approved = [...d.novaAi.approved, ch].slice(0, 30); });
        return ok({ channel: ch });
      }
      case 'block': {
        const channelId = String(b.channelId || '');
        if (!channelId) return badRequest('No channel.');
        const title = clean(b.title, 100) || channelId;
        await updateDb((d) => {
          if (!d.novaAi.blocked.some((x) => x.channelId === channelId)) d.novaAi.blocked = [...d.novaAi.blocked, { channelId, title }].slice(-200);
          d.novaAi.candidates = d.novaAi.candidates.filter((c) => c.channelId !== channelId || c.status === 'clipping');
          d.novaAi.approved = d.novaAi.approved.filter((x) => x.channelId !== channelId);
        });
        return ok();
      }
      case 'unblock':
        await updateDb((d) => { d.novaAi.blocked = d.novaAi.blocked.filter((x) => x.channelId !== b.channelId); });
        return ok();
      case 'approved-remove':
        await updateDb((d) => { d.novaAi.approved = d.novaAi.approved.filter((a) => a.channelId !== b.channelId); });
        return ok();

      case 'auto': {
        const a = (b.auto || {}) as Record<string, unknown>;
        const allow = (a.allow || {}) as Record<string, unknown>;
        const time = typeof a.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(a.time) ? a.time : null;
        await updateDb((d) => {
          const x = d.novaAi.auto;
          if (typeof a.enabled === 'boolean') x.enabled = a.enabled;
          if (Number.isInteger(a.perDay) && (a.perDay as number) >= 1 && (a.perDay as number) <= 6) x.perDay = a.perDay as number;
          if (Number.isInteger(a.minScore) && (a.minScore as number) >= 0 && (a.minScore as number) <= 100) x.minScore = a.minScore as number;
          if (Number.isInteger(a.minSubs) && (a.minSubs as number) >= 0 && (a.minSubs as number) <= 100_000_000) {
            x.minSubs = a.minSubs as number;
            // Drop not-yet-used trending finds from channels below the new size.
            d.novaAi.candidates = d.novaAi.candidates.filter((c) => c.status !== 'new' || c.kind !== 'trending' || c.platform === 'twitch' || !x.minSubs || (c.subs ?? 0) >= x.minSubs);
          }
          if (Number.isInteger(a.minTwitchViews) && (a.minTwitchViews as number) >= 0 && (a.minTwitchViews as number) <= 10_000_000) {
            x.minTwitchViews = a.minTwitchViews as number;
            d.novaAi.candidates = d.novaAi.candidates.filter((c) => c.status !== 'new' || c.platform !== 'twitch' || (c.views ?? 0) >= x.minTwitchViews);
          }
          if (time) { if (time !== x.time) d.novaAi.lastRunDay = null; x.time = time; }
          for (const k of ['campaigns', 'approved', 'cc', 'trending'] as const) if (typeof allow[k] === 'boolean') x.allow[k] = allow[k] as boolean;
        });
        return ok();
      }
      default:
        return badRequest('Unknown action.');
    }
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
}
