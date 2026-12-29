// The step-by-step story: idea → characters → story → scenes → clips → video. Nothing moves on until you approve it.
//
// A maker only remembers where you are (storage/clips/scripts/makers.json). The parts live where they always did:
// characters in Library, the story and its shots in lib/scripts.ts and lib/shots.ts. While a step waits for you the
// script has `hold`, so the daily engine leaves it alone and it is not listed under Stories yet.
import { promises as fs } from 'fs';
import path from 'path';
import { deleteCharacter, listCharacters } from './characters';
import { imageCreds } from './image-ai';
import { askJson } from './llm';
import { drawMissing, dropPicture, inventCharacter, listDrafts } from './picture-drafts';
import { deleteScript, getScript, recompose, setHold, swapVersion, whileWriting, writeScript } from './scripts';
import { deleteShots, readShots, startShots } from './shots';
import { newId, readDb, STORAGE_DIR } from './store';

export type Maker = {
  id: string;
  createdAt: string;
  asked: string; // what you typed
  title: string;
  concept: string;
  cast: string[]; // character ids, Leo first
  made: string[]; // characters created for this story
  castOk: boolean;
  storyOk: boolean;
  scenesOk: boolean;
  scriptId: string | null;
  wroteFor: string | null; // the concept + cast the story was written for
  plannedFor: string | null; // the lines the shots were planned for
  error: string | null;
};
export type Doing = 'idea' | 'character' | 'story';

const FILE = path.join(STORAGE_DIR, 'scripts', 'makers.json');
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
type G = { __novaMakerLock?: Promise<unknown>; __novaMakerDoing?: Map<string, Doing> };
const g = globalThis as unknown as G;
const doing = () => (g.__novaMakerDoing ??= new Map<string, Doing>());
export const makerDoing = (id: string) => doing().get(id) || null;

function locked<T>(fn: () => Promise<T>): Promise<T> {
  const next = (g.__novaMakerLock ?? Promise.resolve()).then(fn, fn);
  g.__novaMakerLock = next.catch(() => {});
  return next;
}
export async function listMakers(): Promise<Maker[]> {
  const j = JSON.parse(await fs.readFile(FILE, 'utf8').catch(() => '[]')) as Maker[];
  return Array.isArray(j) ? j : [];
}
async function write(list: Maker[]) {
  await fs.mkdir(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(list.slice(0, 40), null, 1));
  await fs.rename(tmp, FILE);
}
const get = async (id: string) => {
  const m = (await listMakers()).find((x) => x.id === id);
  if (!m) throw new Error('That story is gone.');
  return m;
};
const patch = (id: string, p: Partial<Maker>) => locked(async () => {
  const all = await listMakers();
  const m = all.find((x) => x.id === id);
  if (!m) throw new Error('That story is gone.');
  Object.assign(m, p);
  await write(all);
});

/** Run an AI step in the background; the page polls. Its error is kept for the page. */
function work(id: string, kind: Doing, fn: () => Promise<void>) {
  if (doing().has(id)) throw new Error('Nova is still working on this story. Give it a minute.');
  doing().set(id, kind);
  void (async () => {
    await patch(id, { error: null });
    await fn();
  })().catch((e) => patch(id, { error: e instanceof Error ? e.message : String(e) }).catch(() => {})).finally(() => { doing().delete(id); });
}

