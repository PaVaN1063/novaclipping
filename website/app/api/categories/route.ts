import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { addCategory, categoriesView, dismissCategory, startCategories } from '@/lib/categories';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  return NextResponse.json({ ok: true, ...(await categoriesView()) });
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as { action?: string; id?: string } | null;
  if (!b) return badRequest('Bad request.');
  try {
    if (b.action === 'run') { if (!startCategories()) return badRequest('Already thinking of categories — give it a minute.'); }
    else if (b.action === 'add' && b.id) await addCategory(b.id);
    else if (b.action === 'dismiss' && b.id) await dismissCategory(b.id);
    else return badRequest('Unknown action.');
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
  return NextResponse.json({ ok: true, ...(await categoriesView()) });
}
