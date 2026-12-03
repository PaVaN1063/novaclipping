// Clean Cuts thumbnails: every show has ONE base picture (made in Canva or anywhere, uploaded here).
// Nova writes "Episode N Part M" on it for each part and sends it to Instagram as the Reel's cover.
//
//  - A new show, or a new base picture, makes a sample ("Episode 1 Part 1") and asks you:
//    Approve / Try again (another look) / Reject (deletes only the generated thumbnail).
//  - No answer for AUTO_APPROVE_HOURS = it is approved by itself.
//  - Until it is approved, that show's parts wait (they are not scheduled without the cover you will get).
//  - After approval every part of the show uses the same design; only the numbers change.
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { signedMediaUrl } from './media';
import { readDb, STORAGE_DIR, updateDb, type Clip, type Db, type LibraryClip, type ShowThumb } from './store';

export const AUTO_APPROVE_HOURS = 6;
const ROOT = path.join(STORAGE_DIR, 'series', 'thumbs');
const FONTS = [
  '/usr/share/fonts/truetype/nova/LuckiestGuy-Regular.ttf',
  '/usr/share/fonts/truetype/nova/Bangers-Regular.ttf',
  '/usr/share/fonts/truetype/nova/BowlbyOne-Regular.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
];
// bright looks only (no dark ones): outline colour, and where the text sits (fraction of the height)
const LOOKS = [
  { line: '0xFF2E93', y1: 0.60, y2: 0.69 },
  { line: '0xFF8A00', y1: 0.60, y2: 0.69 },
  { line: '0x00B3A4', y1: 0.40, y2: 0.49 },
  { line: '0x2D7BFF', y1: 0.60, y2: 0.69 },
  { line: '0xA62DFF', y1: 0.40, y2: 0.49 },
];

export const emptyThumb = (): ShowThumb => ({ state: 'none', base: false, variant: 0, askedAt: null, baseAt: null, decidedBy: null });
const dirOf = (showId: string) => path.join(ROOT, showId.replace(/[^A-Za-z0-9_-]/g, ''));
const file = (showId: string, name: string) => path.join(dirOf(showId), name);
export const coverFile = (showId: string, libId: string) => path.join(dirOf(showId), 'covers', `${libId.replace(/[^A-Za-z0-9_-]/g, '')}.jpg`);

function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-y', '-v', 'error', ...args]);
    let err = '';
    p.stderr.on('data', (x) => (err = (err + x).slice(-4000)));
    const t = setTimeout(() => p.kill('SIGKILL'), 120_000);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (c) => { clearTimeout(t); c === 0 ? resolve() : reject(new Error(`ffmpeg: ${err.trim().split('\n').slice(-2).join(' ')}`)); });
  });
}

async function fontPath() {
  for (const f of FONTS) if (await fs.stat(f).catch(() => null)) return f;
  throw new Error('No font found on the server for the thumbnail text.');
}

/** The base picture with "Episode N" and "Part M" written on it (1080×1920, 9:16). */
export async function renderCover(showId: string, episode: number, part: number, variant: number, out: string, small = false) {
  const base = file(showId, 'base.jpg');
  if (!(await fs.stat(base).catch(() => null))) throw new Error('This show has no base picture yet.');
  const look = LOOKS[((variant % LOOKS.length) + LOOKS.length) % LOOKS.length];
  const font = await fontPath();
  const tmp = path.join(dirOf(showId), `txt-${Date.now().toString(36)}`);
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(tmp + '-1.txt', `EPISODE ${episode}`);
  await fs.writeFile(tmp + '-2.txt', `PART ${part}`);
  const txt = (n: number, size: number, y: number) =>
    `drawtext=fontfile='${font}':textfile='${tmp}-${n}.txt':fontsize=${size}:fontcolor=white:borderw=${Math.round(size / 9)}:bordercolor=${look.line}:x=(w-text_w)/2:y=h*${y}:shadowcolor=${look.line}:shadowx=0:shadowy=${Math.round(size / 14)}`;
  const vf = `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,${txt(1, 150, look.y1)},${txt(2, 210, look.y2)}${small ? ',scale=360:640' : ''}`;
  try {
    await ffmpeg(['-i', base, '-vf', vf, '-frames:v', '1', '-q:v', small ? '5' : '3', out]);
  } finally {
    await fs.unlink(tmp + '-1.txt').catch(() => {});
    await fs.unlink(tmp + '-2.txt').catch(() => {});
  }
}

async function makeSample(showId: string, variant: number) {
  await renderCover(showId, 1, 1, variant, file(showId, 'sample.jpg'));
  await renderCover(showId, 1, 1, variant, file(showId, 'sample-small.jpg'), true);
}

const patch = (showId: string, fn: (t: ShowThumb) => void) =>
  updateDb((d) => {
    const show = d.shows?.find((x) => x.id === showId);
    if (!show) return false;
    fn((show.thumb ||= emptyThumb()));
    return true;
  });

