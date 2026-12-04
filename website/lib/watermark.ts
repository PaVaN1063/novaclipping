// Burns the channel watermark into finished clips on the VM, so every clip
// that can be posted already carries it. The clipping engine draws the text
// (Settings → watermark text on the engine); the result replaces the clip
// file and the clean copy is kept next to it as "<name>.nowm.mp4".
import { spawn } from 'child_process';
import { createWriteStream, promises as fs } from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
const STUDIO_API = (process.env.STUDIO_API_URL || 'http://backend:8000').replace(/\/+$/, '');
const STUDIO_OUTPUT = process.env.STUDIO_OUTPUT || '/studio-output';

export const CLEAN_SUFFIX = '.nowm.mp4';
const FAIL_SUFFIX = '.wmfail';
const MAX_TRIES = 3;

export function cleanCopy(file: string) {
  return file.replace(/\.mp4$/i, CLEAN_SUFFIX);
}

export async function isWatermarked(file: string) {
  return !!(await fs.stat(cleanCopy(file)).catch(() => null));
}

async function tries(file: string) {
  return Number((await fs.readFile(file + FAIL_SUFFIX, 'utf8').catch(() => '0')).split(':')[0]) || 0;
}

export async function gaveUp(file: string) {
  return (await tries(file)) >= MAX_TRIES;
}

export async function failReason(file: string) {
  const t = await fs.readFile(file + FAIL_SUFFIX, 'utf8').catch(() => '');
  return t.split(':').slice(1).join(':') || null;
}

