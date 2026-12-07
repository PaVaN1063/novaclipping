// Gallery: the Nova Girl pictures and short videos you upload. Clips from your Google Drive "My game" folder get
// one as a face cam on top (see layout.ts): narrated clips take a photo with the mouth marked (lip-sync),
// clips without narration take a video (looped) or a photo with a gentle idle motion. They take turns.
import { promises as fs } from 'fs';
import path from 'path';
import { STORAGE_DIR } from './store';

export type Kind = 'photos' | 'videos';
export type GalleryItem = { id: string; kind: Kind; name: string; size: number; at: string };
export type Mouth = { x: number; y: number; w: number }; // where her mouth is on the picture (0–1) and the box width
export type GallerySettings = { enabled: boolean; next: number; since: string | null; mouths: Record<string, Mouth> };

const ROOT = path.join(STORAGE_DIR, 'gallery');
export const MAX_BYTES: Record<Kind, number> = { photos: 6 * 1024 * 1024, videos: 60 * 1024 * 1024 }; // photos come in one call (shrunk in the browser); videos come in small chunks (the web copy passes about 6 MB per call)
const EXT: Record<string, { kind: Kind; ext: string }> = {
  'image/jpeg': { kind: 'photos', ext: 'jpg' }, 'image/png': { kind: 'photos', ext: 'png' }, 'image/webp': { kind: 'photos', ext: 'webp' },
  'video/mp4': { kind: 'videos', ext: 'mp4' }, 'video/webm': { kind: 'videos', ext: 'webm' }, 'video/quicktime': { kind: 'videos', ext: 'mov' },
};
export const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
const dir = (k: Kind) => path.join(ROOT, k);
const settingsFile = path.join(ROOT, 'settings.json');
const safeId = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, '');

async function readRaw(): Promise<Partial<GallerySettings>> {
  return JSON.parse(await fs.readFile(settingsFile, 'utf8').catch(() => '{}')) as Partial<GallerySettings>;
}
async function writeRaw(j: GallerySettings) {
  await fs.mkdir(ROOT, { recursive: true });
  await fs.writeFile(settingsFile, JSON.stringify(j));
}

export async function getSettings(): Promise<GallerySettings> {
  const j = await readRaw();
  const mouths: Record<string, Mouth> = {};
  for (const [k, v] of Object.entries(j.mouths || {})) {
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.w)) mouths[k] = { x: v.x, y: v.y, w: v.w };
  }
  return { enabled: j.enabled !== false, next: Math.max(0, Math.floor(Number(j.next) || 0)), since: typeof j.since === 'string' ? j.since : null, mouths };
}

export async function saveSettings(p: { enabled?: boolean }) {
  const cur = await getSettings();
  await writeRaw({ ...cur, ...(p.enabled !== undefined ? { enabled: !!p.enabled } : {}) });
  return getSettings();
}

/** Remember when the layout started: only Studio clips made after this get a layout. */
export async function markSince() {
  const cur = await getSettings();
  if (!cur.since) await writeRaw({ ...cur, since: new Date().toISOString() });
}

export async function setMouth(id: string, m: Mouth | null) {
  const cur = await getSettings();
  const mouths = { ...cur.mouths };
  if (m) mouths[safeId(id)] = { x: m.x, y: m.y, w: m.w }; else delete mouths[safeId(id)];
  await writeRaw({ ...cur, mouths });
}

export async function mouthOf(id: string): Promise<Mouth | null> {
  return (await getSettings()).mouths[safeId(id)] || null;
}

export async function list(kind: Kind): Promise<GalleryItem[]> {
  const names = await fs.readdir(dir(kind)).catch(() => [] as string[]);
  const out: GalleryItem[] = [];
  for (const n of names.sort()) {
    const st = await fs.stat(path.join(dir(kind), n)).catch(() => null);
    if (!st?.isFile()) continue;
    out.push({ id: n, kind, name: n.replace(/^[a-z0-9]+-/, '').replace(/\.[a-z0-9]+$/i, '') || n, size: st.size, at: st.mtime.toISOString() });
  }
  return out.reverse(); // newest first
}

