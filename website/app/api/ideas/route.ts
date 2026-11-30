import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { readDb, updateDb } from '@/lib/store';
import { ideasStatus, mailIdeas, startManualRun } from '@/lib/ideas';

export const dynamic = 'force-dynamic';

// Content ideas: past runs, the agent's settings, and whether a run is going on.
export async function GET() {
  if (!(await currentUser())) return unauthorized();
  const db = await readDb();
  return NextResponse.json({ ok: true, runs: db.ideas.slice(0, 20), agent: db.agent, youtube: db.connections.youtube.connected, ...ideasStatus() });
}

export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const b = (await req.json().catch(() => null)) as { action?: string; id?: string; niche?: string; region?: string; morning?: boolean; evening?: boolean } | null;
  if (!b) return badRequest('Bad request.');
  if (b.action === 'run') {
    const db = await readDb();
    if (!db.connections.youtube.connected) return badRequest('Connect YouTube in Settings first — ideas use YouTube’s trending data.');
    return startManualRun() ? NextResponse.json({ ok: true }) : badRequest('Already finding ideas — give it a minute.');
  }
  if (b.action === 'mail') {
    const run = (await readDb()).ideas.find((r) => r.id === b.id);
    if (!run) return badRequest('Not found.');
    try { await mailIdeas(run); } catch (e) { return badRequest(e instanceof Error ? e.message : 'Could not send.'); }
    return NextResponse.json({ ok: true });
  }
  if (b.action === 'settings') {
    await updateDb((d) => {
      if (typeof b.niche === 'string' && b.niche.trim()) d.agent.niche = b.niche.trim().slice(0, 300);
      if (typeof b.region === 'string' && /^[A-Z]{2}$/.test(b.region)) d.agent.region = b.region;
      if (typeof b.morning === 'boolean') d.agent.morning = b.morning;
      if (typeof b.evening === 'boolean') d.agent.evening = b.evening;
    });
    return NextResponse.json({ ok: true });
  }
  return badRequest('Unknown action.');
}
