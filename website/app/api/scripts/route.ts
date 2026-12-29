import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { listCharacters } from '@/lib/characters';
import { CLONE_READY, DEFAULT_VOICES, deleteScript, fixLine, listScripts, readiness, refreshScripts, saveScript, scriptStatus, setVoices, startRewrite, startScript, STORY_VOICES, swapVersion } from '@/lib/scripts';
import { deleteShots, minClips, readShots, removeClip, requestVideo, saveClipChunk, setSound, shotState, startShots } from '@/lib/shots';
import { imageCreds } from '@/lib/image-ai';
import { backgroundFor, drawMissing, listDrafts, needsOf } from '@/lib/picture-drafts';
import { getScript } from '@/lib/scripts';
import { listVoices } from '@/lib/voices';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const view = async () => {
  const all = await listCharacters();
  const chars = all.filter((c) => c.group !== 'background');
  const recordings = await listVoices();
  const scripts = await listScripts();
  const drafts = await listDrafts();
  return {
    ok: true,
    scripts: await Promise.all(scripts.map(async (s) => {
      const l = await readShots(s.id);
      return { ...s, before: undefined, hasBefore: !!s.before, needs: needsOf(s, l, all).map((n) => ({ ...n, draft: n.id ? drafts[n.id] || null : null })),
        shots: l ? { ...l, shots: l.shots.map((x) => { const b = backgroundFor(x.place, all); const f = b?.images.find((i) => i.label === 'base') || b?.images[0]; return { ...x, background: b && f ? { id: b.id, name: b.name, image: f.file } : null }; }), need: minClips(l.shots.length), stale: !!s.savedAt && s.savedAt > l.madeAt } : null, shotState: shotState(s.id), voices: { ...DEFAULT_VOICES, ...(s.voices || {}) }, build: s.build || null, readiness: readiness(s, all, recordings) };
    })),
    characters: chars.map((c) => ({ id: c.id, name: c.name, group: c.group, voice: c.voice, role: c.role, look: c.look, image: (c.images.find((i) => i.label === 'base') || c.images[0])?.file || null, pictures: c.images.length })),
    imageAi: !!(await imageCreds()),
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

type Body = { action?: 'new' | 'fix' | 'save' | 'delete' | 'voices' | 'build' | 'refresh' | 'shots' | 'clip' | 'clip-remove' | 'sound' | 'draw-missing' | 'rewrite' | 'swap'; shot?: string; uid?: string; index?: number; data?: string; last?: boolean; sound?: string; id?: string; idea?: string; text?: string; speaker?: string; emotion?: string; title?: string; lines?: unknown; female?: string; male?: string };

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
      await deleteShots(b.id);
    } else if (b.action === 'voices' && b.id) {
      await setVoices(b.id, { female: b.female, male: b.male });
    } else if (b.action === 'build' && b.id) {
      await requestVideo(b.id);
    } else if (b.action === 'shots' && b.id) {
      if (!startShots(b.id)) return badRequest('Already making the shots — give it a minute.');
    } else if ((b.action === 'rewrite' || b.action === 'swap') && b.id) {
      const id = b.id;
      if ((await readShots(id))?.shots.some((x) => x.clip)) return badRequest('This story already has video clips. Remove them first if you want to change the story.');
      if (b.action === 'swap') { await swapVersion(id); startShots(id); }
      else if (!(await startRewrite(id, () => { startShots(id); }))) return badRequest('Already writing a script — give it a minute.');
    } else if (b.action === 'draw-missing' && b.id) {
      const s = await getScript(b.id);
      if (!s) return badRequest('That script is gone.');
      if (!(await imageCreds())) return badRequest('Add the Cloudflare key in Settings → AI first.');
      await drawMissing(s, await readShots(b.id));
    } else if (b.action === 'clip' && b.id && b.shot) {
      const all = await saveClipChunk(b.id, b.shot, b.uid || '', Number(b.index) || 0, b.data || '', !!b.last);
      if (!b.last) return NextResponse.json({ ok: true });
      if (all) await requestVideo(b.id).catch(() => {}); // the last clip is in: the video builds itself
    } else if (b.action === 'clip-remove' && b.id && b.shot) {
      await removeClip(b.id, b.shot);
    } else if (b.action === 'sound' && b.id) {
      await setSound(b.id, b.sound);
    } else if (b.action === 'refresh') {
      const r = await refreshScripts();
      return NextResponse.json({ ...(await view()), refreshed: r });
    } else return badRequest('Unknown action.');
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
  return NextResponse.json(await view());
}