/** Save the base picture (a JPEG/PNG/WebP data URL from the browser) and ask for approval. */
export async function saveBase(showId: string, dataUrl: string) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) throw new Error('Choose a JPG, PNG or WebP picture.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 2_000) throw new Error('That picture is too small.');
  if (buf.length > 8 * 1024 * 1024) throw new Error('That picture is over 8 MB.');
  const db = await readDb();
  if (!db.shows?.some((s) => s.id === showId)) throw new Error('Show not found.');
  await fs.mkdir(dirOf(showId), { recursive: true });
  const src = file(showId, `upload.${m[1]}`);
  await fs.writeFile(src, buf);
  try {
    await ffmpeg(['-i', src, '-vf', "scale='min(2160,iw)':-2", '-frames:v', '1', '-q:v', '2', file(showId, 'base.jpg')]);
  } finally {
    await fs.unlink(src).catch(() => {});
  }
  // 9:16 preview of what will be used, and clear everything generated from an older picture
  await fs.rm(path.join(dirOf(showId), 'covers'), { recursive: true, force: true });
  await ffmpeg(['-i', file(showId, 'base.jpg'), '-vf', 'scale=360:640:force_original_aspect_ratio=increase,crop=360:640', '-frames:v', '1', '-q:v', '5', file(showId, 'base-small.jpg')]);
  await makeSample(showId, 0);
  await patch(showId, (t) => { Object.assign(t, { state: 'pending', base: true, variant: 0, askedAt: new Date().toISOString(), baseAt: new Date().toISOString(), decidedBy: null }); });
}

export async function decide(showId: string, action: 'approve' | 'retry' | 'reject') {
  const db = await readDb();
  const t = db.shows?.find((s) => s.id === showId)?.thumb;
  if (!t?.base) throw new Error('Upload the base picture first.');
  if (action === 'approve') {
    await patch(showId, (x) => { x.state = 'approved'; x.decidedBy = 'you'; });
  } else if (action === 'retry') {
    const variant = t.variant + 1;
    await fs.rm(path.join(dirOf(showId), 'covers'), { recursive: true, force: true });
    await makeSample(showId, variant);
    await patch(showId, (x) => { Object.assign(x, { state: 'pending', variant, askedAt: new Date().toISOString(), decidedBy: null }); });
  } else {
    // reject: only the generated thumbnails go; the base picture you uploaded stays
    await fs.rm(path.join(dirOf(showId), 'covers'), { recursive: true, force: true });
    await fs.unlink(file(showId, 'sample.jpg')).catch(() => {});
    await fs.unlink(file(showId, 'sample-small.jpg')).catch(() => {});
    await patch(showId, (x) => { Object.assign(x, { state: 'rejected', askedAt: null, decidedBy: 'you' }); });
  }
}

/** Not answered in time = approved. Called from the worker. */
export async function autoApproveDue() {
  const db = await readDb();
  for (const s of db.shows || []) {
    const t = s.thumb;
    if (t?.state === 'pending' && t.askedAt && Date.now() - Date.parse(t.askedAt) > AUTO_APPROVE_HOURS * 3600_000) {
      await patch(s.id, (x) => { x.state = 'approved'; x.decidedBy = 'auto'; });
    }
  }
}

/** Parts of a show wait while its thumbnail is waiting for your answer. */
export function thumbHolds(d: Db, c: LibraryClip) {
  return d.shows?.find((s) => s.id === c.episode?.showId)?.thumb?.state === 'pending';
}

/** Instagram cover link for a clip in the posting queue, or null (no thumbnail for this show). */
export async function coverUrlFor(db: Db, clip: Clip): Promise<string | null> {
  try {
    const lib = clip.libraryId ? db.library.find((l) => l.id === clip.libraryId) : null;
    if (!lib?.episode) return null;
    const show = db.shows?.find((s) => s.id === lib.episode!.showId);
    if (show?.thumb?.state !== 'approved') return null;
    const ep = db.episodes?.find((e) => e.id === lib.episode!.episodeId);
    if (!ep?.number) return null; // no episode number in the file name: nothing to write
    const out = coverFile(show.id, lib.id);
    if (!(await fs.stat(out).catch(() => null))) await renderCover(show.id, ep.number, lib.episode.part, show.thumb.variant, out);
    return signedMediaUrl(db, `${clip.id}.cover`);
  } catch (e) {
    console.error('[nova-thumbs] cover', e instanceof Error ? e.message : e);
    return null;
  }
}

/** What the Clean Cuts page shows for each show. Small pictures go inline. */
export async function thumbsState(db: Db) {
  const b64 = async (f: string) => {
    const b = await fs.readFile(f).catch(() => null);
    return b ? `data:image/jpeg;base64,${b.toString('base64')}` : null;
  };
  return Promise.all((db.shows || []).map(async (s) => {
    const t = s.thumb || emptyThumb();
    return {
      showId: s.id, state: t.state, hasBase: t.base, decidedBy: t.decidedBy,
      base: t.base ? await b64(file(s.id, 'base-small.jpg')) : null,
      sample: t.state === 'pending' || t.state === 'approved' ? await b64(file(s.id, 'sample-small.jpg')) : null,
      autoAt: t.state === 'pending' && t.askedAt ? new Date(Date.parse(t.askedAt) + AUTO_APPROVE_HOURS * 3600_000).toISOString() : null,
    };
  }));
}
