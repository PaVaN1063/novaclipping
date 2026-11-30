import { promises as fs } from 'fs';
import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { OVERLAY_POSITIONS, overlayPath, saveOverlay, type OverlayPos } from '@/lib/overlay';
import { readDb, updateDb } from '@/lib/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const MAX = 8 * 1024 * 1024;

async function campaign(req: Request) {
  const id = new URL(req.url).searchParams.get('id') || '';
  return (await readDb()).novaAi.campaigns.find((c) => c.id === id) || null;
}

// The campaign's overlay image, to show on its card.
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const c = await campaign(req);
  if (!c?.overlayAt) return NextResponse.json({ ok: false, error: 'No overlay.' }, { status: 404 });
  const data = await fs.readFile(overlayPath(c)).catch(() => null);
  if (!data) return NextResponse.json({ ok: false, error: 'No overlay.' }, { status: 404 });
  return new NextResponse(new Uint8Array(data), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=60' } });
}

// Upload (body = the image file) or change where it sits: ?id=…&pos=top&size=80
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const c = await campaign(req);
  if (!c) return badRequest('Campaign not found.');
  const q = new URL(req.url).searchParams;
  const pos = q.get('pos') as OverlayPos | null;
  const size = Number(q.get('size'));
  const body = new Uint8Array(await req.arrayBuffer());
  if (body.length > MAX) return badRequest('That image is over 8 MB.');
  try {
    if (body.length) await saveOverlay(c.id, body);
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
  if (!body.length && !c.overlayAt) return badRequest('Choose an image first.');
  await updateDb((d) => {
    const x = d.novaAi.campaigns.find((y) => y.id === c.id);
    if (!x) return;
    if (body.length) x.overlayAt = new Date().toISOString();
    if (pos && OVERLAY_POSITIONS.includes(pos)) x.overlayPos = pos;
    else if (!x.overlayPos) x.overlayPos = 'full';
    if (size >= 10 && size <= 100) x.overlaySize = Math.round(size);
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const c = await campaign(req);
  if (!c) return badRequest('Campaign not found.');
  await fs.unlink(overlayPath(c)).catch(() => {});
  await updateDb((d) => { const x = d.novaAi.campaigns.find((y) => y.id === c.id); if (x) x.overlayAt = null; });
  return NextResponse.json({ ok: true });
}
