import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { isPlatform, type Platform } from '@/lib/platforms';
import { planView } from '@/lib/planner';
import { readDb, updateDb } from '@/lib/store';

export const dynamic = 'force-dynamic';

// The daily posting plan: hourly slots, the posting line and the backup clips.
export async function GET() {
  if (!(await currentUser())) return unauthorized();
  return NextResponse.json({ ok: true, ...planView(await readDb()) });
}

type Body = {
  action?: 'settings' | 'to-backup' | 'to-line' | 'hold' | 'first';
  id?: string;
  enabled?: boolean;
  platforms?: string[];
  startHour?: number;
  endHour?: number;
  backupMax?: number;
  backupPerDay?: number;
  backupGapHours?: number;
  minScore?: number;
};

const int = (v: unknown, lo: number, hi: number) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : null);

export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b?.action) return badRequest('Bad request.');

  const err = await updateDb((d): string | null => {
    const p = d.plan;
    if (b.action === 'settings') {
      if (typeof b.enabled === 'boolean') p.enabled = b.enabled;
      if (Array.isArray(b.platforms)) {
        const list = b.platforms.filter(isPlatform) as Platform[];
        if (!list.length) return 'Pick at least one platform.';
        p.platforms = list;
      }
      const s = b.startHour === undefined ? p.startHour : int(b.startHour, 0, 23);
      const e = b.endHour === undefined ? p.endHour : int(b.endHour, 0, 23);
      if (s === null || e === null || e < s) return 'The last hour must be after the first.';
      p.startHour = s; p.endHour = e;
      if (b.backupMax !== undefined) { const v = int(b.backupMax, 0, 60); if (v === null) return 'Backups: 0–60.'; p.backupMax = v; }
      if (b.backupPerDay !== undefined) { const v = int(b.backupPerDay, 0, 10); if (v === null) return 'Backups a day: 0–10.'; p.backupPerDay = v; }
      if (b.backupGapHours !== undefined) { const v = int(b.backupGapHours, 1, 12); if (v === null) return 'Backup gap: 1–12 hours.'; p.backupGapHours = v; }
      if (b.minScore !== undefined) { const v = int(b.minScore, 0, 100); if (v === null) return 'Score: 0–100.'; p.minScore = v; }
      return null;
    }
    const c = d.library.find((x) => x.id === b.id);
    if (!c || c.status !== 'ready' || !c.line) return 'That clip is not in the line any more.';
    const iso = new Date().toISOString();
    switch (b.action) {
      case 'to-backup': c.line = 'backup'; c.lineAt = iso; return null;
      case 'to-line': c.line = 'normal'; c.lineAt = iso; return null;
      case 'first': c.line = 'normal'; c.lineAt = '0000'; return null; // sorts before everything: goes out next hour
      case 'hold': c.line = null; c.status = 'on_hold'; c.statusAt = iso; return null;
      default: return 'Unknown action.';
    }
  });
  return err ? badRequest(err) : NextResponse.json({ ok: true });
}
