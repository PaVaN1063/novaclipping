import { promises as fs } from 'fs';
import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { readDb, updateDb } from '@/lib/store';
import { deleteClipFiles } from '@/lib/studio-engine';

type Body = { action?: 'retry' | 'remove' | 'lyrics' | 'platforms'; part?: number; lines?: { i: number; native?: string; roman?: string }[]; platforms?: string[] };

// One song: try again, remove it (and its clips that are not posted), fix lyrics of a part (its clips are made again),
// or choose where its clips are posted.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as Body | null;
  const db = await readDb();
  const song = (db.songs || []).find((s) => s.id === id);
  if (!song) return badRequest('Song not found.', 404);

  if (body?.action === 'remove') {
    const ids = db.library.filter((c) => c.song?.songId === id && !['posted', 'scheduled', 'deleted'].includes(c.status)).map((c) => c.id);
    if (ids.length) await deleteClipFiles(ids);
    if (song.file) await fs.unlink(song.file).catch(() => {});
    // The record stays (as removed) so the Drive file is not picked up again.
    await updateDb((d) => { const s = d.songs?.find((x) => x.id === id); if (s) { s.state = 'removed'; s.file = null; s.step = null; } });
    return NextResponse.json({ ok: true, deleted: ids.length });
  }

  const err = await updateDb((d) => {
    const s = d.songs?.find((x) => x.id === id);
    if (!s) return 'Song not found.';
    if (body?.action === 'platforms') {
      // where this song's clips go (Instagram only by default)
      s.platforms = (['instagram', 'youtube'] as const).filter((p) => body.platforms?.includes(p));
      return null;
    }
    if (body?.action === 'retry') {
      if (s.state !== 'failed') return 'Only a failed song can be tried again.';
      if (!s.file && s.from !== 'drive') return 'The song file is gone — upload it again.';
      s.state = 'waiting'; s.tries = 0; s.error = null; s.lines = []; s.parts = [];
      return null;
    }
    if (body?.action === 'lyrics') {
      const p = s.parts.find((x) => x.n === body.part);
      if (!p) return 'Part not found.';
      if (!s.file) return 'The song file was cleaned up (after 7 days), so this part can’t be made again.';
      if (['waiting', 'downloading', 'listening', 'making'].includes(s.state)) return 'Wait until the song is finished.';
      for (const l of body.lines || []) {
        if (!Number.isInteger(l.i) || l.i < p.first || l.i > p.last || !s.lines[l.i]) continue;
        if (typeof l.native === 'string' && l.native.trim()) s.lines[l.i].native = l.native.trim().slice(0, 200);
        if (typeof l.roman === 'string' && l.roman.trim()) s.lines[l.i].roman = l.roman.trim().slice(0, 200);
      }
      s.redo = Array.from(new Set([...(s.redo || []), p.n]));
      s.state = 'done';
      s.step = `Part ${p.n} will be made again with your lyrics…`;
      return null;
    }
    return 'Unknown action.';
  });
  return err ? badRequest(err) : NextResponse.json({ ok: true });
}
