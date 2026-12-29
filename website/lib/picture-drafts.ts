// New pictures wait for your approval: AI makes a draft of a character or background, you approve it, or type
// what to change and press Regenerate. Only an approved picture joins the character (Gallery → Faceless).
import { promises as fs } from 'fs';
import path from 'path';
import { addImage, createCharacter, EXT_MIME, imagePath, listCharacters, updateCharacter, updateImage, type Character } from './characters';
import { imageCreds, makeImage } from './image-ai';
import { askJson } from './llm';
import { NARRATOR, type Script } from './scripts';
import type { ShotList } from './shots';
import { readDb, STORAGE_DIR } from './store';

export type PictureDraft = { id: string; label: string; state: 'making' | 'ready' | 'failed'; file: string | null; notes: string[]; error: string | null; at: string };
const FILE = path.join(STORAGE_DIR, 'characters', 'drafts.json');
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

type G = { __novaDraftLock?: Promise<unknown>; __novaDraftQueue?: Promise<unknown>; __novaDraftLive?: Set<string> };
const g = globalThis as unknown as G;
const live = () => (g.__novaDraftLive ??= new Set<string>());
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const next = (g.__novaDraftLock ?? Promise.resolve()).then(fn, fn);
  g.__novaDraftLock = next.catch(() => {});
  return next;
}
async function read(): Promise<Record<string, PictureDraft>> {
  return JSON.parse(await fs.readFile(FILE, 'utf8').catch(() => '{}')) as Record<string, PictureDraft>;
}
async function patch(id: string, p: Partial<PictureDraft> | null) {
  await locked(async () => {
    const all = await read();
    if (p === null) delete all[id];
    else all[id] = { ...(all[id] || { id, label: 'base', state: 'making', file: null, notes: [], error: null }), ...p, at: new Date().toISOString() };
    await fs.mkdir(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(all, null, 1));
    await fs.rename(tmp, FILE);
  });
}
/** All drafts by character id. One that was being made when the server restarted counts as failed. */
export async function listDrafts(): Promise<Record<string, PictureDraft>> {
  const all = await read();
  for (const d of Object.values(all)) if (d.state === 'making' && !live().has(d.id)) { d.state = 'failed'; d.error = 'Stopped by a restart — press Regenerate.'; }
  return all;
}

const STYLE = 'High-quality 3D animated movie style, original design, soft cinematic lighting, detailed render.';
function promptFor(c: Character, label: string, note: string, hasRef: boolean): string {
  if (c.group === 'background') {
    return hasRef && note
      ? `Edit image 0. Change only this: ${note}. Keep everything else, the 3D animated movie style and the portrait framing the same. No people, no text.`
      : `${STYLE} An empty place for a story scene, tall portrait framing, no people, no text, no logos. The place: ${c.look || c.role || c.name}`;
  }
  if (hasRef) {
    return `The same character as image 0: same face, hair, body, clothes and 3D animated movie style. ${note ? `Change only this: ${note}. ` : ''}${label !== 'base' ? `Expression: ${label}, clearly visible on the face${label === 'close-up' ? ' — a close-up of the face and shoulders' : ''}. ` : ''}${label === 'close-up' ? '' : 'Full body, front view. '}Plain light grey studio background, one person only, no text.`;
  }
  return `${STYLE} One character, expressive big eyes, smooth stylized skin. ${c.name}: ${c.look || c.role}.${note ? ` Important: ${note}.` : ''} Full body from head to shoes, front view, standing relaxed. Plain light grey studio background, one person only, no text.`;
}

