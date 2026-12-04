import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { getSettings, list, remove, saveChunk, saveSettings, saveUpload, setMouth, type Kind } from '@/lib/gallery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ok = async () => NextResponse.json({ ok: true, settings: await getSettings(), photos: await list('photos'), videos: await list('videos') });

export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  return ok();
}

type Body = { action?: 'upload' | 'chunk' | 'delete' | 'settings' | 'mouth'; data?: string; uid?: string; index?: number; mime?: string; last?: boolean; name?: string; kind?: Kind; id?: string; enabled?: boolean; mouth?: { x: number; y: number; w: number } | null };

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b) return badRequest('Bad request.');
  try {
    if (b.action === 'upload') await saveUpload(b.data || '', b.name || '');
    else if (b.action === 'chunk') await saveChunk(b.uid || '', Number(b.index) || 0, b.data || '', b.mime || '', b.name || '', !!b.last);
    else if (b.action === 'delete' && (b.kind === 'photos' || b.kind === 'videos') && b.id) await remove(b.kind, b.id);
    else if (b.action === 'settings') await saveSettings({ enabled: b.enabled });
    else if (b.action === 'mouth' && b.id) {
      const m = b.mouth;
      if (m && !(m.x >= 0 && m.x <= 1 && m.y >= 0 && m.y <= 1 && m.w >= 0.03 && m.w <= 0.4)) return badRequest('That mouth spot is not on the picture.');
      await setMouth(b.id, m || null);
    }
    else return badRequest('Unknown action.');
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
  return ok();
}
