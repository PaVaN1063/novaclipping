import { promises as fs } from 'fs';
import { currentUser, unauthorized } from '@/lib/auth';
import { filePath, MIME } from '@/lib/gallery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// One gallery file for the Gallery page (?kind=photos|videos&id=...).
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const q = new URL(req.url).searchParams;
  const kind = q.get('kind') === 'videos' ? 'videos' : 'photos';
  const id = q.get('id') || '';
  const buf = await fs.readFile(filePath(kind, id)).catch(() => null);
  if (!buf) return new Response('Not found', { status: 404 });
  const ext = id.split('.').pop()?.toLowerCase() || '';
  return new Response(new Uint8Array(buf), { headers: { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': String(buf.length), 'Cache-Control': 'private, max-age=3600' } });
}
