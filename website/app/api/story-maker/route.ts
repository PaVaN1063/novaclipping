import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { listCharacters } from '@/lib/characters';
import { listDrafts, needsOf } from '@/lib/picture-drafts';
import { getScript } from '@/lib/scripts';
import { readShots } from '@/lib/shots';
import { addNew, approveCast, approveScenes, approveStory, backTo, changeIdea, changeScenes, changeStory, listMakers, makerDoing, removeMaker, retryStory, setCast, startMaker, undoStory } from '@/lib/story-maker';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ok = async (extra: object = {}) => NextResponse.json({ ok: true, makers: (await listMakers()).map((m) => ({ ...m, doing: makerDoing(m.id) })), drafts: await listDrafts(), ...extra });

export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  return ok();
}

type Body = { action?: string; id?: string; idea?: string; note?: string; cast?: unknown; step?: string };

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b?.action) return badRequest('Bad request.');
  const id = String(b.id || '');
  try {
    switch (b.action) {
      case 'start': return ok({ started: await startMaker(b.idea || '') });
      case 'idea': await changeIdea(id, b.note || ''); break;
      case 'cast': await setCast(id, b.cast); break;
      case 'new-character': await addNew(id, b.idea || ''); break;
      case 'cast-ok': await approveCast(id); break;
      case 'story-retry': await retryStory(id); break;
      case 'story': await changeStory(id, b.note || ''); break;
      case 'story-undo': await undoStory(id); break;
      case 'story-ok': await approveStory(id); break;
      case 'scenes': await changeScenes(id, b.note || ''); break;
      case 'scenes-ok': {
        const m = (await listMakers()).find((x) => x.id === id);
        const s = m?.scriptId ? await getScript(m.scriptId) : null;
        await approveScenes(id, s ? needsOf(s, await readShots(s.id), await listCharacters()).length : 0);
        break;
      }
      case 'back': await backTo(id, b.step); break;
      case 'delete': await removeMaker(id); break;
      default: return badRequest('Unknown action.');
    }
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
  return ok();
}
