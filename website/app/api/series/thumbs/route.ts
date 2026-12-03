import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { readDb } from '@/lib/store';
import { AUTO_APPROVE_HOURS, decide, saveBase, thumbsState } from '@/lib/thumbs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Clean Cuts thumbnails: each show's base picture, the sample, and Approve / Try again / Reject.
export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  return NextResponse.json({ ok: true, autoHours: AUTO_APPROVE_HOURS, thumbs: await thumbsState(await readDb()) });
}

type Body = { action?: 'upload' | 'approve' | 'retry' | 'reject'; showId?: string; image?: string };

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b?.showId) return badRequest('Pick a show.');
  try {
    if (b.action === 'upload') await saveBase(b.showId, b.image || '');
    else if (b.action === 'approve' || b.action === 'retry' || b.action === 'reject') await decide(b.showId, b.action);
    else return badRequest('Unknown action.');
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
  return NextResponse.json({ ok: true });
}
