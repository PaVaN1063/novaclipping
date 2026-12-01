import { NextResponse } from 'next/server';
import { createWriteStream, promises as fs } from 'fs';
import path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { helperAuth } from '@/lib/helper';
import { newId, readDb, STORAGE_DIR, updateDb } from '@/lib/store';

export const dynamic = 'force-dynamic';
export const maxDuration = 3600;

const MAX = 12 * 1024 ** 3; // 12 GB
const bad = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status });

// Your PC helper sends the video it downloaded; the job then clips it like an upload.
export async function PUT(req: Request) {
  if (!(await helperAuth(req))) return bad('Helper key not valid.', 401);
  const u = new URL(req.url);
  const jobId = u.searchParams.get('job') || '';
  if (!/^[A-Za-z0-9]+$/.test(jobId)) return bad('Bad job.');
  const job = (await readDb()).jobs.find((j) => j.id === jobId);
  if (!job || job.helper?.state !== 'downloading') return bad('That job is not waiting for your helper.', 409);
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX) return bad('Too big (over 12 GB).', 413);
  if (!req.body) return bad('No file.');

  const ext = (path.extname(u.searchParams.get('name') || '').toLowerCase().match(/^\.(mp4|mkv|webm|mov)$/) || ['.mp4'])[0];
  const id = newId();
  const storedAs = `${id}${ext}`;
  const file = path.join(STORAGE_DIR, storedAs);
  await fs.mkdir(STORAGE_DIR, { recursive: true });
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _e, cb) {
      size += chunk.length;
      if (size > MAX) return cb(new Error('Too big (over 12 GB).'));
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(req.body as import('stream/web').ReadableStream), count, createWriteStream(file));
  } catch (e) {
    await fs.unlink(file).catch(() => {});
    return bad(`Upload broke off: ${e instanceof Error ? e.message : String(e)}`, 500);
  }
  if (size < 100_000) { await fs.unlink(file).catch(() => {}); return bad('The file is too small to be a video.'); }

  const fileName = `${(job.sourceTitle || 'YouTube video').replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80).trim()}${ext}`;
  const ok = await updateDb((d) => {
    const j = d.jobs.find((x) => x.id === jobId);
    if (!j || j.helper?.state !== 'downloading') return false;
    d.uploads.push({ id, fileName, size, storedAs, ai: null, createdAt: new Date().toISOString() });
    j.helper = { ...j.helper, state: 'done', at: new Date().toISOString(), uploadId: id, fileName, error: null };
    j.status = 'waiting'; j.error = null; j.progress = 0; j.stage = 'Waiting to start (downloaded by your PC)';
    j.studioJobId = null; j.startedAt = null; j.finishedAt = null; j.clipCount = 0;
    d.helper.done += 1; d.helper.lastError = null;
    return true;
  });
  if (!ok) { await fs.unlink(file).catch(() => {}); return bad('That job changed meanwhile.', 409); }
  return NextResponse.json({ ok: true, size });
}
