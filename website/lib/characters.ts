// Gallery → Faceless: the cast of the animated story series.
//
// Each character has a folder on the VM (storage/clips/characters/<id>/) with its pictures, one
// per expression (happy, sad, crying, shocked…), plus a name, a short description, its group
// (main character, NPC, or a background / scene) and which cloned voice speaks for it
// (all girls: the female voice, all boys: the male voice). The Stories studio uses them to
// write the scripts and the Flow prompts.
import { promises as fs } from 'fs';
import path from 'path';
import { newId, STORAGE_DIR } from './store';

export type Group = 'main' | 'npc' | 'background';
export type Voice = 'female' | 'male' | 'none';
export type CharImage = { file: string; label: string; at: string; size: number };
export type Character = {
  id: string;
  name: string;
  group: Group;
  role: string; // one line: who they are in the stories
  look: string; // how they look / what they wear
  voice: Voice;
  images: CharImage[];
  createdAt: string;
};

export const GROUPS: Group[] = ['main', 'npc', 'background'];
export const VOICES: Voice[] = ['female', 'male', 'none'];
export const EXPRESSIONS = ['base', 'happy', 'smiling', 'sad', 'crying', 'shocked', 'angry', 'smug', 'thinking', 'tired', 'laughing', 'close-up'];
export const MAX_IMAGE = 6 * 1024 * 1024; // one picture per call (shrunk in the browser first)
const MIME_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
export const EXT_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

const ROOT = path.join(STORAGE_DIR, 'characters');
const INDEX = path.join(ROOT, 'index.json');
const safe = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, '');
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

async function readAll(): Promise<Character[]> {
  const j = JSON.parse(await fs.readFile(INDEX, 'utf8').catch(() => '[]')) as Character[];
  return Array.isArray(j) ? j : [];
}
async function writeAll(list: Character[]) {
  await fs.mkdir(ROOT, { recursive: true });
  const tmp = `${INDEX}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(list, null, 1));
  await fs.rename(tmp, INDEX);
}

// Characters you confirmed in chat are added once (names, roles, looks, voices); you upload their pictures.
const SEED_FLAG = path.join(ROOT, '.seeded-cast-1');
const CONFIRMED: Omit<Character, 'id' | 'images' | 'createdAt'>[] = [
  { name: 'Leo', group: 'main', voice: 'male', role: 'The underestimated hero: looks ordinary, turns out rich, kind or successful',
    look: 'About 20, boyish face, messy dark-brown hair with a soft fringe, light freckles, hazel eyes, slim; plain black t-shirt, dark blue jeans, white sneakers, black watch; calm half-smile' },
  { name: 'Victoria Hale', group: 'main', voice: 'female', role: 'The snob / ex-girlfriend: judges people by money, gets shocked at the end',
    look: 'About 24, bold glamorous look: auburn hair in a sleek high ponytail, green eyes, winged eyeliner, red lipstick, gold hoops; fitted red knee-length dress, black heels, small black designer bag; smug smirk' },
];
async function seedOnce() {
  if (await fs.stat(SEED_FLAG).catch(() => null)) return;
  const list = await readAll();
  for (const c of CONFIRMED) {
    if (list.some((x) => x.name.toLowerCase() === c.name.toLowerCase())) continue;
    const id = newId();
    await fs.mkdir(path.join(ROOT, id), { recursive: true });
    list.push({ id, ...c, images: [], createdAt: new Date().toISOString() });
  }
  await writeAll(list);
  await fs.writeFile(SEED_FLAG, new Date().toISOString());
}

export async function listCharacters(): Promise<Character[]> {
  await seedOnce();
  return (await readAll()).sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.name.localeCompare(b.name));
}

type Fields = { name?: unknown; group?: unknown; role?: unknown; look?: unknown; voice?: unknown };
function clean(f: Fields, base?: Character) {
  const name = f.name === undefined ? base?.name || '' : text(f.name, 40);
  if (!name) throw new Error('Give the character a name.');
  const group = (f.group === undefined ? base?.group : f.group) as Group;
  if (!GROUPS.includes(group)) throw new Error('Pick Main character, NPC or Background.');
  const voice = (f.voice === undefined ? base?.voice || 'none' : f.voice) as Voice;
  if (!VOICES.includes(voice)) throw new Error('Pick the female voice, the male voice or no voice.');
  return { name, group, voice, role: f.role === undefined ? base?.role || '' : text(f.role, 200), look: f.look === undefined ? base?.look || '' : text(f.look, 400) };
}

export async function createCharacter(f: Fields): Promise<Character> {
  const list = await readAll();
  const v = clean(f);
  if (list.some((c) => c.name.toLowerCase() === v.name.toLowerCase())) throw new Error(`There is already a character called ${v.name}.`);
  const c: Character = { id: newId(), ...v, images: [], createdAt: new Date().toISOString() };
  await fs.mkdir(path.join(ROOT, c.id), { recursive: true });
  await writeAll([...list, c]);
  return c;
}

export async function updateCharacter(id: string, f: Fields): Promise<Character> {
  const list = await readAll();
  const c = list.find((x) => x.id === id);
  if (!c) throw new Error('Character not found.');
  const v = clean(f, c);
  if (list.some((x) => x.id !== id && x.name.toLowerCase() === v.name.toLowerCase())) throw new Error(`There is already a character called ${v.name}.`);
  Object.assign(c, v);
  await writeAll(list);
  return c;
}

export async function deleteCharacter(id: string) {
  const list = await readAll();
  if (!list.some((x) => x.id === id)) return;
  await fs.rm(path.join(ROOT, safe(id)), { recursive: true, force: true }).catch(() => {});
  await writeAll(list.filter((x) => x.id !== id));
}

/** Add a picture (a data URL from the browser) with its expression label. */
export async function addImage(id: string, dataUrl: string, label: string): Promise<CharImage> {
  const list = await readAll();
  const c = list.find((x) => x.id === id);
  if (!c) throw new Error('Character not found.');
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) throw new Error('Use a PNG, JPG or WebP picture.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 1_000) throw new Error('That picture is too small.');
  if (buf.length > MAX_IMAGE) throw new Error(`That picture is over ${MAX_IMAGE / 1024 / 1024} MB.`);
  const tag = safe((text(label, 30) || 'base').toLowerCase().replace(/\s+/g, '-')) || 'base';
  const file = `${Date.now().toString(36)}-${tag}.${MIME_EXT[m[1]]}`;
  await fs.mkdir(path.join(ROOT, c.id), { recursive: true });
  await fs.writeFile(path.join(ROOT, c.id, file), buf);
  const img: CharImage = { file, label: text(label, 30) || 'base', at: new Date().toISOString(), size: buf.length };
  c.images = [...c.images, img];
  await writeAll(list);
  return img;
}

export async function updateImage(id: string, file: string, label: string) {
  const list = await readAll();
  const img = list.find((x) => x.id === id)?.images.find((i) => i.file === file);
  if (!img) throw new Error('Picture not found.');
  img.label = text(label, 30) || 'base';
  await writeAll(list);
}

export async function deleteImage(id: string, file: string) {
  const list = await readAll();
  const c = list.find((x) => x.id === id);
  if (!c) return;
  await fs.unlink(path.join(ROOT, safe(id), safe(file))).catch(() => {});
  c.images = c.images.filter((i) => i.file !== file);
  await writeAll(list);
}

export function imagePath(id: string, file: string) {
  return path.join(ROOT, safe(id), safe(file));
}
