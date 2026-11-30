import { NextResponse } from 'next/server';
import { currentUser, unauthorized } from '@/lib/auth';
import { readDb } from '@/lib/store';
import { estimate, MAX_CLIPS, youtubeLength } from '@/lib/estimate';

export const dynamic = 'force-dynamic';

// Rough clipping time for a video: ?url=… (YouTube length is looked up) or
// ?seconds=… (an uploaded file's length, read in the browser), and ?clips=N or auto.
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const q = new URL(req.url).searchParams;
  const db = await readDb();
  let seconds = Number(q.get('seconds')) > 0 ? Number(q.get('seconds')) : null;
  let title: string | null = null;
  const url = q.get('url');
  if (!seconds && url) {
    const yt = await youtubeLength(url);
    if (yt) { seconds = yt.seconds; title = yt.title; }
  }
  const n = Number(q.get('clips'));
  const clips = Number.isInteger(n) && n >= 1 && n <= MAX_CLIPS ? n : null;
  const busy = db.jobs.filter((j) => j.status === 'sending' || j.status === 'clipping').length;
  return NextResponse.json({
    ok: true,
    seconds,
    title,
    busy, // other projects clipping right now share the VM and slow each other down
    now: estimate(db, clips, seconds),
    table: [3, 6, 10, 15, 20, 30].map((c) => ({ clips: c, label: estimate(db, c, seconds).label })),
  });
}
