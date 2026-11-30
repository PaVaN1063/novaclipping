import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { updateDb } from '@/lib/store';
import { purgeSources } from '@/lib/studio-engine';

export const dynamic = 'force-dynamic';

// Library → source videos: delete their copies from the VM (optionally with
// their clips), or remove already-deleted ones from the list.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as { action?: string; ids?: string[]; withClips?: boolean } | null;
  const ids = Array.isArray(b?.ids) ? b!.ids.map(String).slice(0, 200) : [];
  if (!ids.length) return badRequest('Pick at least one video.');
  if (b?.action === 'delete') {
    const r = await purgeSources(ids, !!b.withClips);
    return NextResponse.json({ ok: true, ...r });
  }
  if (b?.action === 'forget') {
    // Only removed / finished ones; their clips (if any are left) keep working.
    const n = await updateDb((d) => {
      const before = d.jobs.length;
      d.jobs = d.jobs.filter((j) => !(ids.includes(j.id) && j.purgedAt && j.status !== 'sending' && j.status !== 'clipping'));
      return before - d.jobs.length;
    });
    return NextResponse.json({ ok: true, removed: n });
  }
  return badRequest('Unknown action.');
}
