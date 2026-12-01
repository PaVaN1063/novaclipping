// The PC helper: a small script on your own PC. YouTube sometimes blocks the
// VM ("confirm you're not a bot") but not your home internet, so the helper
// asks the VM for blocked videos, downloads them on your PC and sends the file
// back. The VM keeps only a hash of the helper's key.
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { readDb, updateDb, type StudioJob } from './store';
import { PUBLIC_ENGINE_URL } from './role';

export const BLOCKED = /not a bot|confirm you.?re not a bot|sign in to confirm/i;
const STALE_MS = 3 * 3_600_000; // a download the PC never finished
const MAX_TRIES = 3;
const WINDOW_MS = 3 * 86_400_000; // only jobs that failed in the last 3 days

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export function engineUrl() {
  return PUBLIC_ENGINE_URL || 'https://nova.129-225-74-22.sslip.io';
}

/** Is this request from your helper? (Authorization: Bearer <key>) */
export async function helperAuth(req: Request): Promise<boolean> {
  const m = (req.headers.get('authorization') || '').match(/^Bearer\s+([A-Za-z0-9_-]{20,100})$/);
  if (!m) return false;
  const saved = (await readDb()).helper.tokenHash;
  if (!saved) return false;
  const a = Buffer.from(hash(m[1]));
  const b = Buffer.from(saved);
  const ok = a.length === b.length && timingSafeEqual(a, b);
  if (ok) await updateDb((d) => { d.helper.lastSeenAt = new Date().toISOString(); });
  return ok;
}

/** A new helper key (the old one stops working). Returned once, never stored. */
export async function newHelperKey(): Promise<string> {
  const t = 'nh_' + randomBytes(24).toString('base64url');
  await updateDb((d) => { d.helper.tokenHash = hash(t); d.helper.createdAt = new Date().toISOString(); d.helper.lastError = null; });
  return t;
}

export const isYoutube = (u: string) => /(^|\/\/)(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(u);

/** Jobs your helper could rescue: YouTube links the VM was blocked from. */
export function rescuable(j: StudioJob, now = Date.now()) {
  if (j.source.kind !== 'url' || !isYoutube(j.source.url) || j.purgedAt) return false;
  if (j.status !== 'failed' || !BLOCKED.test(j.error || '')) return false;
  if (now - Date.parse(j.finishedAt || j.createdAt) > WINDOW_MS) return false;
  const h = j.helper;
  if (!h) return true;
  if (h.state === 'done') return false;
  if ((h.tries || 0) >= MAX_TRIES) return false;
  return h.state === 'failed' || now - Date.parse(h.at) > STALE_MS;
}

/** Hand the next blocked video to the helper. */
export async function nextForHelper(): Promise<{ jobId: string; url: string; title: string | null } | null> {
  return updateDb((d) => {
    const now = Date.now();
    const j = d.jobs.filter((x) => rescuable(x, now)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!j || j.source.kind !== 'url') return null;
    j.helper = { state: 'downloading', at: new Date().toISOString(), tries: (j.helper?.tries || 0) + 1, error: null };
    j.stage = 'Your PC helper is downloading this video';
    return { jobId: j.id, url: j.source.url, title: j.sourceTitle || null };
  });
}

export async function helperFailed(jobId: string, error: string) {
  await updateDb((d) => {
    const j = d.jobs.find((x) => x.id === jobId);
    if (j?.helper) { j.helper.state = 'failed'; j.helper.at = new Date().toISOString(); j.helper.error = error.slice(0, 300); }
    d.helper.lastError = error.slice(0, 300);
  });
}
