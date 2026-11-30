// How long a clipping job will take, roughly: a fixed start-up part, a part that
// grows with the source video's length (download, listening, AI scoring) and a
// part per clip (cutting, reframing, captions, watermark). The numbers start as
// a rough guess for the VM and then learn from your own finished jobs.
import type { Db } from './store';
import { accessToken } from './youtube';

const BASE_MIN = 8; // start-up, AI picks, safety checks
const PER_SOURCE_MIN = 0.35; // per minute of source video
const PER_CLIP_MIN = 4; // per clip made
export const AUTO_CLIPS = 5; // what "Auto" usually ends up as (the engine picks 3–6)
export const MAX_CLIPS = 30;

function raw(clips: number, sourceSeconds: number | null) {
  const src = (sourceSeconds ?? 30 * 60) / 60; // unknown length: assume a 30-min video
  return BASE_MIN + PER_SOURCE_MIN * src + PER_CLIP_MIN * clips;
}

/** Actual ÷ guessed, from your last finished jobs (1 = the guess was right). */
function learned(db: Db): { factor: number; jobs: number } {
  const ratios = db.jobs
    .filter((j) => j.status === 'done' && j.startedAt && j.finishedAt && j.clipCount > 0)
    .slice(-12)
    .map((j) => (Date.parse(j.finishedAt!) - Date.parse(j.startedAt!)) / 60_000 / raw(j.clipCount, j.sourceSeconds ?? null))
    .filter((r) => Number.isFinite(r) && r > 0)
    .sort((a, b) => a - b);
  if (ratios.length < 2) return { factor: 1, jobs: ratios.length };
  const mid = ratios[Math.floor(ratios.length / 2)];
  return { factor: Math.max(0.3, Math.min(5, mid)), jobs: ratios.length };
}

export function fmtMinutes(m: number) {
  if (m < 60) return `${Math.max(5, Math.round(m / 5) * 5)} min`;
  const h = Math.floor(m / 60);
  const r = Math.round((m - h * 60) / 10) * 10;
  return r >= 60 ? `${h + 1} h` : r ? `${h} h ${r} min` : `${h} h`;
}

export type Estimate = { clips: number; minutes: number; low: string; high: string; label: string };

export function estimate(db: Db, clips: number | null, sourceSeconds: number | null): Estimate & { basis: string } {
  const n = clips ?? AUTO_CLIPS;
  const { factor, jobs } = learned(db);
  const minutes = raw(n, sourceSeconds) * factor;
  const low = fmtMinutes(minutes * 0.8);
  const high = fmtMinutes(minutes * 1.3);
  return {
    clips: n,
    minutes: Math.round(minutes),
    low,
    high,
    label: low === high ? `about ${low}` : `about ${low} – ${high}`,
    basis: jobs >= 2 ? `learned from your last ${jobs} finished jobs` : 'a first rough guess — it gets more accurate after a few jobs finish',
  };
}

/** The YouTube video id in a link, if it is one. */
export function youtubeId(url: string): string | null {
  const m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}

/** Length (seconds) and title of a YouTube video — 1 unit of quota. */
export async function youtubeLength(url: string): Promise<{ seconds: number; title: string } | null> {
  const id = youtubeId(url);
  if (!id) return null;
  try {
    const token = await accessToken();
    const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=contentDetails,snippet&id=${id}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { items?: { contentDetails?: { duration?: string }; snippet?: { title?: string } }[] };
    const it = j.items?.[0];
    const m = it?.contentDetails?.duration?.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!m) return null;
    const seconds = Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0);
    return seconds > 0 ? { seconds, title: it?.snippet?.title || '' } : null;
  } catch {
    return null;
  }
}
