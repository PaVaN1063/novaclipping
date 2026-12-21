import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { isPlatform, type Platform } from '@/lib/platforms';
import { planView } from '@/lib/planner';
import { readDb, updateDb } from '@/lib/store';

export const dynamic = 'force-dynamic';

// The daily posting plan: best-time posts (stories, montages, lyric clips) on YouTube + Instagram.
export async function GET() {
  if (!(await currentUser())) return unauthorized();
  return NextResponse.json({ ok: true, ...planView(await readDb()) });
}

type Body = { action?: 'settings' | 'hold'; id?: string; enabled?: boolean; platforms?: string[]; postsPerDay?: number; storyDays?: number[] };

export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b?.action) return badRequest('Bad request.');
  const err = await updateDb((d): string | null => {
    const p = d.plan;
    if (b.action === 'settings') {
      if (typeof b.enabled === 'boolean') p.enabled = b.enabled;
      if (Array.isArray(b.platforms)) {
        const list = b.platforms.filter(isPlatform) as Platform[];
        if (!list.length) return 'Pick at least one platform.';
        p.platforms = list;
      }
      if (b.postsPerDay !== undefined) {
        if (!Number.isInteger(b.postsPerDay) || b.postsPerDay < 1 || b.postsPerDay > 4) return 'Posts a day: 1–4.';
        p.postsPerDay = b.postsPerDay;
      }
      if (Array.isArray(b.storyDays)) {
        const days = Array.from(new Set(b.storyDays.filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))).sort();
        p.storyDays = days;
      }
      return null;
    }
    if (b.action === 'hold') {
      const c = d.library.find((x) => x.id === b.id);
      if (!c || c.status !== 'ready') return 'That video is not waiting in the plan any more.';
      c.status = 'on_hold'; c.statusAt = new Date().toISOString();
      return null;
    }
    return 'Unknown action.';
  });
  return err ? badRequest(err) : NextResponse.json({ ok: true });
}
