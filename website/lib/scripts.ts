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
import { DIRECTED } from './leo-stories';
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
  reveal?: string; // how the world found out who Leo is (so the next stories use another way)
  hold?: 'story' | 'scenes' | null; // made step by step (lib/story-maker.ts): waits there until you approve that step
  before?: { title: string; logline: string; lines: ScriptLine[] } | null; // the version before the last rewrite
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
  return Array.isArray(j) ? j.map((s) => (s.id === 'the-keys' ? { ...s, by: 'Nova' } : s)) : [];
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
    title: 'The Keys', logline: 'Leo’s ex and her show-off boyfriend mock him outside a luxury building. Then the manager reveals Leo owns it.',
    lines, cast: castOf(lines), status: 'draft', savedAt: null, by: 'Nova', voices: { ...DEFAULT_VOICES }, build: null,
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
  for (const n of uncast) missing.push(`Missing character: ${n} (add them in Library, Characters, or save the script and the AI picks someone)`);
  const needs = { female: false, male: false };
  for (const l of s.lines) {
    if (l.who === NARRATOR) { needs.female = true; continue; }
    const c = byId.get(l.who);
    if (!c) continue;
    if (c.voice === 'male') needs.male = true; else needs.female = true;
  }
  for (const id of s.cast) {
    const c = byId.get(id);
    if (c && !c.images.length) missing.push(`Missing pictures: ${c.name} (add one in Library, Characters)`);
  }
  for (const g of ['female', 'male'] as const) {
    if (!needs[g] || v[g] !== 'clone' || CLONE_READY) continue;
    const rec = recordings.some((r) => r.voice === g && r.use);
    missing.push(`Missing ${g} voice: the cloned voice isn’t ready yet${rec ? ' (the recording is uploaded, cloning comes next)' : ` (upload the ${g} recording in Library, Voices)`}. Pick an AI voice for now`);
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
    plan: { type: 'STRING' }, // thinking first makes a much better story; not saved
    title: { type: 'STRING' },
    logline: { type: 'STRING' },
    lines: { type: 'ARRAY', items: { type: 'OBJECT', properties: { speaker: { type: 'STRING' }, emotion: { type: 'STRING' }, text: { type: 'STRING' } }, required: ['speaker', 'emotion', 'text'] } },
  },
  required: ['plan', 'title', 'logline', 'lines'],
};

// Ways the world finds out who Leo is. Every new story gets one the last stories didn't use.
const REVEALS: [string, string][] = [
  ['private jet', 'a private jet (or helicopter) arrives for him and the crew marches in, straight past the rude people, and bows to him'],
  ['his card', 'he quietly puts down a black card or ID card; the rude person reads it, their hands start to shake, and a manager says whose card it is'],
  ['the staff bows', 'the doors open and the whole staff hurries out, lines up in two rows and bows to him in front of everyone'],
  ['black cars', 'a row of black luxury cars stops; bodyguards step out, open the door for him and call him sir'],
  ['his photo', 'someone notices his face on a big portrait, a magazine cover or a TV screen, and points from the picture to him'],
  ['the big boss bows', 'the powerful person the rude people came to impress walks in, ignores them and greets Leo as his own boss'],
  ['the stage', 'at an event the host calls the guest of honour to the stage, the spotlight turns, and it is Leo'],
  ['the contract', 'the rude person proudly waits to sign a big deal; the lawyer puts the papers in front of Leo, because he is the one who decides'],
  ['the phone call', 'the rude person calls the boss to get him thrown out, and the phone rings in Leo’s pocket'],
];

