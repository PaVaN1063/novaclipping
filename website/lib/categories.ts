// Nova AI → New categories: once a day the AI suggests new kinds of videos to make — not only gaming clips
// and not only YouTube — based on what is trending across YouTube right now and what Nova Clipping can make
// (faceless animated stories, montages, lyric/song clips, clips of your own recordings).
// "Add to Topics" makes it a Nova AI topic; "Not for me" keeps it out of later suggestions.
// Stored on the VM (storage/clips/categories.json). Suggestions only.
import { promises as fs } from 'fs';
import path from 'path';
import { askJson } from './llm';
import { accessToken } from './youtube';
import { newId, readDb, STORAGE_DIR, updateDb } from './store';

export type Category = { id: string; emoji: string; name: string; why: string; formats: string[]; make: string; examples: string[]; score: number; added: boolean };
export type CategoryRun = { id: string; createdAt: string; day: string; by: string | null; ideas: Category[] };
type File = { runs: CategoryRun[]; dismissed: string[] };

const FILE = path.join(STORAGE_DIR, 'categories.json');
const DAILY_FROM = 9; // India time
type G = { __novaCatBusy?: boolean; __novaCatTriedAt?: number; __novaCatError?: string | null };
const g = globalThis as unknown as G;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const istDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
const istHour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));

async function read(): Promise<File> {
  const j = JSON.parse(await fs.readFile(FILE, 'utf8').catch(() => '{}')) as Partial<File>;
  return { runs: Array.isArray(j.runs) ? j.runs : [], dismissed: Array.isArray(j.dismissed) ? j.dismissed : [] };
}
async function write(f: File) {
  await fs.mkdir(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ runs: f.runs.slice(0, 15), dismissed: f.dismissed.slice(-200) }, null, 1));
  await fs.rename(tmp, FILE);
}

export async function categoriesView() {
  const f = await read();
  return { runs: f.runs, running: !!g.__novaCatBusy, error: g.__novaCatError || null };
}

