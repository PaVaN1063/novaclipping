import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { voiceSample } from '@/lib/narrate';
import { NARRATION_STYLES, type NarrationStyle } from '@/lib/store';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// "Test voice": a few seconds of the voice reading a line in the chosen style.
export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const b = (await req.json().catch(() => null)) as { voice?: string; style?: string } | null;
  const style = (NARRATION_STYLES.includes(b?.style as NarrationStyle) ? b!.style : 'auto') as NarrationStyle;
  try {
    const mp3 = await voiceSample(String(b?.voice || ''), style);
    return NextResponse.json({ ok: true, audio: `data:audio/mpeg;base64,${mp3.toString('base64')}` });
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
}
