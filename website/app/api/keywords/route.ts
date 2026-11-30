import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { newId, readDb, updateDb, type Keyword, type KeywordCategory } from '@/lib/store';

export const dynamic = 'force-dynamic';

const CATS: KeywordCategory[] = ['games', 'movies', 'other'];
const clean = (t: unknown, max: number) => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// Keywords (games, movies, other topics) the ideas agent researches.
export async function GET() {
  if (!(await currentUser())) return unauthorized();
  const db = await readDb();
  return NextResponse.json({ ok: true, keywords: db.keywords });
}

export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const b = (await req.json().catch(() => null)) as
    | { action?: string; id?: string; category?: string; name?: string; terms?: string; story?: boolean; active?: boolean }
    | null;
  if (!b) return badRequest('Bad request.');

  if (b.action === 'add') {
    const name = clean(b.name, 80);
    if (!name) return badRequest('Type a name first.');
    const category = CATS.includes(b.category as KeywordCategory) ? (b.category as KeywordCategory) : 'games';
    const db = await readDb();
    if (db.keywords.some((k) => k.category === category && k.name.toLowerCase() === name.toLowerCase())) return badRequest(`“${name}” is already in the list.`);
    if (db.keywords.length >= 100) return badRequest('That’s 100 keywords already — remove some first.');
    const kw: Keyword = { id: newId(), category, name, terms: clean(b.terms, 200), story: !!b.story, active: b.active !== false, createdAt: new Date().toISOString() };
    await updateDb((d) => { d.keywords = [...d.keywords, kw]; });
    return NextResponse.json({ ok: true, keyword: kw });
  }

  if (b.action === 'update') {
    let found = false;
    let dup = false;
    await updateDb((d) => {
      const k = d.keywords.find((x) => x.id === b.id);
      if (!k) return;
      found = true;
      if (typeof b.name === 'string') {
        const name = clean(b.name, 80);
        if (name && d.keywords.some((x) => x.id !== k.id && x.category === k.category && x.name.toLowerCase() === name.toLowerCase())) { dup = true; return; }
        if (name) k.name = name;
      }
      if (typeof b.terms === 'string') k.terms = clean(b.terms, 200);
      if (typeof b.story === 'boolean') k.story = b.story;
      if (typeof b.active === 'boolean') k.active = b.active;
      d.keywords = [...d.keywords]; // saves the (possibly default) list
    });
    if (dup) return badRequest('That name is already in the list.');
    return found ? NextResponse.json({ ok: true }) : badRequest('Not found.');
  }

  if (b.action === 'delete') {
    await updateDb((d) => { d.keywords = d.keywords.filter((k) => k.id !== b.id); });
    return NextResponse.json({ ok: true });
  }

  return badRequest('Unknown action.');
}
