import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { directLink } from '@/lib/links';
import { postableEpisode, scanSeries, seriesState, unscheduleEpisodes } from '@/lib/series';
import { songsRunning } from '@/lib/songs';
import { readDb, updateDb } from '@/lib/store';

export const dynamic = 'force-dynamic';

// The Clean Cuts page: shows → episodes → parts, and the two switches (clipping, weekend posting).
export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  let db = await readDb();
  if (!db.series) { await updateDb((d) => { seriesState(d); }); db = await readDb(); }
  const s = db.series!;
  const parts = await Promise.all(
    db.library.filter((c) => c.episode && c.status !== 'deleted').map(async (c) => ({
      id: c.id, title: c.title, description: c.description, hashtags: c.hashtags, duration: c.duration, size: c.size, status: c.status,
      createdAt: c.createdAt, scheduledFor: c.scheduledFor, postedAt: c.postedAt, postedTo: c.postedTo, episode: c.episode!,
      ready: postableEpisode(db, c),
      safety: c.safety ? { status: c.safety.status, score: c.safety.score, verdict: c.safety.verdict, reasons: c.safety.reasons, instagram: c.safety.platforms?.instagram || null, owner: c.safety.heard || null } : null,
      preview: c.preview ? await directLink(`/api/library/${c.id}/preview`) : null,
    })),
  );
  // why the next episode hasn't started (Clean Cuts only works while the VM is idle)
  const making = (db.episodes || []).some((e) => ['downloading', 'finding', 'cutting'].includes(e.state));
  const waiting = (db.episodes || []).filter((e) => e.state === 'waiting').length;
  const job = db.jobs.find((j) => j.status === 'clipping' || j.status === 'sending');
  const songs = songsRunning().length;
  const why = making || !waiting ? null
    : !s.clipping ? 'Clipping is paused — press the switch to start taking episodes.'
    : job ? `Waiting for the Studio to finish clipping “${(job.sourceTitle || 'a video').slice(0, 60)}”.`
    : songs ? `Waiting for ${songs} song${songs > 1 ? 's' : ''} to finish — episodes start when Songs is idle.`
    : (globalThis as { __montaging?: boolean }).__montaging ? 'Waiting for the montages to finish.'
    : 'Starting within a minute…';
  return NextResponse.json({
    ok: true,
    why,
    settings: { clipping: s.clipping, posting: s.posting, startFrom: s.startFrom, days: s.days, perDay: s.perDay, startHour: s.startHour, endHour: s.endHour },
    drive: { connected: !!db.secrets.drive.privateKey, lastScanAt: s.lastScanAt, lastError: s.lastError, channels: db.drive.channels },
    shows: (db.shows || []).map((x) => ({ id: x.id, name: x.name, channel: x.channel, path: `Nova Clipping › ${x.channel} › Series › ${x.name} › Raw` })),
    episodes: (db.episodes || []).map((e) => ({
      id: e.id, showId: e.showId, name: e.name, folder: e.folder, number: e.number, state: e.state, step: e.step, error: e.error, tries: e.tries,
      duration: e.duration, removed: e.removed, parts: e.parts, createdAt: e.createdAt, startedAt: e.startedAt, doneAt: e.doneAt,
    })),
    parts,
  });
}

type Body = {
  action?: 'clipping' | 'posting' | 'settings' | 'scan' | 'retry';
  on?: boolean; episodeId?: string;
  startFrom?: string; days?: number[]; perDay?: number; startHour?: number; endHour?: number;
};

// The switches, the posting settings, "check Drive now" and "try again" for a failed episode.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  if (b?.action === 'scan') {
    await scanSeries(true);
    const s = (await readDb()).series;
    return s?.lastError ? badRequest(s.lastError) : NextResponse.json({ ok: true });
  }
  const err = await updateDb((d) => {
    const s = seriesState(d);
    switch (b?.action) {
      case 'clipping':
        s.clipping = !!b.on;
        return null;
      case 'posting':
        s.posting = !!b.on;
        if (!s.posting) unscheduleEpisodes(d); // parts scheduled for later wait again
        return null;
      case 'settings': {
        if (b.startFrom && !/^\d{4}-\d{2}-\d{2}$/.test(b.startFrom)) return 'Pick a start date.';
        const days = (b.days || []).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6);
        if (!days.length) return 'Pick at least one posting day.';
        const perDay = Math.round(Number(b.perDay));
        if (!(perDay >= 1 && perDay <= 40)) return 'Posts per day: 1 to 40.';
        const sh = Math.round(Number(b.startHour)), eh = Math.round(Number(b.endHour));
        if (!(sh >= 0 && sh <= 23 && eh >= 0 && eh <= 23 && eh > sh)) return 'The last post must be after the first.';
        const changed = s.startFrom !== b.startFrom || s.perDay !== perDay || s.startHour !== sh || s.endHour !== eh || s.days.join() !== days.join();
        Object.assign(s, { startFrom: b.startFrom || s.startFrom, days, perDay, startHour: sh, endHour: eh });
        if (changed) unscheduleEpisodes(d); // today's posts are planned again with the new settings
        return null;
      }
      case 'retry': {
        const e = d.episodes?.find((x) => x.id === b.episodeId);
        if (!e) return 'Episode not found.';
        if (e.state !== 'failed' && e.state !== 'done') return 'Only a failed or finished episode can be made again.';
        e.state = 'waiting'; e.tries = 0; e.error = null; e.step = null;
        return null;
      }
      default:
        return 'Unknown action.';
    }
  });
  return err ? badRequest(err) : NextResponse.json({ ok: true });
}
