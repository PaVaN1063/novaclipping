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
  const songs = (db.songs || []).filter((s) => s.state !== 'removed').map((s) => ({
    id: s.id, name: s.name, from: s.from, channel: s.channel, state: s.state, step: s.step, title: s.title, movie: s.movie,
    language: s.language, languageName: s.languageName, mood: s.mood, style: s.style, lines: s.lines, parts: s.parts,
    made: s.made, total: s.total, redo: s.redo, tries: s.tries, error: s.error, createdAt: s.createdAt, doneAt: s.doneAt,
    canFix: !!s.file, duration: s.duration,
  }));
  const clips = await Promise.all(
    db.library.filter((c) => c.song && c.status !== 'deleted').map(async (c) => ({
      id: c.id, title: c.title, description: c.description, hashtags: c.hashtags, duration: c.duration, status: c.status,
      createdAt: c.createdAt, scheduledFor: c.scheduledFor, postedAt: c.postedAt, postedTo: c.postedTo, line: !!c.line,
      watermarked: c.watermarked ?? null, song: c.song!,
      preview: c.preview ? await directLink(`/api/library/${c.id}/preview`) : null,
    })),
  );
  return NextResponse.json({
    ok: true, songs, clips,
    drive: { connected: !!db.secrets.drive.privateKey, lastScanAt: db.songsDrive?.lastScanAt || null, lastError: db.songsDrive?.lastError || null },
    gemini: !!db.secrets.gemini.apiKey,
  });
}

type Body = { action?: 'add' | 'scan'; uploadId?: string; name?: string };

// Add an uploaded song, or look in Drive (Songs / Raw) now.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const body = (await req.json().catch(() => null)) as Body | null;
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