/** What is trending on YouTube in every category right now (titles only, 1 unit per region). */
async function trendingTitles(): Promise<string[]> {
  const db = await readDb();
  if (!db.connections.youtube.connected) return [];
  const token = await accessToken().catch(() => null);
  if (!token) return [];
  const out: string[] = [];
  for (const region of ['IN', 'US']) {
    try {
      const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet&chart=mostPopular&regionCode=${region}&maxResults=30`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) continue;
      const j = (await r.json()) as { items?: { snippet?: { title?: string; channelTitle?: string } }[] };
      out.push(...(j.items || []).map((v) => `${v.snippet?.title} — ${v.snippet?.channelTitle}`));
    } catch {}
  }
  return out.slice(0, 50);
}

const schema = {
  type: 'OBJECT',
  properties: {
    ideas: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          emoji: { type: 'STRING' }, name: { type: 'STRING' }, why: { type: 'STRING' },
          formats: { type: 'ARRAY', items: { type: 'STRING' } }, make: { type: 'STRING' },
          examples: { type: 'ARRAY', items: { type: 'STRING' } }, score: { type: 'INTEGER' },
        },
        required: ['emoji', 'name', 'why', 'formats', 'make', 'examples', 'score'],
      },
    },
  },
  required: ['ideas'],
};

export async function suggestCategories(): Promise<CategoryRun> {
  const db = await readDb();
  const f = await read();
  const topics = db.keywords.filter((k) => k.active).map((k) => k.name);
  const before = Array.from(new Set(f.runs.flatMap((r) => r.ideas.map((i) => i.name)))).slice(0, 60);
  const trend = await trendingTitles();
  const prompt = `You are the growth strategist for a small creator brand that posts Shorts / Reels every day on YouTube and Instagram.
What the brand can make with its own tools:
- faceless animated story episodes (3D cartoon characters, voice-over, a twist ending)
- montages of its own gameplay recordings with music
- lyric / song clips (licensed or free-to-use songs)
- clips cut from long videos (own recordings, Creative Commons, approved creators)
- AI images and short AI video shots, voice-over narration
Topics it already covers: ${topics.join(', ') || 'gaming'}

What is trending on YouTube right now (India + US, all categories):
${trend.length ? trend.map((t) => `- ${t}`).join('\n') : '(not available — use what you know is growing on Shorts/Reels)'}

Suggest 6 NEW content categories (niches) it could start — NOT gaming clips and NOT the topics above. Think wide: stories, facts, motivation, comedy, kids, food, tech, money, history, mystery, relationships, ASMR, satisfying, AI, travel, sports moments, etc. Everything must be legal to make (no re-uploading movies or TV, no real people defamed).
${before.length ? `Do not repeat these earlier suggestions: ${before.join(', ')}\n` : ''}${f.dismissed.length ? `The creator said "not for me" to: ${f.dismissed.slice(-40).join(', ')}\n` : ''}
For each:
- emoji: one emoji
- name: the category in 2–5 words
- why: one sentence on why it can get views now (point at the trend or the audience)
- formats: 2–3 short video formats (e.g. "60 s twist story", "top-5 countdown")
- make: how to make it with the tools above, in one or two sentences
- examples: 3 example video titles (under 60 characters each)
- score: honest 1–100 chance it grows a new channel or playlist
Mix safe bets with 1–2 bold ideas.`;
  const { data, by } = await askJson<{ ideas: Omit<Category, 'id' | 'added'>[] }>(db, prompt, schema, { prefer: 'groq' });
  const ideas: Category[] = (data.ideas || []).slice(0, 8).map((x) => ({
    id: newId(),
    emoji: text(x.emoji, 8) || '💡',
    name: text(x.name, 60),
    why: text(x.why, 300),
    formats: (x.formats || []).map((s) => text(s, 60)).filter(Boolean).slice(0, 4),
    make: text(x.make, 400),
    examples: (x.examples || []).map((s) => text(s, 80)).filter(Boolean).slice(0, 4),
    score: Math.max(1, Math.min(100, Math.round(Number(x.score) || 50))),
    added: false,
  })).filter((x) => x.name).sort((a, b) => b.score - a.score);
  if (!ideas.length) throw new Error('The AI gave no categories — try again.');
  const run: CategoryRun = { id: newId(), createdAt: new Date().toISOString(), day: istDay(), by, ideas };
  const cur = await read();
  await write({ ...cur, runs: [run, ...cur.runs] });
  return run;
}

/** "Add to Topics": the category becomes a Nova AI topic. */
export async function addCategory(id: string) {
  const f = await read();
  const c = f.runs.flatMap((r) => r.ideas).find((x) => x.id === id);
  if (!c) throw new Error('That suggestion is gone.');
  await updateDb((d) => {
    if (d.keywords.some((k) => k.name.toLowerCase() === c.name.toLowerCase())) return;
    d.keywords.push({ id: newId(), category: 'other', name: c.name, terms: c.formats.join(', ').slice(0, 200), story: /stor/i.test(c.name + c.formats.join(' ')), active: true, createdAt: new Date().toISOString() });
  });
  c.added = true;
  await write(f);
}

/** "Not for me": hidden, and kept out of later suggestions. */
export async function dismissCategory(id: string) {
  const f = await read();
  const c = f.runs.flatMap((r) => r.ideas).find((x) => x.id === id);
  if (!c) return;
  for (const r of f.runs) r.ideas = r.ideas.filter((x) => x.id !== id);
  f.dismissed.push(c.name);
  await write(f);
}

export function startCategories(): boolean {
  if (g.__novaCatBusy) return false;
  g.__novaCatBusy = true;
  g.__novaCatError = null;
  void suggestCategories().catch((e) => { g.__novaCatError = e instanceof Error ? e.message : String(e); }).finally(() => { g.__novaCatBusy = false; });
  return true;
}

/** Engine tick: new category ideas once a day, after 9 AM India time. */
export async function runCategoriesIfDue() {
  if (g.__novaCatBusy || istHour() < DAILY_FROM) return;
  if ((await read()).runs.some((r) => r.day === istDay())) return;
  if (g.__novaCatTriedAt && Date.now() - g.__novaCatTriedAt < 60 * 60_000) return;
  g.__novaCatTriedAt = Date.now();
  g.__novaCatBusy = true;
  try { await suggestCategories(); g.__novaCatError = null; } catch (e) { g.__novaCatError = e instanceof Error ? e.message : String(e); } finally { g.__novaCatBusy = false; }
}
