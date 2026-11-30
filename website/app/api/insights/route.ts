import { NextResponse } from 'next/server';
import { currentUser, unauthorized } from '@/lib/auth';
import { getInsights } from '@/lib/insights';

export const dynamic = 'force-dynamic';

// Dashboard numbers from Nova, YouTube and Instagram (cached 10 minutes; ?fresh=1 to refresh).
export async function GET(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const fresh = new URL(req.url).searchParams.get('fresh') === '1';
  return NextResponse.json({ ok: true, ...(await getInsights(fresh)) });
}
