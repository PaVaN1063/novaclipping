import { promises as fs } from 'fs';
import { currentUser, unauthorized } from '@/lib/auth';
import { EXT_MIME, imagePath } from '@/lib/characters';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// One character picture (?id=<character>&file=<picture>).
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const q = new URL(req.url).searchParams;
  const file = q.get('file') || '';
  const buf = await fs.readFile(imagePath(q.get('id') || '', file)).catch(() => null);
  if (!buf) return new Response('Not found', { status: 404 });
  const ext = file.split('.').pop()?.toLowerCase() || '';
  return new Response(new Uint8Array(buf), { headers: { 'Content-Type': EXT_MIME[ext] || 'application/octet-stream', 'Content-Length': String(buf.length), 'Cache-Control': 'private, max-age=3600' } });
}