type Plan = { title: string; concept: string; cast: { name: string; isNew: boolean; who: string; fits: boolean }[] };
/** The idea becomes a short concept and a cast: people you already have, plus new ones only when the idea needs them. */
async function plan(id: string, note = '') {
  const m = await get(id);
  const chars = (await listCharacters()).filter((c) => c.group !== 'background');
  const before = (await listMakers()).filter((x) => x.id !== id && x.title).slice(0, 12).map((x) => `- ${x.title}: ${x.concept}`).join('\n');
  const { data } = await askJson<Plan>(await readDb(), `You plan one episode of a family-friendly animated Shorts series (Pixar-like, English, Western setting, about 40 seconds).
Every episode: Leo looks simple but is secretly very successful. Someone looks down on him or treats him badly in public, he stays calm, then ANOTHER person or a thing shows who he is, and the rude ones are shocked. Leo never says it himself.
${m.title && note ? `\nThe plan the creator saw:\nTitle: ${m.title}\nStory: ${m.concept}\nCast: ${m.cast.map((c) => chars.find((x) => x.id === c)?.name).filter(Boolean).join(', ')}\nChange it like this and keep the rest: ${note}\n` : ''}
The creator's idea: ${m.asked || '(nothing typed: invent a fresh one, in a place none of the others use)'}

Characters who already exist (use these exact names; the ones marked READY have a picture, prefer them):
${chars.map((c) => `- ${c.name}${c.images.length ? ' [READY]' : ''}: ${c.role}${c.look ? ` (${c.look.slice(0, 110)})` : ''}`).join('\n')}
${before ? `\nOther episodes, do not repeat them:\n${before}\n` : ''}
Return:
- title: under 60 characters, scroll-stopping, about the surprise. Do not start with "They Laughed at".
- concept: 3 short sentences: where it happens and how they treat Leo; how the truth comes out; how it ends.
- cast: 3 or 4 people including Leo: him, one or two rude ones, and the one who reveals him. If the idea describes a person (their age, look, job or attitude), that person must be in the cast: use someone from the list ONLY when their description really is that person, otherwise isNew = true with a good new name (at most 2 new people). Never turn a described person into somebody different. who: for a new person, one line on who they are, their age and how they look; for the others one line on their part in this story. fits: compare the person in the list with what the idea says about this part. false when their age, money, job or attitude is different (a poor neighbour does not fit a rich old lady; a woman of 24 does not fit an old lady). true for Leo and for everybody new.`,
    { type: 'OBJECT', properties: { title: { type: 'STRING' }, concept: { type: 'STRING' }, cast: { type: 'ARRAY', items: { type: 'OBJECT', properties: { name: { type: 'STRING' }, isNew: { type: 'BOOLEAN' }, who: { type: 'STRING' }, fits: { type: 'BOOLEAN' } }, required: ['name', 'isNew', 'who', 'fits'] } } }, required: ['title', 'concept', 'cast'] },
    { timeoutMs: 30_000 });
  const title = text(data.title, 120), concept = text(data.concept, 700);
  if (!title || !concept) throw new Error('The AI did not finish the idea. Try again.');
  const find = (n: string) => chars.find((c) => c.name.toLowerCase() === n.toLowerCase()) || chars.find((c) => c.name.toLowerCase().split(' ')[0] === n.toLowerCase().split(' ')[0]);
  const leo = find('Leo');
  const cast: string[] = leo ? [leo.id] : [];
  const made = [...m.made];
  for (const x of (data.cast || []).slice(0, 5)) {
    if (cast.length >= 4) break;
    const known = find(text(x.name, 40));
    const has = known && (x.fits !== false || known.id === leo?.id) ? known : undefined; // somebody who does not fit the part is created new
    if (has) { if (!cast.includes(has.id)) cast.push(has.id); continue; }
    if ((!x.isNew && !known) || made.length - m.made.length >= 2) continue;
    const c = await inventCharacter(`${known ? '' : `${text(x.name, 40)}: `}${text(x.who, 300)}. The idea: ${m.asked || concept}${note ? `. Also: ${note}` : ''}`, 'npc', concept);
    made.push(c.id);
    cast.push(c.id);
  }
  await patch(id, { title, concept, cast, made, castOk: false, storyOk: false, scenesOk: false });
  await tidy(id, m.cast);
}
/** Characters made for this story, taken out again before you approved a picture, are not kept in the Library. */
async function tidy(id: string, was: string[]) {
  const m = await get(id);
  const chars = await listCharacters();
  const gone = was.filter((c) => !m.cast.includes(c) && m.made.includes(c) && !chars.find((x) => x.id === c)?.images.length);
  for (const c of gone) { await dropPicture(c).catch(() => {}); await deleteCharacter(c); }
  if (gone.length) await patch(id, { made: m.made.filter((c) => !gone.includes(c)) });
}

