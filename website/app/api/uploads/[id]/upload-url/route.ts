import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { signPath } from '@/lib/hmac';
import { ENGINE_SECRET, PUBLIC_ENGINE_URL, ROLE } from '@/lib/role';
import { readDb } from '@/lib/store';

export const dynamic = 'force-dynamic';

// Where the browser sends this upload's video: straight to the engine with a
// signed link that works for one hour and only for this upload.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await params;
  if (!/^[A-Za-z0-9]+$/.test(id)) return badRequest('Bad id.');
  const db = await readDb();
  if (!db.uploads.find((u) => u.id === id)) return badRequest('Upload not found.', 404);

  const path = `/api/uploads/${id}/file`;
  if (ROLE !== 'engine' || !PUBLIC_ENGINE_URL || !ENGINE_SECRET) return NextResponse.json({ ok: true, url: path });
  const t = await signPath(ENGINE_SECRET, path, 3600);
  return NextResponse.json({ ok: true, url: `${PUBLIC_ENGINE_URL}${path}?t=${encodeURIComponent(t)}` });
}
