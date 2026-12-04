import { NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { STORAGE_DIR, updateDb } from '@/lib/store';

// Stop / remove: a waiting, failed or finished job is deleted for good (clips already made stay).
// A waiting video's uploaded file is deleted too — there is no undo.
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await params;
  const files: string[] = [];
  const ok = await updateDb((d) => {
    const j = d.jobs.find((x) => x.id === id);
    if (!j || j.status === 'sending' || j.status === 'clipping') return false;
    if (j.status === 'waiting') {
      // Its uploaded file (or the copy your PC helper / Google Drive sent) is no longer needed.
      const upId = j.source.kind === 'file' ? j.source.uploadId : j.helper?.uploadId || null;
      const up = upId ? d.uploads.find((u) => u.id === upId) : null;
      const stillUsed = upId ? d.jobs.some((x) => x.id !== id && ((x.source.kind === 'file' && x.source.uploadId === upId) || x.helper?.uploadId === upId)) : false;
      if (up && !stillUsed) {
        if (up.storedAs) files.push(path.join(STORAGE_DIR, up.storedAs));
        d.uploads = d.uploads.filter((u) => u.id !== upId);
      }
      // A Google Drive video stays in Raw, but isn't picked again by itself.
      if (j.drive) {
        const f = d.drive.files.find((x) => x.fileId === j.drive!.fileId);
        if (f) { f.state = 'failed'; f.error = 'Stopped by you in the Studio.'; f.at = new Date().toISOString(); }
      }
    }
    d.jobs = d.jobs.filter((x) => x.id !== id);
    return true;
  });
  for (const f of files) await fs.unlink(f).catch(() => {});
  return ok ? NextResponse.json({ ok: true }) : badRequest('That job is running or gone.');
}

// Retry a failed job: it goes back in the queue. The engine keeps the
// downloaded video and its transcript for two days, so a retry is quick.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await params;
  const b = (await req.json().catch(() => ({}))) as { action?: string };
  if (b.action === 'pause' || b.action === 'resume') {
    // Pause: a waiting video keeps its place in line but won't start until you resume it.
    const paused = b.action === 'pause';
    const done = await updateDb((d) => {
      const j = d.jobs.find((x) => x.id === id);
      if (!j || j.status !== 'waiting') return false;
      j.paused = paused;
      j.pausedAt = paused ? new Date().toISOString() : null;
      j.stage = paused ? 'Paused' : null;
      return true;
    });
    return done ? NextResponse.json({ ok: true }) : badRequest('Only a waiting video can be paused or resumed.');
  }
  if (b.action === 'montage-retry') {
    // Make the montages of a finished video again (after they failed): its source is still on the engine for a while.
    const done = await updateDb((d) => {
      const j = d.jobs.find((x) => x.id === id);
      if (!j || j.status !== 'done' || !j.montage || j.montage.state !== 'failed') return false;
      j.montage = { ...j.montage, state: 'retry', made: 0, tries: 0, error: null, at: new Date().toISOString() };
      return true;
    });
    return done ? NextResponse.json({ ok: true }) : badRequest('Only a video whose montages failed can retry them.');
  }
  if (b.action === 'reclip') {
    // Clip this video again: its clips that are not posted yet are removed (files too) and the video goes back in the queue.
    const files: string[] = [];
    const done = await updateDb((d) => {
      const j = d.jobs.find((x) => x.id === id);
      if (!j || j.status === 'sending' || j.status === 'clipping' || j.status === 'waiting') return false;
      const gone = d.library.filter((c) => c.jobId === id && !['posted', 'scheduled'].includes(c.status));
      for (const c of gone) {
        if (c.file) {
          const base = c.file.replace(/(\.[^.]+)?$/, '');
          for (const ext of ['.mp4', '.nowm.mp4', '.nonarr.mp4', '.nolayout.mp4', '.voice.wav', '.voice.json', '.mp4.wmfail']) files.push(base + ext);
        }
        if (c.preview && c.preview !== c.file) files.push(c.preview);
      }
      d.library = d.library.filter((c) => !gone.some((g) => g.id === c.id));
      j.status = 'waiting'; j.studioJobId = null; j.error = null; j.progress = 0; j.stage = null; j.montage = null;
      j.firstCreatedAt = j.firstCreatedAt || j.createdAt;
      j.retries = (j.retries || 0) + 1;
      j.startedAt = null; j.finishedAt = null; j.createdAt = new Date().toISOString();
      return true;
    });
    for (const f of files) await fs.unlink(f).catch(() => {});
    return done ? NextResponse.json({ ok: true }) : badRequest('That video is running or gone.');
  }
  if (b.action !== 'retry') return badRequest('Unknown action.');
  const ok = await updateDb((d) => {
    const j = d.jobs.find((x) => x.id === id);
    if (!j || j.status !== 'failed') return false;
    j.status = 'waiting'; j.studioJobId = null; j.error = null; j.progress = 0; j.stage = null;
    j.firstCreatedAt = j.firstCreatedAt || j.createdAt; // "Created" keeps the first time
    j.retries = (j.retries || 0) + 1;
    j.startedAt = null; j.finishedAt = null; j.createdAt = new Date().toISOString();
    return true;
  });
  return ok ? NextResponse.json({ ok: true }) : badRequest('Only a failed job can be retried.');
}
