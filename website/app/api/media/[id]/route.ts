import { createReadStream, promises as fs } from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { verifyMedia } from '@/lib/media';
import { STORAGE_DIR, readDb } from '@/lib/store';
import { coverFile } from '@/lib/thumbs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MIME: Record<string, string> = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska' };

// Serves a clip's video only with a valid, unexpired signed link (made for Instagram).
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(req.url);
  if (!verifyMedia(id, url.searchParams.get('e'), url.searchParams.get('s'))) {
    return new Response('Link expired or invalid', { status: 403 });
  }

  const db = await readDb();
  // "<clip>.cover": the show's cover picture for the Reel (JPEG)
  if (id.endsWith('.cover')) {
    const q = db.clips.find((c) => c.id === id.slice(0, -6));
    const lib = q?.libraryId ? db.library.find((l) => l.id === q.libraryId) : null;
    const f = lib?.episode ? coverFile(lib.episode.showId, lib.id) : null;
    const buf = f ? await fs.readFile(f).catch(() => null) : null;
    if (!buf) return new Response('Not found', { status: 404 });
    return new Response(new Uint8Array(buf), { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(buf.length), 'Cache-Control': 'no-store' } });
  }
  const clip = db.clips.find((c) => c.id === id);
  const file = clip?.filePath || (clip?.storedAs ? path.join(STORAGE_DIR, clip.storedAs) : null);
  if (!file) return new Response('Not found', { status: 404 });
  const st = await fs.stat(file).catch(() => null);
  if (!st) return new Response('Not found', { status: 404 });

  const stream = Readable.toWeb(createReadStream(file)) as unknown as ReadableStream;
  return new Response(stream, {
    headers: {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'video/mp4',
      'Content-Length': String(st.size),
      'Cache-Control': 'no-store',
    },
  });
}