/** Watermark one clip in place. Returns 'done', 'failed' or 'gave-up'. */
export async function burnWatermark(file: string): Promise<'done' | 'failed' | 'gave-up'> {
  if (await isWatermarked(file)) return 'done';
  if (await gaveUp(file)) return 'gave-up';
  const rel = path.relative(STUDIO_OUTPUT, file).split(path.sep);
  const tmp = file + '.wm-tmp';
  try {
    // Montages and lyric clips live outside the engine's folder: Nova draws the same
    // watermark itself (same text, picture, position, size and opacity from Settings).
    // Studio clips (the engine's folder) are finished here: the watermark goes at the bottom. (The gamer layout
    // is a later step, see layout.ts.) Other clips keep the position from Settings.
    const studio = rel.length === 2 && !rel[0].startsWith('..');
    if (studio) {
      await burnHere(file, tmp, true);
      await fs.rename(file, cleanCopy(file));
      await fs.rename(tmp, file);
      await fs.unlink(file + FAIL_SUFFIX).catch(() => {});
      return 'done';
    }
    if (rel.length !== 2 || rel[0].startsWith('..')) {
      await burnHere(file, tmp);
      await fs.rename(file, cleanCopy(file));
      await fs.rename(tmp, file);
      await fs.unlink(file + FAIL_SUFFIX).catch(() => {});
      return 'done';
    }
    const r = await fetch(`${STUDIO_API}/api/nova/watermark/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video_url: `/videos/${rel[0]}/${encodeURIComponent(rel[1])}` }),
      signal: AbortSignal.timeout(20 * 60_000),
    });
    if (!r.ok || !r.body) {
      const j = (await r.json().catch(() => ({}))) as { detail?: string };
      throw new Error(j.detail || `engine answered ${r.status}`);
    }
    await pipeline(Readable.fromWeb(r.body as never), createWriteStream(tmp));
    const st = await fs.stat(tmp);
    if (st.size < 10_000) throw new Error('watermarked file came back empty');
    await fs.rename(file, cleanCopy(file));
    await fs.rename(tmp, file);
    await fs.unlink(file + FAIL_SUFFIX).catch(() => {});
    return 'done';
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    const n = (await tries(file)) + 1;
    const msg = e instanceof Error ? e.message : String(e);
    await fs.writeFile(file + FAIL_SUFFIX, `${n}:${msg.slice(0, 200)}`).catch(() => {});
    console.error('[nova-watermark]', path.basename(file), msg);
    return n >= MAX_TRIES ? 'gave-up' : 'failed';
  }
}

// ---------- the same watermark, drawn here (for clips outside the engine's folder) -------------

type WmSettings = { text: string; position: string; size: number; opacity: number };

function overlayXY(position: string, margin: number): [string, string] {
  const m = String(margin);
  const at: Record<string, [string, string]> = {
    'top-center': ['(W-w)/2', 'H*0.15-h/2'],
    center: ['(W-w)/2', '(H-h)/2'],
    'bottom-center': ['(W-w)/2', 'H*0.85-h/2'],
    'top-left': [m, m],
    'top-right': [`W-w-${m}`, m],
    'bottom-left': [m, `H-h-${m}`],
    'bottom-right': [`W-w-${m}`, `H-h-${m}`],
  };
  return at[position] || at['top-center'];
}

function ff(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn('nice', ['-n', '10', 'ffmpeg', ...args]);
    let err = '';
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve(out) : reject(new Error(`ffmpeg exited ${c}: ${err.trim().split('\n').slice(-2).join(' ')}`))));
  });
}

async function videoSize(file: string): Promise<{ w: number; h: number }> {
  const out = await new Promise<string>((resolve, reject) => {
    const p = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]);
    let o = '';
    p.stdout.on('data', (d) => (o += d));
    p.on('error', reject);
    p.on('close', () => resolve(o));
  });
  const [w, h] = out.trim().split(',').map(Number);
  return { w: w || 1080, h: h || 1920 };
}
const videoWidth = async (file: string) => (await videoSize(file)).w;

/** The watermark picture + settings from the engine (the same ones normal clips get). */
export async function watermarkLayer(dir: string): Promise<{ png: string; s: WmSettings } | null> {
  const s = (await fetch(`${STUDIO_API}/api/nova/watermark/settings`, { signal: AbortSignal.timeout(20_000) }).then((r) => r.json())) as WmSettings;
  if (!s?.text?.trim()) throw new Error('No watermark text yet — type it in Settings → Watermark.');
  const q = new URLSearchParams({ text: s.text, size: String(s.size) });
  const r = await fetch(`${STUDIO_API}/api/nova/watermark/preview.png?${q}`, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`watermark picture: engine answered ${r.status}`);
  await fs.mkdir(dir, { recursive: true });
  const png = path.join(dir, `wm-${Date.now().toString(36)}.png`);
  await fs.writeFile(png, Buffer.from(await r.arrayBuffer()));
  return { png, s };
}

/** ffmpeg overlay graph for the watermark (input index of the picture given). */
export function watermarkGraph(inLabel: string, pngIndex: number, s: WmSettings, width: number, outLabel: string) {
  const [x, y] = overlayXY(s.position, Math.max(8, Math.round(width * 0.04)));
  // the engine's picture is drawn for a 1080-wide video: scale it for other widths
  const k = width / 1080;
  return `[${pngIndex}:v]format=rgba,scale=iw*${k.toFixed(4)}:-1,colorchannelmixer=aa=${s.opacity.toFixed(3)}[wmk];[${inLabel}][wmk]overlay=${x}:${y}:format=auto${outLabel ? `[${outLabel}]` : ''}`;
}

/** The Studio watermark (bottom) on a finished file, written to tmp. Used after the layout of a clip that was watermarked before. */
export async function burnBottom(file: string, tmp: string) {
  await burnHere(file, tmp, true);
}

async function burnHere(file: string, tmp: string, studio = false) {
  const dir = path.join(path.dirname(file), '.wm');
  const layer = await watermarkLayer(dir);
  if (!layer) throw new Error('No watermark set.');
  try {
    const w = await videoWidth(file);
    const s = studio ? { ...layer.s, position: 'bottom-center' } : layer.s; // Studio clips: watermark at the bottom
    const graph = `${watermarkGraph('0:v', 1, s, w, '')},format=yuv420p[v]`;
    await ff(['-y', '-v', 'error', '-i', file, '-i', layer.png, '-filter_complex', graph, '-map', '[v]', '-map', '0:a?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'copy', '-movflags', '+faststart', '-f', 'mp4', tmp]);
    const st = await fs.stat(tmp);
    if (st.size < 10_000) throw new Error('watermarked file came back empty');
  } finally {
    await fs.unlink(layer.png).catch(() => {});
  }
}
