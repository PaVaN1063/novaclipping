import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { clipOneNow, scanDrive } from '@/lib/drive';
import { parseKey, testKey } from '@/lib/gdrive';
import { readDb, updateDb } from '@/lib/store';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// Google Drive status. The key itself never leaves the VM; only the robot's email is shown.
export async function GET() {
  if (!(await currentUser())) return unauthorized();
  const db = await readDb();
  const s = db.secrets.drive;
  const dr = db.drive;
  return NextResponse.json({
    ok: true,
    set: !!(s.clientEmail && s.privateKey),
    email: s.clientEmail,
    savedAt: s.savedAt,
    enabled: dr.enabled,
    channels: dr.channels,
    found: !!dr.rootId,
    lastScanAt: dr.lastScanAt,
    lastError: dr.lastError,
    lastRunDay: dr.lastRunDay,
    pickHour: dr.pickHour ?? 0,
    sources: dr.sources.map(({ key, channel, category, owner, raw, clipped, failed }) => ({ key, channel, category, owner, raw, clipped, failed })),
    files: dr.files.slice(0, 15).map(({ name, sourceKey, state, tries, error, at, size, got, jobId }) => ({ name, sourceKey, state, tries, error, at, size, got: got || 0, jobId })),
    busy: !!(globalThis as { __driveBusy?: boolean }).__driveBusy,
  });
}

type Body = { action?: 'save' | 'remove' | 'scan' | 'clip-now' | 'settings'; key?: string; enabled?: boolean; pickHour?: number };

export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  try {
    switch (b?.action) {
      case 'save': {
        if (!b.key || b.key.length > 20_000) return badRequest('Paste the whole .json key file.');
        const k = parseKey(b.key);
        const { root } = await testKey(k);
        await updateDb((d) => {
          d.secrets.drive = { clientEmail: k.clientEmail, privateKey: k.privateKey, projectId: k.projectId, savedAt: new Date().toISOString() };
          d.drive.lastScanAt = null; // read the folders on the next tick
        });
        return NextResponse.json({
          ok: true,
          message: root
            ? 'Saved. Nova can see your “Nova Clipping” folder and is reading it now.'
            : `Saved, but Nova can’t see a folder named “Nova Clipping” yet. Share it with ${k.clientEmail} as Editor.`,
        });
      }
      case 'remove':
        await updateDb((d) => { d.secrets.drive = { clientEmail: null, privateKey: null, projectId: null, savedAt: null }; d.drive.rootId = null; d.drive.sources = []; });
        return NextResponse.json({ ok: true, message: 'Removed.' });
      case 'scan': {
        const s = await scanDrive();
        return NextResponse.json({ ok: true, message: `Found ${s.length} folder${s.length === 1 ? '' : 's'} with Raw videos.` });
      }
      case 'clip-now':
        return NextResponse.json({ ok: true, message: await clipOneNow() });
      case 'settings':
        if (typeof b.enabled === 'boolean') await updateDb((d) => { d.drive.enabled = b.enabled!; });
        if (b.pickHour !== undefined) {
          if (!Number.isInteger(b.pickHour) || b.pickHour < 0 || b.pickHour > 23) return badRequest('Pick an hour.');
          await updateDb((d) => { d.drive.pickHour = b.pickHour!; });
        }
        return NextResponse.json({ ok: true, message: 'Saved.' });
      default:
        return badRequest('Unknown action.');
    }
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : String(e));
  }
}
