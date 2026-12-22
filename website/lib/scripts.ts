// Scripts: one new story script every day for the faceless animated series (the old Ideas page).
//
// Each script is a list of dialogue lines: who speaks (a character from Gallery → Faceless, or the
// narrator), how they say it (an emotion) and the words. You edit any line, let the AI polish it
// (✨, with undo in the browser), and press Save: the AI then picks the cast — every speaker gets a
// character — and you can change who says a line from a dropdown. Stored on the VM only
// (storage/clips/scripts/index.json). lib/shots.ts turns a script into
// filmed shots and lib/story-build.ts into the video.
import { promises as fs } from 'fs';
import path from 'path';
import { askJson } from './llm';
import { listCharacters, type Character } from './characters';
import type { VoiceClip } from './voices';
import { newId, readDb, STORAGE_DIR } from './store';

export const NARRATOR = 'narrator';
export type ScriptLine = { id: string; who: string; name: string; emotion: string; text: string };
export type ScriptVoices = { female: string; male: string }; // 'clone' or an AI voice id (see STORY_VOICES)
export type ScriptBuild = { state: 'queued' | 'building' | 'done' | 'failed'; step: string | null; error: string | null; clipId: string | null; at: string };

/** The voices a script can use. 'clone' = the cloned voice from Gallery → Voices (once cloning is set up). */
export const STORY_VOICES: Record<'female' | 'male', { id: string; label: string }[]> = {
  female: [
    { id: 'clone', label: 'Cloned voice (your friend)' },
    { id: 'priya', label: 'Priya — soft & young (AI)' },
    { id: 'diya', label: 'Diya — light & cute (AI)' },
    { id: 'meera', label: 'Meera — sweet & smooth (AI)' },
  ],
  male: [
    { id: 'clone', label: 'Cloned voice (male recording)' },
    { id: 'jack', label: 'Jack — young & calm (AI)' },
    { id: 'ryan', label: 'Ryan — bright & cocky (AI)' },
    { id: 'henry', label: 'Henry — deep & older (AI)' },
  ],
};
export const DEFAULT_VOICES: ScriptVoices = { female: 'priya', male: 'jack' };
/** Cloned voices can't speak yet: the cloning step on the VM comes next. */
export const CLONE_READY = false;
export type Script = {
  id: string;
  createdAt: string;
  day: string; // India date it was written for
  auto: boolean; // written by the daily run (not the button)
  title: string;
  logline: string;
  lines: ScriptLine[];
  cast: string[]; // character ids, in order of first line
  status: 'draft' | 'saved';
  savedAt: string | null;
  by: string | null;
  voices?: ScriptVoices;
  build?: ScriptBuild | null;
};

const ROOT = path.join(STORAGE_DIR, 'scripts');
const INDEX = path.join(ROOT, 'index.json');
const KEEP = 60;
const DAILY_FROM = 7; // the daily script is written after 7 AM India time

type G = { __novaScriptBusy?: boolean; __novaScriptTriedAt?: number; __novaScriptError?: string | null };
const g = globalThis as unknown as G;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const istDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
const istHour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));

