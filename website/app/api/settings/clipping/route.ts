import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { defaultSeries, updateDb } from '@/lib/store';

// Clipping switches (Settings → Clipping): Studio, Songs and Clean Cuts can each be turned off.
// Off = nothing new is taken or started; what is already running finishes.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as { studio?: boolean; songs?: boolean; clean?: boolean } | null;
  if (!b) return badRequest('Bad request.');
  await updateDb((d) => {
    d.pauses = { ...(d.pauses || {}) };
    if (typeof b.studio === 'boolean') d.pauses.studio = !b.studio;
    if (typeof b.songs === 'boolean') d.pauses.songs = !b.songs;
    if (typeof b.clean === 'boolean') { d.series ||= defaultSeries(); d.series.clipping = b.clean; }
  });
  return NextResponse.json({ ok: true });
}
