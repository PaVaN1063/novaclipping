import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { readDb, updateDb } from '@/lib/store';
import { testTwitch } from '@/lib/twitch';

export const dynamic = 'force-dynamic';

// Twitch app keys: kept on the VM only. The page only learns whether they're set.
export async function GET() {
  if (!(await currentUser())) return unauthorized();
  const t = (await readDb()).secrets.twitch;
  if (!t.clientId || !t.clientSecret) return NextResponse.json({ ok: true, set: false });
  try {
    await testTwitch(t.clientId, t.clientSecret);
    return NextResponse.json({ ok: true, set: true, valid: true, savedAt: t.savedAt });
  } catch (e) {
    return NextResponse.json({ ok: true, set: true, valid: false, reason: e instanceof Error ? e.message : String(e), savedAt: t.savedAt });
  }
}

export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const b = (await req.json().catch(() => null)) as { clientId?: string; clientSecret?: string; remove?: boolean } | null;
  if (!b) return badRequest('Bad request.');
  if (b.remove) {
    await updateDb((d) => { d.secrets.twitch = { clientId: null, clientSecret: null, savedAt: null }; });
    return NextResponse.json({ ok: true });
  }
  const clientId = String(b.clientId || '').trim();
  const clientSecret = String(b.clientSecret || '').trim();
  if (!/^[a-z0-9]{20,40}$/i.test(clientId) || !/^[a-z0-9]{20,40}$/i.test(clientSecret)) return badRequest('Paste the Client ID and the Client Secret from your Twitch app.');
  try {
    await testTwitch(clientId, clientSecret);
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
  await updateDb((d) => { d.secrets.twitch = { clientId, clientSecret, savedAt: new Date().toISOString() }; });
  return NextResponse.json({ ok: true });
}
