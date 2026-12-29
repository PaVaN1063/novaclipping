import path from 'path';
import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { aiReady, analyzeClip } from '@/lib/ai';
import { STORAGE_DIR, emptyAi, readDb, updateDb } from '@/lib/store';

export const runtime = 'nodejs';
export const maxDuration = 300;

// Gemini watches the uploaded video and writes titles, description and hashtags.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return unauthorized();
  const { id } = await params;

  const db = await readDb();
  if (!aiReady(db)) return badRequest('Add your Gemini API key in Settings first.');
  const up = db.uploads.find((u) => u.id === id);
  if (!up) return badRequest('Upload not found.', 404);
  if (!up.storedAs) return badRequest('The video is still uploading.');

  try {
    const out = await analyzeClip(db, {
      filePath: path.join(STORAGE_DIR, up.storedAs),
      fileName: up.fileName,
      channel: db.connections.youtube.account || '@theclipdose.official',
    });
    await updateDb((d) => {
      const u = d.uploads.find((x) => x.id === id);
      if (u) u.ai = { ...emptyAi('done'), ...out, updatedAt: new Date().toISOString() };
    });
    return NextResponse.json({ ok: true, ai: out });
  } catch (e) {
    return badRequest(e instanceof Error ? e.message : 'The AI could not read this video.', 502);
  }
}
