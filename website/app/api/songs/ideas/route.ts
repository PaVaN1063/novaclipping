import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { findSongIdeas, ideasCfg, LANGUAGE_CODES } from '@/lib/song-ideas';
import { readDb, updateDb } from '@/lib/store';

export const dynamic = 'force-dynamic';

// Songs page: Nova's song suggestions (free to reuse) and their settings.
export async function GET() {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const db = await readDb();
  const cfg = ideasCfg(db.songIdeasCfg);
  return NextResponse.json({
    ok: true,
    ideas: (db.songIdeas || []).filter((x) => x.status !== 'dismissed'),
    cfg: { languages: cfg.languages, perDay: cfg.perDay, lastRunAt: cfg.lastRunAt, lastError: cfg.lastError, lastDay: cfg.lastDay },
    youtube: !!db.secrets.youtube.refreshToken,
  });
}

type Body = { action?: 'find' | 'status' | 'settings'; id?: string; status?: 'new' | 'got' | 'dismissed'; languages?: { code?: string; name?: string }[]; perDay?: number };

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.user === 'studio') return unauthorized();
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b?.action) return badRequest('Bad request.');
  if (b.action === 'find') {
    try {
      const r = await findSongIdeas();
      return NextResponse.json({ ok: true, added: r.added });
    } catch (e) {
      return badRequest(e instanceof Error ? e.message : String(e));
    }
  }
  if (b.action === 'status') {
    if (!b.id || !['new', 'got', 'dismissed'].includes(b.status || '')) return badRequest('Bad request.');
    let hit = false;
    await updateDb((d) => { const x = (d.songIdeas || []).find((y) => y.id === b.id); if (x) { x.status = b.status!; hit = true; } });
    return hit ? NextResponse.json({ ok: true }) : badRequest('Suggestion not found.');
  }
  if (b.action === 'settings') {
    let langs: { code: string; name: string }[] | null = null;
    if (Array.isArray(b.languages)) {
      langs = [];
      for (const l of b.languages.slice(0, 8)) {
        const name = String(l.name || '').replace(/\s+/g, ' ').trim().slice(0, 30);
        const code = String(l.code || LANGUAGE_CODES[name.toLowerCase()] || '').toLowerCase().replace(/[^a-z-]/g, '').slice(0, 8);
        if (!name || !code) return badRequest(`Nova doesn't know the language code for “${name || '?'}”.`);
        if (!langs.some((x) => x.code === code)) langs.push({ code, name: name[0].toUpperCase() + name.slice(1) });
      }
      if (!langs.length) return badRequest('Keep at least one language.');
    }
    if (b.perDay !== undefined && !(Number.isInteger(b.perDay) && b.perDay >= 1 && b.perDay <= 20)) return badRequest('Songs a day: 1–20.');
    await updateDb((d) => {
      const c = ideasCfg(d.songIdeasCfg);
      d.songIdeasCfg = { ...c, ...(langs ? { languages: langs } : {}), ...(b.perDay !== undefined ? { perDay: b.perDay } : {}) };
    });
    return NextResponse.json({ ok: true });
  }
  return badRequest('Unknown action.');
}