async function readAll(): Promise<Script[]> {
  const j = JSON.parse(await fs.readFile(INDEX, 'utf8').catch(() => '[]')) as Script[];
  return Array.isArray(j) ? j : [];
}
async function writeAll(list: Script[]) {
  await fs.mkdir(ROOT, { recursive: true });
  const tmp = `${INDEX}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(list.slice(0, KEEP), null, 1));
  await fs.rename(tmp, INDEX);
}

export async function listScripts(): Promise<Script[]> {
  await seedOnce();
  return (await readAll()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// ---------- "The Keys": the first sample script, added once -------------------------------------

const SEED_FLAG = path.join(ROOT, '.seeded-the-keys');
const THE_KEYS: [string, string, string][] = [
  ['Narrator', 'calm', 'Sunset at the Grandview Residences. Leo walks up in a plain black t-shirt.'],
  ['Victoria Hale', 'smug', 'Leo? Wow… you haven’t changed at all.'],
  ['Brad Sterling', 'smug', 'Babe, tell him. We just got an apartment here. Fifth floor.'],
  ['Victoria Hale', 'smug', 'It’s a really nice building, Leo. Expensive, you know.'],
  ['Leo', 'calm', 'Yeah… I know.'],
  ['Brad Sterling', 'smug', 'You visiting someone? Delivery, maybe?'],
  ['Leo', 'smiling', 'Something like that.'],
  ['Narrator', 'calm', 'The glass doors open. The manager hurries out — straight past them.'],
  ['Mr. Hayes', 'respectful', 'Mr. Leo! Welcome back, sir. Your penthouse is ready. I just need your signature for the new building.'],
  ['Victoria Hale', 'shocked', 'The… new building?'],
  ['Mr. Hayes', 'happy', 'Oh, Mr. Leo owns the Grandview, ma’am. All of it.'],
  ['Brad Sterling', 'shocked', '…All of it?'],
  ['Leo', 'smiling', 'Enjoy the fifth floor.'],
];
async function seedOnce() {
  if (await fs.stat(SEED_FLAG).catch(() => null)) return;
  const chars = await listCharacters();
  const lines: ScriptLine[] = THE_KEYS.map(([name, emotion, t]) => ({ id: newId(), who: match(name, chars), name, emotion, text: t }));
  const s: Script = {
    id: 'the-keys', createdAt: new Date().toISOString(), day: istDay(), auto: false,
    title: 'The Keys', logline: 'Leo’s ex and her show-off boyfriend mock him outside a luxury building — then the manager reveals Leo owns it.',
    lines, cast: castOf(lines), status: 'draft', savedAt: null, by: 'Written with Claude', voices: { ...DEFAULT_VOICES }, build: null,
  };
  const all = await readAll();
  if (!all.some((x) => x.id === s.id)) await writeAll([s, ...all]);
  await fs.mkdir(ROOT, { recursive: true });
  await fs.writeFile(SEED_FLAG, new Date().toISOString());
}

// ---------- ready to build? -----------------------------------------------------------------

export type Readiness = { ready: boolean; missing: string[]; needs: { female: boolean; male: boolean } };

/** What a script still needs before it can become a video: cast, pictures, voices. */
export function readiness(s: Script, chars: Character[], recordings: VoiceClip[]): Readiness {
  const missing: string[] = [];
  const byId = new Map(chars.map((c) => [c.id, c]));
  const v = { ...DEFAULT_VOICES, ...(s.voices || {}) };
  const uncast = Array.from(new Set(s.lines.filter((l) => !l.who || (l.who !== NARRATOR && !byId.has(l.who))).map((l) => l.name)));
  for (const n of uncast) missing.push(`Missing character: ${n} (add them in Gallery → Faceless and press Refresh, or press Save to let the AI pick one)`);
  const needs = { female: false, male: false };
  for (const l of s.lines) {
    if (l.who === NARRATOR) { needs.female = true; continue; }
    const c = byId.get(l.who);
    if (!c) continue;
    if (c.voice === 'male') needs.male = true; else needs.female = true;
  }
  for (const id of s.cast) {
    const c = byId.get(id);
    if (c && !c.images.length) missing.push(`Missing pictures: ${c.name} (upload in Gallery → Faceless)`);
  }
  for (const g of ['female', 'male'] as const) {
    if (!needs[g] || v[g] !== 'clone' || CLONE_READY) continue;
    const rec = recordings.some((r) => r.voice === g && r.use);
    missing.push(`Missing ${g} voice: the cloned voice isn’t ready yet${rec ? ' (recording uploaded ✓ — cloning comes next)' : ` (upload the ${g} recording in Gallery → Voices)`} — pick an AI voice for now`);
  }
  return { ready: !missing.length, missing, needs };
}

export async function setVoices(id: string, p: { female?: unknown; male?: unknown }) {
  const all = await readAll();
  const s = all.find((x) => x.id === id);
  if (!s) throw new Error('That script is gone.');
  const v = { ...DEFAULT_VOICES, ...(s.voices || {}) };
  for (const g of ['female', 'male'] as const) {
    const val = p[g];
    if (typeof val === 'string' && STORY_VOICES[g].some((o) => o.id === val)) v[g] = val;
  }
  s.voices = v;
  await writeAll(all);
}

/** Queue the video (the caller checks that enough shots have a clip). The engine builds one at a time. */
export async function queueBuild(id: string) {
  const all = await readAll();
  const s = all.find((x) => x.id === id);
  if (!s) throw new Error('That script is gone.');
  if (s.build && (s.build.state === 'queued' || s.build.state === 'building')) throw new Error('This video is already being built.');
  s.build = { state: 'queued', step: null, error: null, clipId: s.build?.clipId || null, at: new Date().toISOString() }; // clipId = the earlier version, replaced when the new one is done
  await writeAll(all);
}

export async function setBuild(id: string, p: Partial<ScriptBuild>) {
  const all = await readAll();
  const s = all.find((x) => x.id === id);
  if (!s) return;
  s.build = { state: 'queued', step: null, error: null, clipId: null, ...(s.build || {}), ...p, at: new Date().toISOString() };
  await writeAll(all);
}

export async function getScript(id: string): Promise<Script | null> {
  return (await readAll()).find((x) => x.id === id) || null;
}

export function scriptStatus() {
  return { running: !!g.__novaScriptBusy, error: g.__novaScriptError || null };
}

// The cast the AI may use. Backgrounds are scenes, not speakers. With an empty Gallery the series' planned cast is used.
const PLANNED: Pick<Character, 'name' | 'role' | 'voice'>[] = [
  { name: 'Leo', role: 'quiet, underestimated young man; the hidden hero of many stories', voice: 'male' },
  { name: 'Meera', role: 'kind, hard-working mother; Indian look', voice: 'female' },
  { name: 'Victoria Hale', role: 'rich, arrogant woman who judges people by money', voice: 'female' },
  { name: 'Brad Sterling', role: 'show-off rich guy, mocks others', voice: 'male' },
  { name: 'Richard Blake', role: 'wealthy businessman, sometimes the secret owner', voice: 'male' },
  { name: 'Ethan', role: 'teen boy, curious and honest', voice: 'male' },
  { name: 'Lily', role: 'little girl, sweet and brave', voice: 'female' },
  { name: 'Max', role: 'young boy, funny and loyal', voice: 'male' },
  { name: 'Grandma Rose', role: 'wise grandmother', voice: 'female' },
  { name: 'Mr. Hayes', role: 'store / office manager, strict', voice: 'male' },
  { name: 'Chloe', role: 'salesgirl, snobbish at first', voice: 'female' },
  { name: 'Sophie', role: 'college girl, friendly', voice: 'female' },
  { name: 'Emma', role: 'spoiled rich girl', voice: 'female' },
  { name: 'Grace', role: 'caring nurse', voice: 'female' },
  { name: 'Mia', role: 'waitress, hard-working', voice: 'female' },
  { name: 'Nora Quinn', role: 'calm, powerful CEO', voice: 'female' },
];

type Roster = { id: string | null; name: string; role: string; voice: string }[];
async function roster(): Promise<Roster> {
  const chars = (await listCharacters()).filter((c) => c.group !== 'background');
  if (chars.length) return chars.map((c) => ({ id: c.id, name: c.name, role: [c.role, c.look].filter(Boolean).join(' — '), voice: c.voice }));
  return PLANNED.map((c) => ({ id: null, name: c.name, role: c.role, voice: c.voice }));
}

/** A speaker's name → a character id from the Gallery (full name or first name), the narrator, or ''. */
export function match(name: string, chars: Character[]): string {
  const n = name.toLowerCase().replace(/[^a-z .]/g, '').trim();
  if (!n) return '';
  if (/^narrat/.test(n)) return NARRATOR;
  const full = chars.find((c) => c.name.toLowerCase() === n);
  if (full) return full.id;
  const first = chars.find((c) => c.name.toLowerCase().split(' ')[0] === n.split(' ')[0]);
  return first?.id || '';
}

function castOf(lines: ScriptLine[]): string[] {
  const out: string[] = [];
  for (const l of lines) if (l.who && l.who !== NARRATOR && !out.includes(l.who)) out.push(l.who);
  return out;
}

const writeSchema = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    logline: { type: 'STRING' },
    lines: { type: 'ARRAY', items: { type: 'OBJECT', properties: { speaker: { type: 'STRING' }, emotion: { type: 'STRING' }, text: { type: 'STRING' } }, required: ['speaker', 'emotion', 'text'] } },
  },
  required: ['title', 'logline', 'lines'],
};

/** Write a new script and save it as a draft. */
export async function writeScript(auto: boolean, idea = ''): Promise<Script> {
  const db = await readDb();
  const cast = await roster();
  const chars = await listCharacters();
  const past = (await readAll()).slice(0, 20).map((s) => `- ${s.title}`).join('\n');
  const prompt = `You write scripts for a faceless animated YouTube Shorts / Instagram Reels story series (Pixar-like 3D characters, English, Western setting).
The same cast appears in standalone episodes. Clean, family friendly, no real brands or people.

THE SERIES RULE — every episode is a Leo episode:
- Leo is the hero of EVERY episode. He is secretly very rich and successful (owns buildings, companies, hotels, the car brand, the restaurant…), but he looks simple and ordinary (plain t-shirt, jeans, sometimes a delivery jacket) and he is humble, calm and kind. He never brags.
- Someone underestimates, mocks or is rude to Leo or to a kind person (by money, looks, job or age), or someone needs help.
- Leo stays calm and polite. He does not argue or show off.
- The ending ALWAYS surprises everyone with Leo: the reveal shows who he really is (a manager, boss, staff member or document reveals he is the owner / the rich one / the person behind the help), or Leo quietly does something only a very rich person could do. The rude people are shocked; the kind people are rewarded.
- Leo's last line is short, calm and classy — never mean (e.g. "Enjoy the fifth floor.").
- Vary the place and situation every episode (showroom, restaurant, hotel, airport, office, hospital, school, shop, party, street…) and who he meets, so episodes never feel the same.

The cast (use these exact names; pick 2–5 who fit the story; girls are voiced by one female voice and boys by one male voice):
${cast.map((c) => `- ${c.name}: ${c.role || 'no description'} (${c.voice === 'none' ? 'no voice' : `${c.voice} voice`})`).join('\n')}
There is NO narrator: viewers must understand the story from what the characters do and say.

${idea ? `Story idea from the creator: ${idea}\n` : ''}Do NOT repeat these earlier episodes:
${past || '(none yet)'}

The episode is filmed as 6 shots of up to 8 seconds, so think in pictures: every story needs a clear place, a visible conflict and a visible surprise.

Write ONE episode, 40–48 seconds when spoken (60–85 words in total):
- title: a scroll-stopping Short title (under 60 characters)
- logline: two sentences on what we SEE happen from start to end, with the place and the reveal
- lines: 7–11 lines in order, at most 12 words each. Leo must speak and must be in the reveal. speaker = a cast name. emotion = one word for how it is said (calm, smug, shocked, crying, angry, happy, whispering…). text = the spoken words only, short natural sentences, no stage directions in the text.
The first line must hook in 2 seconds. The reveal about Leo comes near the end (last 25%). End with a short line that makes people comment or share.`;
  const { data, by } = await askJson<{ title: string; logline: string; lines: { speaker: string; emotion: string; text: string }[] }>(db, prompt, writeSchema, { prefer: 'groq' });
  const lines: ScriptLine[] = (data.lines || []).slice(0, 30).map((l) => {
    const name = text(l.speaker, 40) || 'Narrator';
    return { id: newId(), who: match(name, chars), name, emotion: text(l.emotion, 20).toLowerCase(), text: text(l.text, 400) };
  }).filter((l) => l.text);
  if (lines.length < 3) throw new Error('The AI wrote too short a script — try again.');
  const s: Script = {
    id: newId(), createdAt: new Date().toISOString(), day: istDay(), auto,
    title: text(data.title, 120) || 'Untitled episode', logline: text(data.logline, 300),
    lines, cast: castOf(lines), status: 'draft', savedAt: null, by, voices: { ...DEFAULT_VOICES }, build: null,
  };
  await writeAll([s, ...(await readAll())]);
  return s;
}

/** ✨ Polish one line: fix grammar and make it sound natural when spoken, same meaning. Nothing is saved. */
export async function fixLine(line: string, speaker: string, emotion: string): Promise<string> {
  const t = text(line, 400);
  if (!t) throw new Error('Write the line first.');
  const db = await readDb();
  const { data } = await askJson<{ text: string }>(db,
    `Correct this line of dialogue from an animated short. Fix spelling, grammar and punctuation, and make it sound natural when spoken aloud in simple English.
Keep the meaning, the speaker's attitude and roughly the same length. Do not add stage directions, quotes or the speaker's name.
Speaker: ${speaker || 'unknown'}${emotion ? ` (${emotion})` : ''}
Line: ${t}`,
    { type: 'OBJECT', properties: { text: { type: 'STRING' } }, required: ['text'] }, { prefer: 'groq', timeoutMs: 40_000 });
  return text(data.text, 400).replace(/^["“]|["”]$/g, '') || t;
}

/** Save your edits. Speakers without a character get one from the AI (the cast), then the cast is listed. */
export async function saveScript(id: string, p: { title?: unknown; lines?: unknown }): Promise<Script> {
  const all = await readAll();
  const s = all.find((x) => x.id === id);
  if (!s) throw new Error('That script is gone.');
  const chars = (await listCharacters()).filter((c) => c.group !== 'background');
  const ids = new Set(chars.map((c) => c.id));
  if (p.title !== undefined) s.title = text(p.title, 120) || s.title;
  if (Array.isArray(p.lines)) {
    s.lines = (p.lines as Partial<ScriptLine>[]).slice(0, 40).map((l) => {
      const name = text(l.name, 40) || 'Narrator';
      const who = l.who === NARRATOR || (typeof l.who === 'string' && ids.has(l.who)) ? l.who : match(name, chars);
      return { id: typeof l.id === 'string' && l.id ? l.id.slice(0, 40) : newId(), who, name: who && who !== NARRATOR ? chars.find((c) => c.id === who)!.name : who === NARRATOR ? 'Narrator' : name, emotion: text(l.emotion, 20).toLowerCase(), text: text(l.text, 400) };
    }).filter((l) => l.text);
    if (!s.lines.length) throw new Error('A script needs at least one line.');
  }
  // AI casting: every speaker name that isn't a Gallery character yet gets the best-fitting one.
  const missing = Array.from(new Set(s.lines.filter((l) => !l.who).map((l) => l.name)));
  if (missing.length && chars.length) {
    const db = await readDb();
    const { data } = await askJson<{ picks: { speaker: string; character: string }[] }>(db,
      `Cast an animated short. For each speaker, pick the best-fitting character from the list (by role, age and gender of the voice). Different speakers should get different characters when possible.
Characters:
${chars.map((c) => `- ${c.name}: ${[c.role, c.look].filter(Boolean).join(' — ') || 'no description'} (${c.voice} voice)`).join('\n')}
Speakers and their lines:
${missing.map((m) => `- ${m}: ${s.lines.filter((l) => l.name === m).slice(0, 3).map((l) => `"${l.text}"`).join(' ')}`).join('\n')}
Story: ${s.title} — ${s.logline}`,
      { type: 'OBJECT', properties: { picks: { type: 'ARRAY', items: { type: 'OBJECT', properties: { speaker: { type: 'STRING' }, character: { type: 'STRING' } }, required: ['speaker', 'character'] } } }, required: ['picks'] },
      { prefer: 'groq', timeoutMs: 60_000 }).catch(() => ({ data: { picks: [] as { speaker: string; character: string }[] } }));
    for (const pick of data.picks || []) {
      const who = match(pick.character, chars);
      if (!who || who === NARRATOR) continue;
      for (const l of s.lines) if (!l.who && l.name.toLowerCase() === String(pick.speaker).toLowerCase()) { l.who = who; l.name = chars.find((c) => c.id === who)!.name; }
    }
  }
  s.cast = castOf(s.lines);
  s.status = 'saved';
  s.savedAt = new Date().toISOString();
  await writeAll(all);
  return s;
}

/** "Refresh": every speaker without a character (or whose character was deleted) is matched again by name. */
export async function refreshScripts(): Promise<{ scripts: number; matched: number }> {
  const all = await readAll();
  const chars = (await listCharacters()).filter((c) => c.group !== 'background');
  const ids = new Set(chars.map((c) => c.id));
  let matched = 0;
  for (const s of all) {
    for (const l of s.lines) {
      if (l.who === NARRATOR || (l.who && ids.has(l.who))) continue;
      const who = match(l.name, chars);
      if (who && who !== l.who) { l.who = who; if (who !== NARRATOR) l.name = chars.find((c) => c.id === who)!.name; matched++; }
      else if (l.who && !ids.has(l.who)) l.who = ''; // its character was deleted
    }
    s.cast = castOf(s.lines);
  }
  await writeAll(all);
  return { scripts: all.length, matched };
}

export async function deleteScript(id: string) {
  await writeAll((await readAll()).filter((s) => s.id !== id));
}

/** The "Write a new script" button: runs in the background, the page polls. */
export function startScript(idea = ''): boolean {
  if (g.__novaScriptBusy) return false;
  g.__novaScriptBusy = true;
  g.__novaScriptError = null;
  void writeScript(false, idea).catch((e) => { g.__novaScriptError = e instanceof Error ? e.message : String(e); }).finally(() => { g.__novaScriptBusy = false; });
  return true;
}

/** Engine tick: one new script a day, after 7 AM India time. A failure is retried 30 minutes later. */
export async function runScriptsIfDue() {
  if (g.__novaScriptBusy || istHour() < DAILY_FROM) return;
  const today = istDay();
  if ((await readAll()).some((s) => s.auto && s.day === today)) return;
  if (g.__novaScriptTriedAt && Date.now() - g.__novaScriptTriedAt < 30 * 60_000) return;
  g.__novaScriptTriedAt = Date.now();
  g.__novaScriptBusy = true;
  try { await writeScript(true); g.__novaScriptError = null; } catch (e) { g.__novaScriptError = e instanceof Error ? e.message : String(e); } finally { g.__novaScriptBusy = false; }
}
