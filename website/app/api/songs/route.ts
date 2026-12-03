import { promises as fs } from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { directLink } from '@/lib/links';
import { newSong, scanSongDrive } from '@/lib/songs';
import { readDb, STORAGE_DIR, updateDb } from '@/lib/store';

export const dynamic = 'force-dynamic';

// The Songs page: every song with its progress and lyrics, and its lyric clips.
export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const db = await readDb();
  // Why a song is still waiting (songs run one at a time, only when normal clipping is idle).
  const clipping = db.jobs.find((j) => j.status === 'clipping' || j.status === 'sending');
  const montaging = db.jobs.find((j) => j.montage && ['pending', 'finding', 'rendering'].includes(j.montage.state));
  const active = (db.songs || []).find((s) => ['downloading', 'listening', 'making'].includes(s.state) || (s.state === 'done' && s.redo?.length));
  const queue = (db.songs || []).filter((s) => s.state === 'waiting').sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((s) => s.id);
  const t = (x: string | null | undefined) => (x || 'a video').slice(0, 60);
  const why = (id: string) => {
    const n = queue.indexOf(id) + 1;
    const pos = n > 1 ? ` (#${n} in line)` : '';
    if (active && active.id !== id) return `Waiting for the song “${t(active.title || active.name)}” to finish${pos}`;
    if (clipping) return `Waiting — Studio is clipping “${t(clipping.sourceTitle)}” (songs start when it is free)${pos}`;
    if (montaging) return `Waiting — montages of “${t(montaging.sourceTitle)}” are being made (the song starts right after)${pos}`;
    return n > 1 ? `Waiting${pos}` : 'Starting within a minute…';
  };
  const songs = (db.songs || []).filter((s) => s.state !== 'removed').map((s) => ({
    startedAt: s.startedAt || null, why: s.state === 'waiting' ? why(s.id) : null,
    id: s.id, name: s.name, from: s.from, channel: s.channel, state: s.state, step: s.step, title: s.title, movie: s.movie,
    language: s.language, languageName: s.languageName, mood: s.mood, style: s.style, lines: s.lines, parts: s.parts,
    made: s.made, total: s.total, redo: s.redo, tries: s.tries, error: s.error, createdAt: s.createdAt, doneAt: s.doneAt,
    canFix: !!s.file, duration: s.duration,
  }));
  const clips = await Promise.all(
    db.library.filter((c) => c.song && c.status !== 'deleted').map(async (c) => ({
      id: c.id, title: c.title, description: c.description, hashtags: c.hashtags, duration: c.duration, status: c.status,
      createdAt: c.createdAt, scheduledFor: c.scheduledFor, postedAt: c.postedAt, postedTo: c.postedTo, line: !!c.line,
      watermarked: c.watermarked ?? null, song: c.song!, platforms: c.song!.platforms ?? null,
      safety: c.safety ? { status: c.safety.status, score: c.safety.score, verdict: c.safety.verdict, copyright: c.safety.copyright, guidelines: c.safety.guidelines, reasons: c.safety.reasons, platforms: c.safety.platforms || null, heard: c.safety.heard || null } : null,
      preview: c.preview ? await directLink(`/api/library/${c.id}/preview`) : null,
    })),
  );
  return NextResponse.json({
    ok: true, songs, clips,
    drive: { connected: !!db.secrets.drive.privateKey, lastScanAt: db.songsDrive?.lastScanAt || null, lastError: db.songsDrive?.lastError || null },
    gemini: !!db.secrets.gemini.apiKey,
    autoPost: !!db.songsAutoPost,
    platforms: db.songsPlatforms ?? ['instagram'],
  });
}

type Body = { action?: 'add' | 'scan' | 'autopost' | 'platforms' | 'clipPlatforms'; uploadId?: string; name?: string; on?: boolean; platforms?: string[]; clipId?: string };

// Add an uploaded song, look in Drive (Songs / Raw) now, or turn "post as soon as it's made" on or off.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const body = (await req.json().catch(() => null)) as Body | null;
  const pick = (x?: string[]) => (['instagram', 'youtube'] as const).filter((p) => x?.includes(p));
  if (body?.action === 'platforms') {
    // where lyric clips go, for every clip without its own choice
    await updateDb((d) => { d.songsPlatforms = pick(body.platforms); });
    return NextResponse.json({ ok: true });
  }
  if (body?.action === 'clipPlatforms') {
    // one clip's own choice; an empty list (null) goes back to the page-wide choice
    const err = await updateDb((d) => {
      const c = d.library.find((x) => x.id === body.clipId && x.song);
      if (!c?.song) return 'Clip not found.';
      if (['posted', 'scheduled'].includes(c.status)) return 'This clip is already scheduled or posted.';
      c.song.platforms = body.platforms ? pick(body.platforms) : undefined;
      return null;
    });
    return err ? badRequest(err) : NextResponse.json({ ok: true });
  }
  if (body?.action === 'autopost') {
    await updateDb((d) => { d.songsAutoPost = !!body.on; });
    return NextResponse.json({ ok: true });
  }
  if (body?.action === 'scan') {
    await scanSongDrive(true);
    const db = await readDb();
    return db.songsDrive?.lastError ? badRequest(db.songsDrive.lastError) : NextResponse.json({ ok: true });
  }
  const db = await readDb();
  const up = db.uploads.find((u) => u.id === body?.uploadId);
  if (!up?.storedAs) return badRequest('The song upload was not found (did it finish?).');
  // The song lives in the songs folder from now on.
  const dir = path.join(STORAGE_DIR, 'songs');
  await fs.mkdir(dir, { recursive: true });
  const from = path.join(STORAGE_DIR, up.storedAs);
  const to = path.join(dir, up.storedAs);
  await fs.rename(from, to).catch(async () => { await fs.copyFile(from, to); await fs.unlink(from).catch(() => {}); });
  const song = newSong({ name: String(body?.name || up.fileName).slice(0, 120), from: 'upload', uploadId: up.id, file: to });
  await updateDb((d) => {
    d.songs = [song, ...(d.songs || [])].slice(0, 200);
    d.uploads = d.uploads.filter((u) => u.id !== up.id);
  });
  return NextResponse.json({ ok: true, id: song.id });
}
