import { promises as fs } from 'fs';
import { currentUser, unauthorized } from '@/lib/auth';
import { VOICE_MIME, voiceFile } from '@/lib/voices';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// One voice recording to listen to on the Gallery page (?id=...).
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const v = await voiceFile(new URL(req.url).searchParams.get('id') || '');
  const buf = v ? await fs.readFile(v.file).catch(() => null) : null;
  if (!v || !buf) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(buf), { headers: { 'Content-Type': VOICE_MIME[v.ext] || 'application/octet-stream', 'Content-Length': String(buf.length), 'Cache-Control': 'private, max-age=600' } });
}
