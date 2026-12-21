import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { listCharacters } from '@/lib/characters';
import { CLONE_READY, DEFAULT_VOICES, deleteScript, fixLine, listScripts, readiness, refreshScripts, requestBuild, saveScript, scriptStatus, setVoices, startScript, STORY_VOICES } from '@/lib/scripts';
import { listVoices } from '@/lib/voices';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const view = async () => {
  const all = await listCharacters();
  const chars = all.filter((c) => c.group !== 'background');
  const recordings = await listVoices();
  const scripts = await listScripts();
  return {
    ok: true,
    scripts: scripts.map((s) => ({ ...s, voices: { ...DEFAULT_VOICES, ...(s.voices || {}) }, build: s.build || null, readiness: readiness(s, all, recordings) })),
    characters: chars.map((c) => ({ id: c.id, name: c.name, group: c.group, voice: c.voice, image: (c.images.find((i) => i.label === 'base') || c.images[0])?.file || null, pictures: c.images.length })),
    voiceOptions: STORY_VOICES,
    clone: { ready: CLONE_READY, female: recordings.some((r) => r.voice === 'female' && r.use), male: recordings.some((r) => r.voice === 'male' && r.use) },
    ...scriptStatus(),
  };
};

export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  return NextResponse.json(await view());
}

type Body = { action?: 'new' | 'fix' | 'save' | 'delete' | 'voices' | 'build' | 'refresh'; id?: string; idea?: string; text?: string; speaker?: string; emotion?: string; title?: string; lines?: unknown; female?: string; male?: string };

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
    } else if (b.action === 'voices' && b.id) {
      await setVoices(b.id, { female: b.female, male: b.male });
    } else if (b.action === 'build' && b.id) {
      await requestBuild(b.id);
    } else if (b.action === 'refresh') {
      const r = await refreshScripts();
      return NextResponse.json({ ...(await view()), refreshed: r });
    } else return badRequest('Unknown action.');
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
  return NextResponse.json(await view());
}