/** Make (or remake) a picture in the background. `note` = what to change. Pictures are made one at a time. */
export async function drawPicture(id: string, label = 'base', note = ''): Promise<void> {
  const c = (await listCharacters()).find((x) => x.id === id);
  if (!c) throw new Error('Character not found.');
  if (live().has(id)) throw new Error('This picture is already being made.');
  const old = (await read())[id];
  const n = text(note, 300);
  const lbl = text(label, 30) || 'base';
  const same = old && old.label === lbl ? old : null;
  const notes = n ? [...(same?.notes || []), n].slice(-8) : same?.notes || [];
  live().add(id);
  await patch(id, { label: lbl, state: 'making', error: null, notes, file: same?.file || null });
  const work = async () => {
    try {
      const base = c.images.find((i) => i.label === 'base') || c.images[0];
      // A change starts from the picture you are looking at; a new expression starts from the base picture.
      const ref = n && same?.file ? imagePath(id, same.file) : base && (n || lbl !== 'base') ? imagePath(id, base.file) : null;
      const pic = await makeImage(promptFor(c, lbl, ref ? n : notes.join('; '), !!ref), ref ? [ref] : []);
      const file = `draft-${Date.now().toString(36)}.${pic.ext}`;
      await fs.mkdir(path.dirname(imagePath(id, file)), { recursive: true });
      await fs.writeFile(imagePath(id, file), pic.data);
      if (old?.file) await fs.unlink(imagePath(id, old.file)).catch(() => {});
      await patch(id, { state: 'ready', file });
    } catch (e) {
      await patch(id, { state: 'failed', error: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
    } finally { live().delete(id); }
  };
  g.__novaDraftQueue = (g.__novaDraftQueue ?? Promise.resolve()).then(work, work);
}

/** Approved: the draft becomes the character's picture; changes you asked for go into the written look too. */
export async function approvePicture(id: string) {
  const d = (await listDrafts())[id];
  if (!d?.file || d.state === 'making') throw new Error('There is no picture to approve yet.');
  const c = (await listCharacters()).find((x) => x.id === id);
  if (!c) throw new Error('Character not found.');
  const file = imagePath(id, d.file);
  const mime = EXT_MIME[d.file.split('.').pop() || 'png'] || 'image/png';
  await addImage(id, `data:${mime};base64,${(await fs.readFile(file)).toString('base64')}`, d.label);
  for (const i of c.images) if (i.label === d.label) await updateImage(id, i.file, `old ${d.label}`);
  if (d.label === 'base' && d.notes.length && c.group !== 'background') {
    const db = await readDb();
    const look = await askJson<{ look: string }>(db, `Update this description of a cartoon character's look with the changes, in the same short style, under 380 characters. Keep what was not changed.\nLook: ${c.look}\nChanges, in order: ${d.notes.join('; ')}`,
      { type: 'OBJECT', properties: { look: { type: 'STRING' } }, required: ['look'] }, { prefer: 'groq', timeoutMs: 40_000 }).then((r) => text(r.data.look, 400)).catch(() => '');
    await updateCharacter(id, { look: look || `${c.look}; ${d.notes.join('; ')}`.slice(0, 400) });
  }
  await fs.unlink(file).catch(() => {});
  await patch(id, null);
}
export async function dropPicture(id: string) {
  if (live().has(id)) throw new Error('Wait until the picture is finished.');
  const d = (await read())[id];
  if (d?.file) await fs.unlink(imagePath(id, d.file)).catch(() => {});
  await patch(id, null);
}

// ---------- what a story still needs ----------------------------------------------------------

export type Need = { key: string; kind: 'character' | 'background'; name: string; look: string; id: string | null };
/** The background (Gallery → Faceless → Backgrounds) made for this place. */
export function backgroundFor(place: string, chars: Character[]): Character | null {
  const p = norm(place.slice(0, 400));
  return chars.find((c) => c.group === 'background' && norm(c.look) === p) || null;
}
/** Characters and places of a story that have no approved picture yet. */
export function needsOf(s: Script, l: ShotList | null, chars: Character[]): Need[] {
  const out: Need[] = [];
  const add = (n: Need) => { if (!out.some((x) => x.key === n.key)) out.push(n); };
  const byId = new Map(chars.map((c) => [c.id, c]));
  for (const x of s.lines) if (x.who !== NARRATOR && !byId.has(x.who)) add({ key: `n:${norm(x.name)}`, kind: 'character', name: x.name, look: '', id: null });
  for (const id of new Set([...s.cast, ...(l?.shots.flatMap((x) => x.who) || [])])) {
    const c = byId.get(id);
    if (c && !c.images.length) add({ key: `c:${id}`, kind: 'character', name: c.name, look: c.look, id });
  }
  for (const x of l?.shots || []) {
    const bg = backgroundFor(x.place, chars);
    if (!bg?.images.length) add({ key: `p:${norm(x.place)}`, kind: 'background', name: bg?.name || x.placeName || x.place.split(/\s+/).slice(0, 5).join(' '), look: x.place, id: bg?.id || null });
  }
  return out;
}

/** A new character from one line: the AI gives them a name, a role, a look and a voice. You approve the picture after. */
export async function inventCharacter(idea: string, group: 'main' | 'npc' | 'background' = 'npc', story = ''): Promise<Character> {
  const want = text(idea, 400);
  if (want.length < 3) throw new Error('Describe them in a few words first.');
  const all = await listCharacters();
  const taken = new Set(all.map((c) => c.name.toLowerCase()));
  const place = group === 'background';
  const { data } = await askJson<{ name: string; role: string; look: string; voice: string }>(await readDb(),
    place
      ? `Design a place for a family-friendly 3D animated story.\nThe creator wants: ${want}\nname: 2–3 words. role: one short line on what happens there. look: the full setting with time of day, light and 3–5 clear details (everything the creator mentions), under 280 characters, no people, no signs or text. voice: "none".\nNames already used: ${all.filter((c) => c.group === 'background').map((c) => c.name).join(', ') || 'none'}`
      : `Design an original character for a family-friendly 3D animated story series (Pixar-like style, Western setting, English names).\nThe creator wants: ${want}\n${story ? `The story: ${story}\n` : ''}name: a good, easy to remember name that fits (first name, or a title like "Mrs. Vale"). role: one short line on who they are in the stories. look: age, face, hair, clothes, shoes, one memorable detail and their usual expression, under 320 characters. Everything the creator mentions (an animal, an object, a colour) MUST be in the look. voice: female or male.\nNever a real person, a brand or a known cartoon character.\nNames already used: ${all.filter((c) => c.group !== 'background').map((c) => c.name).join(', ')}`,
    { type: 'OBJECT', properties: { name: { type: 'STRING' }, role: { type: 'STRING' }, look: { type: 'STRING' }, voice: { type: 'STRING' } }, required: ['name', 'role', 'look', 'voice'] }, { timeoutMs: 30_000 });
  const base = text(data.name, 34) || (place ? 'New place' : 'New character');
  let name = base;
  for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${base} ${k}`;
  const c = await createCharacter({ name, group, role: text(data.role, 200), look: text(data.look, 400), voice: place ? 'none' : data.voice === 'male' ? 'male' : 'female' });
  if (await imageCreds()) await drawPicture(c.id);
  return c;
}

/** "Generate missing" (after you confirm): makes the entries and a draft picture for each. Returns how many. */
export async function drawMissing(s: Script, l: ShotList | null): Promise<number> {
  const needs = needsOf(s, l, await listCharacters());
  const drafts = await listDrafts();
  let n = 0;
  for (const x of needs) {
    let id = x.id;
    if (!id) {
      const taken = new Set((await listCharacters()).map((c) => c.name.toLowerCase()));
      let name = x.name.slice(0, 36);
      for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${x.name.slice(0, 33)} ${k}`;
      if (x.kind === 'background') id = (await createCharacter({ name, group: 'background', voice: 'none', role: 'Story background', look: x.look })).id;
      else {
        const said = s.lines.filter((q) => q.name === x.name).slice(0, 3).map((q) => q.text).join(' ');
        const { data } = await askJson<{ role: string; look: string; voice: string }>(await readDb(), `Design a side character for a family-friendly 3D animated story.\nStory: ${s.title} — ${s.logline}\nName: ${x.name}\nThey say: ${said}\nrole: one short line on who they are. look: age, hair, face, clothes, shoes, under 300 characters. voice: female or male.`,
          { type: 'OBJECT', properties: { role: { type: 'STRING' }, look: { type: 'STRING' }, voice: { type: 'STRING' } }, required: ['role', 'look', 'voice'] }, { prefer: 'groq', timeoutMs: 60_000 });
        id = (await createCharacter({ name, group: 'npc', voice: data.voice === 'male' ? 'male' : 'female', role: data.role, look: data.look })).id;
      }
    }
    if (drafts[id] && drafts[id].state !== 'failed') continue;
    await drawPicture(id);
    n++;
  }
  return n;
}
