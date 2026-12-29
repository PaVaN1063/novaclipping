import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { newId, updateDb, type Upload } from '@/lib/store';

// Register a video before its bytes are sent to /api/uploads/[id]/file.
export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const body = (await req.json().catch(() => null)) as { fileName?: string; size?: number } | null;
  if (!body?.fileName) return badRequest('Missing file name.');

  const up: Upload = {
    id: newId(),
    fileName: String(body.fileName).slice(0, 200),
    size: Number(body.size) || 0,
    storedAs: null,
    ai: null,
    createdAt: new Date().toISOString(),
  };
  await updateDb((d) => {
    d.uploads.push(up);
  });
  return NextResponse.json({ ok: true, id: up.id });
}
