import { promises as fs } from 'fs';
import { currentUser, unauthorized } from '@/lib/auth';
import { clipPath, readShots } from '@/lib/shots';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// One shot's clip to watch on the Scripts page (?id=<script>&shot=<shot>).
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const q = new URL(req.url).searchParams;
  const id = q.get('id') || '';
  const clip = (await readShots(id))?.shots.find((x) => x.id === q.get('shot'))?.clip;
  const buf = clip ? await fs.readFile(clipPath(id, clip.file)).catch(() => null) : null;
  if (!buf) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(buf), { headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length), 'Cache-Control': 'private, max-age=600' } });
}
