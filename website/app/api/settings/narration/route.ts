import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { STYLE_INFO, VOICES, voiceId } from '@/lib/narrate';
import { NARRATION_STYLES, readDb, updateDb, type NarrationStyle } from '@/lib/store';

export const dynamic = 'force-dynamic';

// The AI narrator's settings + what it did lately.
export async function GET() {
  if (!(await currentUser())) return unauthorized();
  const db = await readDb();
  const recent = db.library
    .filter((c) => c.narration && c.narration !== 'skipped')
    .sort((a, b) => (b.narrationAt || b.createdAt).localeCompare(a.narrationAt || a.createdAt))
    .slice(0, 10)
    .map((c) => ({ id: c.id, title: c.title, state: c.narration, style: c.narrationUsed || c.narrationStyle || null, script: c.narrationScript || null, tries: c.narrationTries || 0 }));
  return NextResponse.json({
    ok: true,
    settings: { ...db.narration, voice: voiceId(db.narration.voice) },
    gemini: !!db.secrets.gemini.apiKey,
    styles: NARRATION_STYLES.map((id) => ({ id, label: STYLE_INFO[id].label, about: STYLE_INFO[id].about || STYLE_INFO[id].write })),
    voices: VOICES,
    recent,
  });
}

export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const b = (await req.json().catch(() => null)) as { when?: string; style?: string; voice?: string; gameVolume?: number; captions?: boolean } | null;
  if (!b) return badRequest('Bad request.');
  if (b.when && !['silent', 'always', 'off'].includes(b.when)) return badRequest('Unknown option.');
  if (b.style && !NARRATION_STYLES.includes(b.style as NarrationStyle)) return badRequest('Unknown style.');
  if (b.voice && !VOICES.some((v) => v.id === b.voice)) return badRequest('Unknown voice.');
  if (b.gameVolume !== undefined && !(b.gameVolume >= 0 && b.gameVolume <= 1)) return badRequest('Game volume: 0–100%.');
  await updateDb((d) => {
    const n = d.narration;
    if (b.when) n.when = b.when as typeof n.when;
    if (b.style) n.style = b.style as NarrationStyle;
    if (b.voice) n.voice = b.voice;
    if (b.gameVolume !== undefined) n.gameVolume = b.gameVolume;
    if (typeof b.captions === 'boolean') n.captions = b.captions;
  });
  return NextResponse.json({ ok: true });
}
