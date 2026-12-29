import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { directLink } from '@/lib/links';
import { readDb } from '@/lib/store';

export const dynamic = 'force-dynamic';

// Short-lived links to the small preview copies of a few clips: the pictures on Home and Schedule.
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const ids = (new URL(req.url).searchParams.get('ids') || '').split(',').filter((x) => /^[\w-]{1,40}$/.test(x));
  if (ids.length > 200) return badRequest('Too many clips at once.');
  const want = new Set(ids);
  const db = await readDb();
  const links = await Promise.all(
    db.library.filter((c) => want.has(c.id) && c.preview).map(async (c) => [c.id, await directLink(`/api/library/${c.id}/preview`)] as const)
  );
  return NextResponse.json({ ok: true, links: Object.fromEntries(links) });
}
