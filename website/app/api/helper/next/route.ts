import { NextResponse } from 'next/server';
import { helperAuth, nextForHelper } from '@/lib/helper';

export const dynamic = 'force-dynamic';

// Your PC helper asks: is there a YouTube video the VM was blocked from?
export async function GET(req: Request) {
  if (!(await helperAuth(req))) return NextResponse.json({ ok: false, error: 'Helper key not valid.' }, { status: 401 });
  return NextResponse.json({ ok: true, job: await nextForHelper() });
}
