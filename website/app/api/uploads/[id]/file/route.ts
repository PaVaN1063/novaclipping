import { createWriteStream, promises as fs } from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream as NodeReadableStream } from 'stream/web';
import { NextResponse } from 'next/server';
import { badRequest, currentUser, signedLink, unauthorized } from '@/lib/auth';
import { STORAGE_DIR, readDb, updateDb } from '@/lib/store';

export const runtime = 'nodejs';

const EXT = /^\.(mp4|mov|webm|mkv|m4v)$/;

// Receive the video and stream it to storage/clips/.
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentUser()) && !(await signedLink(req))) return unauthorized();
  const { id } = await params;

  const db = await readDb();
  const up = db.uploads.find((u) => u.id === id);
  if (!up) return badRequest('Upload not found.', 404);
  if (!req.body) return badRequest('No file was sent.');

  const ext = path.extname(up.fileName).toLowerCase();
  const storedAs = `${up.id}${EXT.test(ext) ? ext : '.mp4'}`;
  await fs.mkdir(STORAGE_DIR, { recursive: true });
  const dest = path.join(STORAGE_DIR, storedAs);

  try {
    await pipeline(Readable.fromWeb(req.body as unknown as NodeReadableStream), createWriteStream(dest));
  } catch {
    await fs.unlink(dest).catch(() => {});
    return badRequest('The upload was interrupted.', 500);
  }

  const { size } = await fs.stat(dest);
  await updateDb((d) => {
    const u = d.uploads.find((x) => x.id === id);
    if (u) {
      u.storedAs = storedAs;
      u.size = size;
    }
  });
  return NextResponse.json({ ok: true, size });
}