/** Save an upload (a data URL from the browser). Photos are shrunk in the browser first. */
export async function saveUpload(dataUrl: string, name: string): Promise<GalleryItem> {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  const t = m ? EXT[m[1]] : null;
  if (!m || !t) throw new Error('Use a JPG, PNG or WebP picture, or an MP4, WebM or MOV video.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 1_000) throw new Error('That file is too small.');
  if (buf.length > MAX_BYTES[t.kind]) throw new Error(`That ${t.kind === 'photos' ? 'picture' : 'video'} is over ${MAX_BYTES[t.kind] / 1024 / 1024} MB.`);
  await fs.mkdir(dir(t.kind), { recursive: true });
  const label = safeId(name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/\s+/g, '-')).slice(0, 40) || 'gamer';
  const id = `${Date.now().toString(36)}-${label}.${t.ext}`;
  await fs.writeFile(path.join(dir(t.kind), id), buf);
  const st = await fs.stat(path.join(dir(t.kind), id));
  return { id, kind: t.kind, name: label, size: st.size, at: st.mtime.toISOString() };
}

/** One piece of a big video (base64). The last piece finishes the file. */
export async function saveChunk(uid: string, index: number, b64: string, mime: string, name: string, last: boolean): Promise<GalleryItem | null> {
  if (!/^[A-Za-z0-9]{6,40}$/.test(uid)) throw new Error('Bad upload.');
  const t = EXT[mime];
  if (!t || t.kind !== 'videos') throw new Error('Use an MP4, WebM or MOV video.');
  const tmpDir = path.join(ROOT, 'tmp');
  await fs.mkdir(tmpDir, { recursive: true });
  const part = path.join(tmpDir, `${uid}.part`);
  const buf = Buffer.from(b64, 'base64');
  if (index === 0) await fs.writeFile(part, buf); else await fs.appendFile(part, buf);
  const size = (await fs.stat(part).catch(() => null))?.size || 0;
  if (size > MAX_BYTES.videos) { await fs.unlink(part).catch(() => {}); throw new Error(`That video is over ${MAX_BYTES.videos / 1024 / 1024} MB.`); }
  if (!last) return null;
  if (size < 1_000) { await fs.unlink(part).catch(() => {}); throw new Error('That file is too small.'); }
  await fs.mkdir(dir('videos'), { recursive: true });
  const label = safeId(name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/\s+/g, '-')).slice(0, 40) || 'gamer';
  const id = `${Date.now().toString(36)}-${label}.${t.ext}`;
  await fs.rename(part, path.join(dir('videos'), id));
  return { id, kind: 'videos', name: label, size, at: new Date().toISOString() };
}

export async function remove(kind: Kind, id: string) {
  await fs.unlink(path.join(dir(kind), safeId(id))).catch(() => {});
  if (kind === 'photos') await setMouth(id, null).catch(() => {});
}

export function filePath(kind: Kind, id: string) {
  return path.join(dir(kind), safeId(id));
}

/** The next photo for a Studio clip (they take turns), or null when the layout is off / the folder is empty. */
export async function nextPhoto(): Promise<{ file: string } | null> {
  const s = await getSettings();
  if (!s.enabled) return null;
  const photos = (await list('photos')).sort((a, b) => a.id.localeCompare(b.id));
  if (!photos.length) return null;
  return { file: filePath('photos', photos[s.next % photos.length].id) };
}

/** The next character for a clip: your Gallery videos first (they take turns); no videos = your photos. */
export async function nextCharacter(photosFirst = false): Promise<{ file: string; kind: Kind; id: string } | null> {
  const s = await getSettings();
  if (!s.enabled) return null;
  for (const kind of (photosFirst ? ['photos', 'videos'] : ['videos', 'photos']) as Kind[]) {
    const items = (await list(kind)).sort((a, b) => a.id.localeCompare(b.id));
    if (items.length) { const it = items[s.next % items.length]; return { file: filePath(kind, it.id), kind, id: it.id }; }
  }
  return null;
}

/** Called once the clip got its picture: the next clip takes the next photo. */
export async function advance() {
  const s = await getSettings();
  await writeRaw({ ...s, next: s.next + 1 }).catch(() => {});
}
