// Campaign overlays: an image a clipping campaign requires on screen for the
// whole clip (a Twitch banner, a tournament logo). It is burned into the clip
// after the watermark, before the safety check and before anything can post.
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { DATA_DIR, type Campaign } from './store';

export const OVERLAY_DIR = path.join(DATA_DIR, 'overlays');
export type OverlayPos = 'full' | 'top' | 'bottom' | 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export const OVERLAY_POSITIONS: OverlayPos[] = ['full', 'top', 'bottom', 'center', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
const FAIL_SUFFIX = '.ovfail';
const MAX_TRIES = 3;

export const overlayPath = (c: Pick<Campaign, 'id'>) => path.join(OVERLAY_DIR, `${c.id}.png`);

/** PNG / WebP / JPEG, by the file's first bytes. */
export function imageKind(b: Uint8Array): 'png' | 'webp' | 'jpg' | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return 'webp';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  return null;
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let out = '';
    let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(err.split('\n').filter(Boolean).slice(-2).join(' ') || `${cmd} exited ${code}`)); });
  });
}

/** Save an uploaded overlay as PNG (keeps transparency; JPEG/WebP are converted). */
export async function saveOverlay(campaignId: string, data: Uint8Array): Promise<void> {
  const kind = imageKind(data);
  if (!kind) throw new Error('Upload a PNG, WebP or JPG image.');
  await fs.mkdir(OVERLAY_DIR, { recursive: true });
  const dst = path.join(OVERLAY_DIR, `${campaignId}.png`);
  if (kind === 'png') { await fs.writeFile(dst, data); return; }
  const src = path.join(OVERLAY_DIR, `${campaignId}.upload.${kind}`);
  await fs.writeFile(src, data);
  try { await run('ffmpeg', ['-y', '-v', 'error', '-i', src, '-frames:v', '1', dst], 60_000); }
  finally { await fs.unlink(src).catch(() => {}); }
}

async function videoSize(file: string): Promise<{ w: number; h: number }> {
  const out = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', file], 30_000);
  const [w, h] = out.trim().split('x').map(Number);
  if (!w || !h) throw new Error('Could not read the clip size.');
  return { w, h };
}

/** Overlay filter: "full" stretches over the frame; edges fit the width (or `size`% of it). */
function filter(pos: OverlayPos, w: number, h: number, sizePct: number): string {
  if (pos === 'full') return `[1:v]scale=${w}:${h}[ov];[0:v][ov]overlay=0:0:format=auto[v]`;
  const ow = Math.round((w * Math.max(10, Math.min(100, sizePct))) / 100 / 2) * 2;
  const m = Math.round(w * 0.03);
  const xy: Record<Exclude<OverlayPos, 'full'>, string> = {
    top: `(main_w-overlay_w)/2:${m}`,
    bottom: `(main_w-overlay_w)/2:main_h-overlay_h-${m}`,
    center: '(main_w-overlay_w)/2:(main_h-overlay_h)/2',
    'top-left': `${m}:${m}`,
    'top-right': `main_w-overlay_w-${m}:${m}`,
    'bottom-left': `${m}:main_h-overlay_h-${m}`,
    'bottom-right': `main_w-overlay_w-${m}:main_h-overlay_h-${m}`,
  };
  return `[1:v]scale=${ow}:-2[ov];[0:v][ov]overlay=${xy[pos]}:format=auto[v]`;
}

async function tries(file: string) {
  return Number((await fs.readFile(file + FAIL_SUFFIX, 'utf8').catch(() => '0')).split(':')[0]) || 0;
}

/** Burn the campaign overlay into a clip in place. */
export async function burnOverlay(file: string, camp: Campaign): Promise<'done' | 'failed' | 'gave-up'> {
  const img = overlayPath(camp);
  if (!(await fs.stat(img).catch(() => null))) return 'failed';
  if ((await tries(file)) >= MAX_TRIES) return 'gave-up';
  const tmp = file.replace(/\.mp4$/i, '') + '.ov-tmp.mp4';
  try {
    const { w, h } = await videoSize(file);
    const pos = (camp.overlayPos || 'full') as OverlayPos;
    await run('ffmpeg', [
      // A still image: overlay keeps showing its one frame for the whole clip.
      '-y', '-v', 'error', '-i', file, '-i', img,
      '-filter_complex', filter(pos, w, h, camp.overlaySize || 100),
      '-map', '[v]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'copy', '-movflags', '+faststart', tmp,
    ], 20 * 60_000);
    const st = await fs.stat(tmp);
    if (st.size < 10_000) throw new Error('the overlaid clip came back empty');
    await fs.rename(tmp, file);
    await fs.unlink(file + FAIL_SUFFIX).catch(() => {});
    return 'done';
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    const n = (await tries(file)) + 1;
    const msg = e instanceof Error ? e.message : String(e);
    await fs.writeFile(file + FAIL_SUFFIX, `${n}:${msg.slice(0, 200)}`).catch(() => {});
    console.error('[nova-overlay]', path.basename(file), msg);
    return n >= MAX_TRIES ? 'gave-up' : 'failed';
  }
}
