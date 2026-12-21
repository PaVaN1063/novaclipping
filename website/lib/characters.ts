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

// Characters you confirmed in chat: their name, role, look and voice (added once).
const SEED_FLAG = path.join(ROOT, '.seeded-cast-1');
type Known = Omit<Character, 'id' | 'images' | 'createdAt'>;
const CONFIRMED: Known[] = [
  { name: 'Leo', group: 'main', voice: 'male', role: 'The underestimated hero: looks ordinary, turns out rich, kind or successful',
    look: 'About 20, boyish face, messy dark-brown hair with a soft fringe, light freckles, hazel eyes, slim; plain black t-shirt, dark blue jeans, white sneakers, black watch; calm half-smile' },
  { name: 'Victoria Hale', group: 'main', voice: 'female', role: 'The snob / ex-girlfriend: judges people by money, gets shocked at the end',
    look: 'About 24, bold glamorous look: auburn hair in a sleek high ponytail, green eyes, winged eyeliner, red lipstick, gold hoops; fitted red knee-length dress, black heels, small black designer bag; smug smirk' },
];
// The rest of the planned cast: used when their pictures are imported (see below).
const PLANNED: Known[] = [
  { name: 'Brad Sterling', group: 'main', voice: 'male', role: 'The show-off: flexes cars, keys and watches, always gets embarrassed',
    look: 'About 26, swept-back light-brown hair, tanned; dark green polo with the collar up, beige chinos, brown loafers, silver watch, aviator sunglasses on his shirt; cocky grin' },
  { name: 'Richard Blake', group: 'main', voice: 'male', role: 'Rich but lonely businessman, sometimes the secret owner', look: '' },
  { name: 'Meera', group: 'main', voice: 'female', role: 'The kind heroine: simple life, rich in love, quietly strong', look: '' },
  { name: 'Ethan', group: 'main', voice: 'male', role: 'Meera’s loving husband: big heart, simple job', look: '' },
  { name: 'Lily', group: 'main', voice: 'female', role: 'Meera and Ethan’s little daughter', look: '' },
  { name: 'Max', group: 'main', voice: 'male', role: 'Meera and Ethan’s little son', look: '' },
  { name: 'Grandma Rose', group: 'main', voice: 'female', role: 'The hidden-rich grandma: looks simple, owns the store or company', look: '' },
  { name: 'Mr. Hayes', group: 'npc', voice: 'male', role: 'Building / hotel manager who does the reveals', look: '' },
  { name: 'Chloe', group: 'npc', voice: 'female', role: 'Rude salesgirl / receptionist', look: '' },
  { name: 'Officer Mike', group: 'npc', voice: 'male', role: 'Security guard / police', look: '' },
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

// ---------- pictures sent with the deploy ------------------------------------------------------
// website/import/characters/<main|npc|background>/<Name>/<expression>.png  (or <group>/<Name>.png = the base picture)
// is copied to the VM with every deploy (it is not on GitHub). New pictures are added to that character
// (made if missing) once; a picture you later delete on the site is not added again.
const IMPORT_DIR = path.join(process.cwd(), 'import', 'characters');
const IMPORTED = path.join(ROOT, '.imported.json');
const IMG_EXT = /\.(png|jpe?g|webp)$/i;
type GI = { __novaCharImport?: boolean };
async function importPictures() {
  const gi = globalThis as unknown as GI;
  if (gi.__novaCharImport) return; // once per start (each deploy starts the website again)
  gi.__novaCharImport = true;
  const found: { group: Group; name: string; label: string; file: string }[] = [];
  for (const group of GROUPS) {
    const dir = path.join(IMPORT_DIR, group);
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.isFile() && IMG_EXT.test(entry.name)) found.push({ group, name: entry.name.replace(IMG_EXT, ''), label: 'base', file: path.join(dir, entry.name) });
      else if (entry.isDirectory()) {
        for (const f of await fs.readdir(path.join(dir, entry.name)).catch(() => [] as string[])) {
          if (!IMG_EXT.test(f)) continue;
          const label = f.replace(IMG_EXT, '').toLowerCase().trim();
          found.push({ group, name: entry.name, label: EXPRESSIONS.includes(label) ? label : 'base', file: path.join(dir, entry.name, f) });
        }
      }
    }
  }
  if (!found.length) return;
  const done = new Set<string>(JSON.parse(await fs.readFile(IMPORTED, 'utf8').catch(() => '[]')) as string[]);
  const list = await readAll();
  let changed = false;
  for (const f of found) {
    const st = await fs.stat(f.file).catch(() => null);
    const key = `${f.group}/${f.name}/${path.basename(f.file)}:${st?.size}`;
    if (!st || done.has(key) || st.size > MAX_IMAGE * 2) continue;
    const name = text(f.name, 40);
    let c = list.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!c) {
      const known = [...CONFIRMED, ...PLANNED].find((k) => k.name.toLowerCase() === name.toLowerCase());
      c = { id: newId(), name, group: known?.group || f.group, voice: known?.voice || 'none', role: known?.role || '', look: known?.look || '', images: [], createdAt: new Date().toISOString() };
      list.push(c);
    }
    await fs.mkdir(path.join(ROOT, c.id), { recursive: true });
    const ext = path.extname(f.file).toLowerCase().replace('.jpeg', '.jpg');
    const file = `${Date.now().toString(36)}-${f.label}${ext}`;
    await fs.copyFile(f.file, path.join(ROOT, c.id, file));
    c.images.push({ file, label: f.label, at: new Date().toISOString(), size: st.size });
    done.add(key);
    changed = true;
  }
  if (changed) await writeAll(list);
  await fs.writeFile(IMPORTED, JSON.stringify([...done]));
}

export async function listCharacters(): Promise<Character[]> {
  await seedOnce();
  await importPictures().catch((e) => console.error('[nova-characters] import', e));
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
