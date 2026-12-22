import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { checkCreds, imageCreds, removeCreds, saveCreds } from '@/lib/image-ai';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Cloudflare key for AI pictures. Saved on the VM only; the page learns only whether it is set and works.
export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const c = await imageCreds();
  return NextResponse.json(c ? { ok: true, set: true, savedAt: c.savedAt, ...(await checkCreds(c)) } : { ok: true, set: false });
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as { account?: string; token?: string; remove?: boolean } | null;
  if (!b) return badRequest('Bad request.');
  if (b.remove) { await removeCreds(); return NextResponse.json({ ok: true }); }
  const account = String(b.account || '').trim();
  const token = String(b.token || '').trim();
  if (!/^[a-f0-9]{32}$/i.test(account)) return badRequest('The Account ID is 32 letters and numbers.');
  if (!/^[A-Za-z0-9_-]{30,200}$/.test(token)) return badRequest('That does not look like an API token.');
  const c = await checkCreds({ account, token });
  if (c.valid === false) return badRequest(c.reason || 'Cloudflare did not accept this key.');
  await saveCreds(account, token);
  return NextResponse.json({ ok: true, ...c });
}