export async function startMaker(asked: string): Promise<string> {
  const m: Maker = { id: newId(), createdAt: new Date().toISOString(), asked: text(asked, 600), title: '', concept: '', cast: [], made: [], castOk: false, storyOk: false, scenesOk: false, scriptId: null, wroteFor: null, plannedFor: null, error: null };
  await locked(async () => write([m, ...(await listMakers())]));
  work(m.id, 'idea', () => plan(m.id));
  return m.id;
}

const hasClips = async (m: Maker) => !!m.scriptId && !!(await readShots(m.scriptId))?.shots.some((x) => x.clip);
async function noClips(m: Maker) {
  if (await hasClips(m)) throw new Error('This story already has clips. Remove them first if you want to change it.');
}

export async function changeIdea(id: string, note: string) {
  const m = await get(id);
  await noClips(m);
  work(id, 'idea', () => plan(id, text(note, 400)));
}

export async function setCast(id: string, cast: unknown) {
  const m = await get(id);
  await noClips(m);
  const known = new Set((await listCharacters()).filter((c) => c.group !== 'background').map((c) => c.id));
  const next = Array.from(new Set((Array.isArray(cast) ? cast : []).filter((c): c is string => typeof c === 'string' && known.has(c)))).slice(0, 5);
  if (next.length < 2) throw new Error('A story needs at least 2 characters.');
  await patch(id, { cast: next, castOk: false, storyOk: false, scenesOk: false });
  await tidy(id, m.cast);
}
export async function addNew(id: string, idea: string) {
  const m = await get(id);
  await noClips(m);
  if (m.cast.length >= 5) throw new Error('5 characters are enough for 40 seconds. Remove one first.');
  if (text(idea, 400).length < 3) throw new Error('Describe them in a few words first.');
  work(id, 'character', async () => {
    const c = await inventCharacter(idea, 'npc', m.concept);
    const now = await get(id);
    await patch(id, { cast: [...now.cast, c.id], made: [...now.made, c.id], castOk: false, storyOk: false, scenesOk: false });
  });
}

const brief = (m: Maker) => JSON.stringify([m.concept, [...m.cast].sort()]);
/** Characters approved: every one needs a picture. Then Nova writes the story (kept as it is when nothing changed). */
export async function approveCast(id: string) {
  const m = await get(id);
  const chars = await listCharacters();
  const drafts = await listDrafts();
  const open = m.cast.map((c) => chars.find((x) => x.id === c)).filter((c) => c && !c.images.length);
  if (open.length) throw new Error(`Approve a picture first for ${open.map((c) => c!.name).join(', ')}.`);
  const waiting = m.cast.filter((c) => drafts[c] && drafts[c].state !== 'failed').map((c) => chars.find((x) => x.id === c)?.name);
  if (waiting.length) throw new Error(`There is a new picture of ${waiting.join(', ')}. Use it or remove it first.`);
  if (m.scriptId && m.wroteFor === brief(m) && (await getScript(m.scriptId))) { await patch(id, { castOk: true }); return; }
  await noClips(m);
  await patch(id, { castOk: true, storyOk: false, scenesOk: false });
  work(id, 'story', () => whileWriting(async () => {
    const idea = `${m.title}. ${m.concept}`;
    if (m.scriptId && (await getScript(m.scriptId))) { await setHold(m.scriptId, 'story'); await recompose(m.scriptId, { idea, cast: m.cast }); }
    else await patch(id, { scriptId: (await writeScript(false, idea, { cast: m.cast, hold: 'story' })).id });
    await patch(id, { wroteFor: brief(m) });
  }));
}
/** Try the story again after a failed try. */
export async function retryStory(id: string) { await patch(id, { wroteFor: null, castOk: false }); await approveCast(id); }

