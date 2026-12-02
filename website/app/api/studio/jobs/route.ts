import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { NARRATION_STYLES, newId, readDb, updateDb, type NarrationStyle, type Permit, type StudioJob } from '@/lib/store';
import { MAX_CLIPS, youtubeLength } from '@/lib/estimate';

// Start clipping a video link or an uploaded video in a project.
export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const body = (await req.json().catch(() => null)) as { projectId?: string; url?: string; uploadId?: string; targetClips?: number | null; sourceSeconds?: number | null; rights?: string | null; narration?: string | null } | null;
  const db = await readDb();
  const project = db.projects.find((p) => p.id === body?.projectId);
  if (!project) return badRequest('Pick a project first.');
  if (!db.secrets.gemini.apiKey) return badRequest('Add your Gemini key in Settings first.');

  let source: StudioJob['source'];
  const url = (body?.url || '').trim();
  if (url) {
    if (!/^https?:\/\/\S+$/.test(url) || url.length > 500) return badRequest('That link doesn’t look right.');
    source = { kind: 'url', url };
  } else {
    const up = db.uploads.find((u) => u.id === body?.uploadId);
    if (!up?.storedAs) return badRequest('Upload the video first.');
    source = { kind: 'file', uploadId: up.id, fileName: up.fileName };
  }

  // How many clips: a number 1–30, or null for Auto (the engine picks 3–6).
  const n = Number(body?.targetClips);
  const targetClips = Number.isInteger(n) && n >= 1 && n <= MAX_CLIPS ? n : null;
  let sourceSeconds = Number(body?.sourceSeconds) > 0 ? Math.round(Number(body?.sourceSeconds)) : null;
  let sourceTitle: string | null = null;
  if (source.kind === 'url') {
    const yt = await youtubeLength(source.url);
    if (yt) { sourceSeconds = sourceSeconds || yt.seconds; sourceTitle = yt.title || null; }
  }

  // Footage rights: your own recording, or a clipping campaign you joined.
  let permit: Permit | null = null;
  if (body?.rights === 'own') permit = { kind: 'own', label: 'your own recording' };
  else if (body?.rights?.startsWith('campaign:')) {
    const camp = db.novaAi.campaigns.find((c) => c.id === body.rights!.slice(9));
    if (camp) permit = { kind: 'campaign', label: camp.name, campaignId: camp.id };
  }

  const job: StudioJob = {
    id: newId(), projectId: project.id, source, studioJobId: null, status: 'waiting', progress: 0,
    stage: 'Waiting to start', error: null, clipCount: 0, createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
    targetClips, sourceSeconds, sourceTitle, permit,
    // AI narrator style for this video's clips ("none" = never; empty = the Settings default)
    narrationStyle: NARRATION_STYLES.includes(body?.narration as NarrationStyle) ? (body!.narration as NarrationStyle) : null,
  };
  await updateDb((d) => { d.jobs.push(job); d.studio.clipsPerVideo = targetClips; });

  // Tell the page if it has to wait for another project.
  const busy = db.jobs.filter((j) => j.status === 'sending' || j.status === 'clipping');
  const waitingFor = busy.length >= db.studio.maxParallel
    ? db.projects.find((p) => p.id === busy[0].projectId)?.name || 'another project'
    : null;
  return NextResponse.json({ ok: true, job, waitingFor, storageFull: db.studio.storageFull });
}
