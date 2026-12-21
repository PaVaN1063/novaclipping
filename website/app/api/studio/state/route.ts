import { NextResponse } from 'next/server';
import { currentUser, unauthorized } from '@/lib/auth';
import { directLink } from '@/lib/links';
import { readDb } from '@/lib/store';
import { layoutStatus } from '@/lib/layout';
import { currentScore, storage } from '@/lib/studio-engine';
import { publishers } from '@/lib/publishers';
import { PLATFORM_IDS } from '@/lib/platforms';

export const dynamic = 'force-dynamic';

const REMIND_EVERY = 3 * 86_400_000;

// Everything the Studio page shows, without file locations or keys.
export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const db = await readDb();
  const s = await storage().catch(() => null);

  const library = await Promise.all(
    // lyric clips live on the Songs page
    db.library.filter((c) => !c.song).map(async (c) => ({
      id: c.id,
      projectId: c.projectId,
      jobId: c.jobId,
      title: c.title,
      description: c.description,
      hashtags: c.hashtags,
      size: c.size,
      duration: c.duration,
      viralScore: c.viralScore,
      currentScore: currentScore(c),
      status: c.status,
      statusAt: c.statusAt,
      createdAt: c.createdAt,
      scheduledFor: c.scheduledFor,
      postedAt: c.postedAt,
      postedTo: c.postedTo,
      autoPosted: c.autoPosted,
      watermarked: c.watermarked ?? null,
      layout: c.layout ?? null,
      layoutPhoto: c.layoutPhoto ?? null,
      layoutError: c.layoutError ?? null,
      layoutText: layoutStatus(db, c),
      narration: c.narration ?? null,
      safety: c.safety ? { status: c.safety.status, score: c.safety.score, verdict: c.safety.verdict, guidelines: c.safety.guidelines, copyright: c.safety.copyright, reasons: c.safety.reasons, source: c.safety.source, by: c.safety.by, override: !!c.safety.override } : null,
      autoPending: !!c.autoPending,
      montage: c.montage || null,
      story: c.story || null,
      confirmCode: c.confirmCode || null,
      preview: c.preview ? await directLink(`/api/library/${c.id}/preview`) : null,
      download: c.file ? await directLink(`/api/library/${c.id}/file`, 6 * 3600, 'wm=1') : null,
      original: c.file ? await directLink(`/api/library/${c.id}/file`) : null,
    }))
  );

  const posted = db.library.filter((c) => c.status === 'posted');
  const reminderDue =
    posted.length > 0 && (!db.studio.lastReminderAt || Date.now() - Date.parse(db.studio.lastReminderAt) > REMIND_EVERY);

  return NextResponse.json({
    ok: true,
    projects: db.projects,
    jobs: db.jobs,
    library,
    settings: { ...db.studio },
    connected: Object.fromEntries(PLATFORM_IDS.map((p) => [p, publishers[p].isConnected(db)])),
    gemini: !!db.secrets.gemini.apiKey,
    mail: !!(db.secrets.mail.user && db.secrets.mail.appPassword),
    storage: s ? { usedBytes: s.usedBytes, limitBytes: db.studio.storageLimitGb * 1024 ** 3, diskFree: s.diskFree, diskTotal: s.diskTotal } : null,
    reminder: reminderDue ? posted.map((c) => c.id) : [],
    campaigns: db.novaAi.campaigns.filter((c) => c.active).map((c) => ({ id: c.id, name: c.name })),
  });
}
