import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { deleteVoice, listVoices, saveVoiceChunk, useVoice } from '@/lib/voices';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ok = async () => NextResponse.json({ ok: true, voices: await listVoices() });

export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  return ok();
}

type Body = { action?: 'chunk' | 'use' | 'delete'; uid?: string; index?: number; data?: string; mime?: string; name?: string; voice?: string; last?: boolean; id?: string };

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b) return badRequest('Bad request.');
  try {
    if (b.action === 'chunk') await saveVoiceChunk(b.uid || '', Number(b.index) || 0, b.data || '', b.mime || '', b.name || '', b.voice || '', !!b.last);
    else if (b.action === 'use' && b.id) await useVoice(b.id);
    else if (b.action === 'delete' && b.id) await deleteVoice(b.id);
    else return badRequest('Unknown action.');
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
  return ok();
}
