import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { listCharacters } from '@/lib/characters';
import { deleteScript, fixLine, listScripts, saveScript, scriptStatus, startScript } from '@/lib/scripts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const view = async () => {
  const chars = (await listCharacters()).filter((c) => c.group !== 'background');
  return {
    ok: true,
    scripts: await listScripts(),
    characters: chars.map((c) => ({ id: c.id, name: c.name, group: c.group, voice: c.voice, image: (c.images.find((i) => i.label === 'base') || c.images[0])?.file || null })),
    ...scriptStatus(),
  };
};

export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  return NextResponse.json(await view());
}

type Body = { action?: 'new' | 'fix' | 'save' | 'delete'; id?: string; idea?: string; text?: string; speaker?: string; emotion?: string; title?: string; lines?: unknown };

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b) return badRequest('Bad request.');
  try {
    if (b.action === 'new') {
      if (!startScript(typeof b.idea === 'string' ? b.idea.slice(0, 400) : '')) return badRequest('Already writing a script — give it a minute.');
    } else if (b.action === 'fix') {
      return NextResponse.json({ ok: true, text: await fixLine(b.text || '', b.speaker || '', b.emotion || '') });
    } else if (b.action === 'save' && b.id) {
      await saveScript(b.id, { title: b.title, lines: b.lines });
    } else if (b.action === 'delete' && b.id) {
      await deleteScript(b.id);
    } else return badRequest('Unknown action.');
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
  return NextResponse.json(await view());
}
