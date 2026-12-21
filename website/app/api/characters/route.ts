import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { addImage, createCharacter, deleteCharacter, deleteImage, EXPRESSIONS, listCharacters, updateCharacter, updateImage } from '@/lib/characters';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Gallery → Faceless: the story characters (main, NPC, backgrounds) and their expression pictures.
const ok = async (extra: object = {}) => NextResponse.json({ ok: true, characters: await listCharacters(), expressions: EXPRESSIONS, ...extra });

export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  return ok();
}

type Body = {
  action?: 'create' | 'update' | 'delete' | 'image' | 'image-label' | 'image-delete';
  id?: string; name?: string; group?: string; role?: string; look?: string; voice?: string;
  data?: string; label?: string; file?: string;
};

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b?.action) return badRequest('Bad request.');
  try {
    switch (b.action) {
      case 'create': return ok({ created: await createCharacter(b) });
      case 'update': await updateCharacter(String(b.id || ''), b); return ok();
      case 'delete': await deleteCharacter(String(b.id || '')); return ok();
      case 'image': await addImage(String(b.id || ''), b.data || '', b.label || ''); return ok();
      case 'image-label': await updateImage(String(b.id || ''), String(b.file || ''), b.label || ''); return ok();
      case 'image-delete': await deleteImage(String(b.id || ''), String(b.file || '')); return ok();
      default: return badRequest('Unknown action.');
    }
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
}
