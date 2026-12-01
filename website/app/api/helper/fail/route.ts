import { NextResponse } from 'next/server';
import { helperAuth, helperFailed } from '@/lib/helper';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  if (!(await helperAuth(req))) return NextResponse.json({ ok: false, error: 'Helper key not valid.' }, { status: 401 });
  const b = (await req.json().catch(() => null)) as { job?: string; error?: string } | null;
  if (!b?.job || !/^[A-Za-z0-9]+$/.test(b.job)) return NextResponse.json({ ok: false, error: 'Bad job.' }, { status: 400 });
  await helperFailed(b.job, String(b.error || 'Download failed on your PC.'));
  return NextResponse.json({ ok: true });
}