type Draft = { plan?: string; title: string; logline: string; lines: { speaker: string; emotion: string; text: string }[] };
/** What is wrong with the ending (an empty list = good). Checked in code, because the AI often lets Leo just say it himself. */
export function endingProblems(d: Draft, reveal = ''): string[] {
  const out: string[] = [];
  const lines = d.lines || [];
  const isLeo = (x: { speaker: string }) => /^leo\b/i.test((x.speaker || '').trim());
  const end = lines.slice(-5);
  if (lines.some((l) => isLeo(l) && /\bI(['’]m| am| own| bought| built| run| founded)\b[^.?!]*\b(owner|founder|boss|ceo|chairman|rich|millionaire|billionaire|own|store|shop|hotel|company|airline|building|restaurant|chain|place)\b/i.test(l.text))) out.push('Leo says himself who he is. He must never do that: another person must say it.');
  if (!end.some((l) => !isLeo(l) && /shock|stun|speechless|horrif|panic|gasp|disbelief/i.test(l.emotion))) out.push('Nobody who was rude to him has a line with the emotion "shocked" near the end.');
  if (!end.some((l) => !isLeo(l) && /\b(leo|owns?|owner|boss|sir|chairman|founder)\b/i.test(l.text))) out.push('Nobody else says near the end who Leo really is.');
  if (!lines.length || !isLeo(lines[lines.length - 1])) out.push('The last line must be Leo’s short, calm line.');
  if (reveal && reveal !== 'private jet' && lines.some((l) => /\b(jet|airline|helicopter)\b/i.test(l.text))) out.push('A jet or airline is mentioned, but this story has none. Everything people say must fit this place and this reveal.');
  if (lines.some((l) => l.text.split(/\s+/).length > 14)) out.push('Some lines are too long. At most 12 words each.');
  if (lines.some((l) => /^narrat/i.test(l.speaker || ''))) out.push('There is a narrator. Remove it.');
  return out;
}

/** The AI writes the story; one with a weak ending goes back with the problems (at most twice). */
async function compose(o: { idea?: string; base?: Script; cast?: string[]; note?: string }): Promise<{ data: Draft; by: string | null }> {
  const db = await readDb();
  const cast = (await roster()).filter((c) => !o.cast?.length || (c.id && o.cast.includes(c.id)));
  const all = await readAll();
  const past = all.filter((s) => s.id !== o.base?.id).slice(0, 20).map((s) => `- ${s.title}: ${s.logline}`).join('\n');
  const recent = all.filter((s) => s.id !== o.base?.id).slice(0, 5).map((s) => s.reveal);
  const free = REVEALS.filter(([k]) => !recent.includes(k) && k !== o.base?.reveal);
  const reveal = free[Math.floor(Math.random() * free.length)] || REVEALS[0];
  const base = o.base;
  const own = (!!o.idea && !base) || !!o.note; // your idea (or the change you asked for) may bring its own reveal
  const prompt = `You write scripts for a faceless animated YouTube Shorts / Instagram Reels story series (Pixar-like 3D characters, English, Western setting).
The same cast appears in standalone episodes. Clean, family friendly, no real brands or people.

THE SERIES RULE — every episode is a Leo episode:
- Leo is the hero of EVERY episode. He is secretly very rich and successful, but he looks simple and ordinary (plain t-shirt, jeans, sometimes an apron or a delivery jacket) and he is humble, calm and kind. He never brags.
- HUMILIATION: one or two people scold Leo, insult him or laugh at him LOUDLY for his clothes, job or money, in front of other people who laugh too. Make it sting, so the viewer wants to see them surprised.
- Leo stays calm and polite. He does not argue and does not hint that he is rich.
- THE BIG REVEAL (about 60–70% into the story, in front of everyone): the world finds out who he is. Leo NEVER says it himself. He must not say "I'm the owner", "I own this" or "I'm the founder".
- THE SHOCK: the same people who laughed are stunned: mouths open, something falls from their hands, one of them says a very short shocked line repeating the exact words they just heard. Then the person who knows Leo says proudly who he is, even bigger than they thought. Everybody in the place is surprised.
- Leo's last line is the last line of the script: short, calm and classy, best when it turns the insult around ("Enjoy the fifth floor."). Never mean, no moral lesson, no "comment below".
- Vary the place and who he meets every episode, so episodes never feel the same.

The reveal for THIS episode: ${own ? `the one in the creator's idea if it has one, otherwise: ${reveal[1]}` : reveal[1]}.

The cast (use these exact names; ${o.cast?.length ? 'the creator picked them for this story: use all of them and nobody else' : 'pick 3–4 who fit the story: Leo, the rude ones, and the person who reveals him'}):
${cast.map((c) => `- ${c.name}: ${c.role || 'no description'} (${c.voice === 'none' ? 'no voice' : `${c.voice} voice`})`).join('\n')}
There is NO narrator: viewers must understand the story from what the characters do and say.

${base && o.note ? `CHANGE this episode the way the creator asks. Keep everything they did not mention.
What to change: ${o.note}
Title: ${base.title}
Story: ${base.logline}
${base.lines.map((l) => `${l.name} (${l.emotion}): ${l.text}`).join('\n')}

` : base ? `REWRITE this episode. Keep the place, the characters and the basic situation, but make the humiliation, the reveal and the shocked ending much stronger, following the rules above.
Title: ${base.title}
Story: ${base.logline}
${base.lines.map((l) => `${l.name} (${l.emotion}): ${l.text}`).join('\n')}

` : o.idea ? `Story idea from the creator: ${o.idea}\n` : ''}Example episodes, exactly the quality we want. Learn the rhythm (insult, everyone laughs, calm, reveal, shock, "even bigger", last line that turns the insult around). Do NOT reuse their places, objects, jokes or sentences:
${DIRECTED.filter((x) => x.id !== base?.id).slice(0, 3).map((x) => `### ${x.title}\n${x.logline}\n${x.shots.flatMap((y) => y.dialogue).map((l) => `${l.speaker} (${l.emotion}): ${l.text}`).join('\n')}`).join('\n\n')}

Do NOT repeat these other episodes:
${past || '(none yet)'}

The episode is filmed as 6 shots of up to 8 seconds: 1 hook and insult, 2 everyone laughs, 3 Leo stays calm, 4 the reveal, 5 the shocked faces, 6 Leo's calm exit. Everything important must be visible.

Write ONE episode (45–70 words spoken in total):
- plan: first think it through in 4–6 sentences: where we are and why everyone is there; the ONE insult (about what exactly); how the reveal happens step by step and who already knows Leo; what the rude person says in shock; how Leo's last line turns that same insult around. Every line must follow logically from the line before.
- title: a scroll-stopping Short title about the surprise (under 60 characters). Never start with the same words as an episode listed above, and do not use "They Laughed at": name the place, the object or the mistake instead, e.g. "She Threw Him Out of His Own Hotel" or "The Janitor's Name Was on the Building"
- logline: two sentences on what we SEE happen from start to end, with the place, the insult, the reveal and the shock
- lines: 7–9 lines in order, at most 12 words each. speaker = a cast name. emotion = one word for how it is said (mocking, smug, calm, shocked, angry, proud, respectful…). text = the spoken words only, short natural sentences, no stage directions in the text.
The first line is the insult and must hook in 2 seconds.`;
  let best: { data: Draft; by: string | null; bad: string[] } | null = null;
  for (let i = 0; i < 3; i++) {
    const again = best ? `\n\nYour last version was:\n${best.data.lines.map((l) => `${l.speaker} (${l.emotion}): ${l.text}`).join('\n')}\nFix these problems and write the whole episode again:\n${best.bad.map((b) => `- ${b}`).join('\n')}` : '';
    let r: { data: Draft; by: string | null };
    try { r = await askJson<Draft>(db, prompt + again, writeSchema, { timeoutMs: 60_000 }); } catch (e) { if (best) break; throw e; }
    const bad = endingProblems(r.data, own ? '' : reveal[0]);
    if (!best || bad.length < best.bad.length) best = { ...r, bad };
    if (!bad.length) break;
  }
  lastReveal = own ? '' : reveal[0];
  // A second look by a strict editor: does every line make sense, is the reveal clear, does the last line land?
  const d = best!.data;
  const edited = o.note ? null : await askJson<Draft>(db, `You are the strict script editor of an animated Shorts series. Hero: Leo, secretly very rich, looks ordinary, never says so himself.
Episode plan: ${d.plan || d.logline}
Title: ${d.title}
Story: ${d.logline}
${d.lines.map((l) => `${l.speaker} (${l.emotion}): ${l.text}`).join('\n')}

Read it like a viewer who sees it once. Fix everything that is unclear, illogical, stiff or generic:
- Each line must answer or follow the line before. Nobody mentions a thing that is not in this place or story.
- The reveal${own ? '' : ` (${reveal[1]})`} must really happen and be understood from the words.
- The one who laughed loudest is shocked in 1–5 words, then the person who knows Leo says who he is, plainly and proudly ("He owns this building, ma'am. Every floor.").
- Leo's last line is the last line: under 8 words, calm, and it turns the first insult around.
- People talk like real people: short, natural English. No speeches, no apologies as a speech, no moral.
Keep the same characters' exact names, 7–9 lines, at most 12 words per line, one-word emotions. Return the whole episode; plan = one sentence on what you changed.`, writeSchema, { timeoutMs: 60_000 }).catch(() => null);
  if (edited && edited.data.lines?.length >= 6 && endingProblems(edited.data, own ? '' : reveal[0]).length <= best!.bad.length) return { data: { ...edited.data, title: edited.data.title || d.title }, by: edited.by };
  return { data: d, by: best!.by };
}
let lastReveal = '';

function toLines(raw: Draft['lines'], chars: Character[]): ScriptLine[] {
  return (raw || []).slice(0, 30).map((l) => {
    const name = text(l.speaker, 40) || 'Narrator';
    return { id: newId(), who: match(name, chars), name, emotion: text(l.emotion, 20).toLowerCase(), text: text(l.text, 400) };
  }).filter((l) => l.text);
}

/** Write a new script and save it as a draft. */
export async function writeScript(auto: boolean, idea = '', o: { cast?: string[]; hold?: Script['hold'] } = {}): Promise<Script> {
  const { data, by } = await compose({ idea, cast: o.cast });
  const reveal = lastReveal;
  const lines = toLines(data.lines, await listCharacters());
  if (lines.length < 3) throw new Error('The AI wrote too short a script — try again.');
  const s: Script = {
    id: newId(), createdAt: new Date().toISOString(), day: istDay(), auto,
    title: text(data.title, 120) || 'Untitled episode', logline: text(data.logline, 400),
    lines, cast: castOf(lines), status: 'draft', savedAt: null, by, voices: { ...DEFAULT_VOICES }, build: null, reveal, hold: o.hold || null,
  };
  await writeAll([s, ...(await readAll())]);
  return s;
}

/** Put another version of the story on a script; the version before it is kept for "Old version". */
export async function replaceStory(id: string, d: Draft, reveal?: string): Promise<void> {
  const lines = toLines(d.lines, (await listCharacters()).filter((c) => c.group !== 'background'));
  if (lines.length < 3) throw new Error('The AI wrote too short a script — try again.');
  const all = await readAll();
  const s = all.find((x) => x.id === id);
  if (!s) throw new Error('That script is gone.');
  s.before = { title: s.title, logline: s.logline, lines: s.lines };
  s.title = text(d.title, 120) || s.title;
  s.logline = text(d.logline, 400) || s.logline;
  s.lines = lines;
  s.cast = castOf(lines);
  if (s.status === 'saved') s.savedAt = new Date().toISOString();
  if (reveal) s.reveal = reveal;
  await writeAll(all);
}

/** "Bigger surprise": the AI rewrites this story in the background, then `after` runs (the new shots). */
export async function startRewrite(id: string, after: () => void): Promise<boolean> {
  const s = await getScript(id);
  if (!s) throw new Error('That script is gone.');
  if (g.__novaScriptBusy) return false;
  g.__novaScriptBusy = true;
  g.__novaScriptError = null;
  void (async () => {
    const { data } = await compose({ base: s });
    await replaceStory(id, data, lastReveal);
    after();
  })().catch((e) => { g.__novaScriptError = e instanceof Error ? e.message : String(e); }).finally(() => { g.__novaScriptBusy = false; });
  return true;
}

/** One AI writer at a time (the daily story, a rewrite, the step-by-step page). */
export async function whileWriting<T>(fn: () => Promise<T>): Promise<T> {
  if (g.__novaScriptBusy) throw new Error('Nova is writing another story right now. Try again in a minute.');
  g.__novaScriptBusy = true;
  try { return await fn(); } finally { g.__novaScriptBusy = false; }
}
/** Step by step: write the story again with the cast you approved, or change it the way you typed. */
export async function recompose(id: string, o: { idea?: string; cast?: string[]; note?: string }): Promise<void> {
  const s = await getScript(id);
  if (!s) throw new Error('That script is gone.');
  const { data } = await compose(o.note ? { base: s, note: o.note, cast: o.cast } : { idea: o.idea, cast: o.cast });
  await replaceStory(id, data);
}
export async function setHold(id: string, hold: Script['hold']): Promise<void> {
  const all = await readAll();
  const s = all.find((x) => x.id === id);
  if (!s) throw new Error('That script is gone.');
  s.hold = hold;
  if (hold !== 'story' && s.status !== 'saved') { s.status = 'saved'; s.savedAt = new Date().toISOString(); }
  await writeAll(all);
}

/** Swap back to the version before the last rewrite (press again to swap forward). */
export async function swapVersion(id: string): Promise<void> {
  const all = await readAll();
  const s = all.find((x) => x.id === id);
  if (!s?.before) throw new Error('There is no older version.');
  const now = { title: s.title, logline: s.logline, lines: s.lines };
  Object.assign(s, s.before, { before: now, cast: castOf(s.before.lines) });
  await writeAll(all);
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