const scriptOf = (m: Maker) => { if (!m.scriptId) throw new Error('The story is not written yet.'); return m.scriptId; };
export async function changeStory(id: string, note: string) {
  const m = await get(id);
  const s = scriptOf(m);
  await noClips(m);
  const want = text(note, 400);
  if (want.length < 3) throw new Error('Type what should change first.');
  await patch(id, { storyOk: false, scenesOk: false });
  await setHold(s, 'story');
  work(id, 'story', () => whileWriting(() => recompose(s, { note: want, cast: m.cast })));
}
export async function undoStory(id: string) {
  const m = await get(id);
  await noClips(m);
  await swapVersion(scriptOf(m));
  await patch(id, { storyOk: false, scenesOk: false });
}

const linesOf = async (scriptId: string) => JSON.stringify((await getScript(scriptId))?.lines.map((l) => [l.who, l.text]) || []);
/** After the shots are planned: draw the places that have no picture yet (free, and you approve each). */
const drawPlaces = (scriptId: string) => async () => {
  const s = await getScript(scriptId);
  if (s && (await imageCreds())) await drawMissing(s, await readShots(scriptId));
};
export async function approveStory(id: string) {
  const m = await get(id);
  const s = scriptOf(m);
  if (doing().has(id)) throw new Error('Nova is still writing.');
  const now = await linesOf(s);
  await setHold(s, 'scenes');
  await patch(id, { storyOk: true, scenesOk: false, plannedFor: now });
  if (m.plannedFor !== now || !(await readShots(s))) {
    await noClips(m);
    startShots(s, '', drawPlaces(s));
  }
}
export async function changeScenes(id: string, note: string) {
  const m = await get(id);
  const s = scriptOf(m);
  await noClips(m);
  await patch(id, { scenesOk: false });
  await setHold(s, 'scenes');
  if (!startShots(s, text(note, 400), drawPlaces(s))) throw new Error('Nova is still planning the scenes.');
}
export async function approveScenes(id: string, waiting: number) {
  const m = await get(id);
  const s = scriptOf(m);
  if (!m.storyOk || !(await readShots(s))) throw new Error('The scenes are not planned yet.');
  if (waiting) throw new Error('Approve the picture of the place first.');
  await setHold(s, null);
  await patch(id, { scenesOk: true });
}
/** Go back to an approved step. What was made is kept until you change something. */
export async function backTo(id: string, step: unknown) {
  const m = await get(id);
  if (doing().has(id)) throw new Error('Nova is still working on this story. Give it a minute.');
  await noClips(m);
  if (step === 'characters') await patch(id, { castOk: false, storyOk: false, scenesOk: false });
  else if (step === 'story') await patch(id, { storyOk: false, scenesOk: false });
  else if (step === 'scenes') await patch(id, { scenesOk: false });
  else throw new Error('Unknown step.');
  if (m.scriptId) await setHold(m.scriptId, step === 'scenes' ? 'scenes' : 'story');
}
/** Remove it. A story whose scenes were approved stays under Stories; approved characters stay in the Library. */
export async function removeMaker(id: string) {
  const m = await get(id);
  if (doing().has(id)) throw new Error('Nova is still working on this story. Give it a minute.');
  await patch(id, { cast: [] });
  await tidy(id, m.cast);
  if (m.scriptId && !m.scenesOk) {
    // places drawn only for this story and never approved go too
    const places = new Set((await readShots(m.scriptId))?.shots.map((x) => x.place) || []);
    for (const c of await listCharacters()) if (c.group === 'background' && !c.images.length && places.has(c.look)) { await dropPicture(c.id).catch(() => {}); await deleteCharacter(c.id); }
    await deleteScript(m.scriptId); await deleteShots(m.scriptId);
  }
  await locked(async () => write((await listMakers()).filter((x) => x.id !== id)));
}
