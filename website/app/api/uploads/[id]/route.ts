import { promises as fs } from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';
import { currentUser, unauthorized } from '@/lib/auth';
import { STORAGE_DIR, updateDb } from '@/lib/store';

// Remove a video you took out of the batch before sending it.
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await params;
  const file = await updateDb((d) => {
    const up = d.uploads.find((u) => u.id === id);
    d.uploads = d.uploads.filter((u) => u.id !== id);
    const usedByClip = up?.storedAs && d.clips.some((c) => c.storedAs === up.storedAs);
    return usedByClip ? null : up?.storedAs ?? null;
  });
  if (file) await fs.unlink(path.join(STORAGE_DIR, file)).catch(() => {});
  return NextResponse.json({ ok: true });
}
