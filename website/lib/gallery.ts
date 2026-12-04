// Gallery: your gamer layout pictures (and short videos). Every Studio clip gets the next picture from Photos
// covering its top at full width, with the gameplay below (see layout.ts). The mouth marked on a picture talks
// with the narrator's voice. Videos are kept for later and not used on clips yet.
import { promises as fs } from 'fs';
import path from 'path';
import { STORAGE_DIR } from './store';

export type Kind = 'photos' | 'videos';
export type GalleryItem = { id: string; kind: Kind; name: string; size: number; at: string };
export type Mouth = { x: number; y: number; w: number }; // centre and width, as fractions of the picture
export type GallerySettings = { enabled: boolean; next: number; since: string | null; mouths: Record<string, Mouth> };

const ROOT = path.join(STORAGE_DIR, 'gallery');
export const MAX_BYTES: Record<Kind, number> = { photos: 6 * 1024 * 1024, videos: 4 * 1024 * 1024 }; // the web copy passes about 6 MB per call
const EXT: Record<string, { kind: Kind; ext: string }> = {
  'image/jpeg': { kind: 'photos', ext: 'jpg' }, 'image/png': { kind: 'photos', ext: 'png' }, 'image/webp': { kind: 'photos', ext: 'webp' },
  'video/mp4': { kind: 'videos', ext: 'mp4' }, 'video/webm': { kind: 'videos', ext: 'webm' }, 'video/quicktime': { kind: 'videos', ext: 'mov' },
};
export const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };

const dir = (k: Kind) => path.join(ROOT, k);
const settingsFile = path.join(ROOT, 'settings.json');
const safeId = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, '');

export async function getSettings(): Promise<GallerySettings> {
  const j = JSON.parse(await fs.readFile(settingsFile, 'utf8').catch(() => '{}')) as Partial<GallerySettings>;
  const mouths: Record<string, Mouth> = {};
  for (const [id, m] of Object.entries(j.mouths || {})) {
    if (m && [m.x, m.y, m.w].every((n) => Number.isFinite(n)) && m.x >= 0 && m.x <= 1 && m.y >= 0 && m.y <= 1 && m.w >= 0.03 && m.w <= 0.4) mouths[id] = { x: m.x, y: m.y, w: m.w };
  }
  return { enabled: j.enabled !== false, next: Math.max(0, Math.floor(Number(j.next) || 0)), since: typeof j.since === 'string' ? j.since : null, mouths };
}

async function write(s: GallerySettings) {
  await fs.mkdir(ROOT, { recursive: true });
  await fs.writeFile(settingsFile, JSON.stringify(s));
}

export async function saveSettings(p: { enabled?: boolean }) {
  const cur = await getSettings();
  await write({ ...cur, ...(p.enabled !== undefined ? { enabled: !!p.enabled } : {}) });
  return getSettings();
}

/** Mark where the mouth is on a picture (fractions 0–1), or clear it (w = 0). */
export async function setMouth(id: string, m: Mouth | null) {
  const cur = await getSettings();
  const mouths = { ...cur.mouths };
  if (m) mouths[safeId(id)] = m; else delete mouths[safeId(id)];
  await write({ ...cur, mouths });
}
export const mouthOf = async (id: string) => (await getSettings()).mouths[safeId(id)] || null;

/** Clips made from now on get the layout; the older ones stay as they are. */
export async function markSince() {
  const cur = await getSettings();
  if (!cur.since) await write({ ...cur, since: new Date().toISOString() });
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

export async function remove(kind: Kind, id: string) {
  await fs.unlink(path.join(dir(kind), safeId(id))).catch(() => {});
  if (kind === 'photos') await setMouth(id, null);
}

export function filePath(kind: Kind, id: string) {
  return path.join(dir(kind), safeId(id));
}

/** The next layout picture for a Studio clip (they take turns), or null when it is off / the folder is empty. */
export async function nextPhoto(): Promise<{ file: string } | null> {
  const s = await getSettings();
  if (!s.enabled) return null;
  const photos = (await list('photos')).sort((a, b) => a.id.localeCompare(b.id));
  if (!photos.length) return null;
  return { file: filePath('photos', photos[s.next % photos.length].id) };
}

/** Called once the clip got its picture: the next clip takes the next one. */
export async function advance() {
  const s = await getSettings();
  await write({ ...s, next: s.next + 1 }).catch(() => {});
}
