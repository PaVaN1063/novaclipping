// Lyric clips: how one clip looks and moves.
//
//  - Framing: a landscape song video is shown whole and sharp in a band across the middle,
//    over a blurred, brightened copy of itself, so nothing is stretched and no face is cut.
//    The band follows the faces sideways. Vertical videos fill the screen.
//  - Looks: bright colour grades only (no dark washes, no vignette), a soft glow on the
//    highlights and moving light leaks. Each part of a song gets a different look.
//  - Effects: on new lyric lines and big energy changes the picture punches in, flashes,
//    or a light streak sweeps across; strong beats give a soft light pulse.
//  - Lyrics: display fonts (a main and an accent font per clip), a glow behind the words,
//    words light up as they are sung, and every line is placed where no face is: top,
//    bottom, the sides, or the middle for the chorus, moving with the song's sections.
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import type { SongLine, SongMood } from './store';

// Lyrics are laid out on a 1080×1920 canvas; libass scales it to the output size.
const CW = 1080;
const CH = 1920;
const RES = process.env.SONG_RES === '1440' ? 1440 : 1080; // Full HD 1080×1920; SONG_RES=1440 for 1440×2560 (about 2× slower)
const OW = RES;
const OH = even((RES * 16) / 9);
const PRESET = process.env.SONG_PRESET || 'veryfast';
const FPS = 30;
const RENDER_LIMIT = 12 * 60_000; // one clip must render within 12 minutes
// the band (landscape videos) on the canvas: under the watermark, above the Shorts buttons
const BAND_TOP = 560;
const BAND_H = 820;

function even(n: number) {
  return Math.max(2, Math.round(n / 2) * 2);
}

export function run(cmd: string, args: string[], timeoutMs = 1_800_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn('nice', ['-n', '10', cmd, ...args]);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-3000)));
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.trim().split('\n').slice(-3).join(' ')}`)); });
  });
}

// ---------- looks ----------------------------------------------------------------------------

type Fx = 'punch' | 'flash' | 'sweep' | 'pulse';
export type Look = {
  id: string;
  name: string;
  grade: string; // ffmpeg colour filters: always lift, never crush the shadows
  bloom: number; // glow on the highlights (0–0.3)
  leak: [string, string, number] | null; // moving light colours + strength
  bg: [string, string, string]; // background colours when the song has no video
  hi: string; // colour of the sung words (RRGGBB)
  glow: string; // halo around the lyrics
  edge: string; // outline of the lyrics
  fx: Fx[];
  fonts: 'bold' | 'soft' | 'mixed';
};

const LOOKS: Record<string, Look> = {
  clean: {
    id: 'clean', name: 'Clean HD', grade: "eq=brightness=0.035:contrast=1.04:saturation=1.14,curves=all='0/0.03 0.5/0.535 1/1'",
    bloom: 0.12, leak: null, bg: ['0x6dd5ed', '0x2193b0', '0xb2fefa'], hi: 'FFE45C', glow: 'FFFFFF', edge: '1A1A2E', fx: ['punch', 'flash'], fonts: 'bold',
  },
  vivid: {
    id: 'vivid', name: 'Vivid Pop', grade: "eq=brightness=0.04:contrast=1.07:saturation=1.35,curves=all='0/0.03 0.5/0.54 1/1'",
    bloom: 0.18, leak: ['0xff5ec4', '0xffb347', 0.1], bg: ['0xff5ec4', '0xff9f43', '0xffe259'], hi: 'FFF04D', glow: 'FF3CAC', edge: '2B0A3D', fx: ['punch', 'flash', 'sweep', 'pulse'], fonts: 'bold',
  },
  neon: {
    id: 'neon', name: 'Neon Party', grade: "eq=brightness=0.035:contrast=1.08:saturation=1.45,colorbalance=rh=0.03:bh=0.06",
    bloom: 0.22, leak: ['0xff00e6', '0xffb300', 0.12], bg: ['0xff00e6', '0xff8a00', '0x7a5cff'], hi: 'FFF04D', glow: 'FFB300', edge: '1B0033', fx: ['flash', 'pulse', 'sweep', 'punch'], fonts: 'bold',
  },
  pastel: {
    id: 'pastel', name: 'Pastel Dream', grade: "curves=all='0/0.07 0.5/0.57 1/0.99',colorbalance=rh=0.04:gh=0.01:bh=0.05,eq=saturation=1.08",
    bloom: 0.2, leak: ['0xffc3e1', '0xffe6c7', 0.14], bg: ['0xffc3e1', '0xc9b6ff', '0xffe6c7'], hi: 'FF8FC7', glow: 'FFD1E8', edge: '5A2A4A', fx: ['sweep', 'punch'], fonts: 'soft',
  },
  // HDR Pop: deep, rich contrast with bright lifted shadows, strong clarity and vibrance, warm highlights and a soft
  // glow, so the picture looks like an HDR photo. No blue cast (the old Sky Blue look was taken out).
  hdr: {
    id: 'hdr', name: 'HDR Pop', grade: "curves=all='0/0.04 0.18/0.22 0.5/0.57 0.82/0.86 1/1',eq=contrast=1.1:saturation=1.2:brightness=0.02,colorbalance=rh=0.025:gh=0.01:bh=-0.015",
    bloom: 0.2, leak: ['0xfff0c8', '0xffb3d9', 0.1], bg: ['0xff9a8b', '0xffd86b', '0xff6ec4'], hi: 'FFE45C', glow: 'FFE3B0', edge: '3A1030', fx: ['punch', 'flash', 'sweep', 'pulse'], fonts: 'bold',
  },
  sunshine: {
    id: 'sunshine', name: 'Sunshine Leaks', grade: "curves=all='0/0.05 0.5/0.57 1/1',eq=saturation=1.2:brightness=0.03,colorbalance=rh=0.03:gh=0.02:bh=-0.01",
    bloom: 0.22, leak: ['0xffd86b', '0xff9a8b', 0.14], bg: ['0xffd86b', '0xff9a8b', '0xfff3b0'], hi: 'FFE66D', glow: 'FFB86B', edge: '4A2300', fx: ['sweep', 'flash', 'punch'], fonts: 'mixed',
  },
  golden: {
    id: 'golden', name: 'Golden Glow', grade: "curves=all='0/0.05 0.5/0.56 1/1',colorbalance=rh=0.04:gh=0.025:bh=-0.02,eq=saturation=1.12:brightness=0.03",
    bloom: 0.25, leak: ['0xfff1b8', '0xffc56b', 0.12], bg: ['0xfff1b8', '0xffc56b', '0xffe08a'], hi: 'FFE08A', glow: 'FFF3C4', edge: '4A2A00', fx: ['sweep', 'punch'], fonts: 'mixed',
  },
};

// HDR feel for all looks except the soft pastel one: local contrast ("clarity") and vibrance, then the look's own colours.
const HDR_CLARITY = ',unsharp=13:13:0.4:13:13:0,vibrance=intensity=0.4';
for (const l of Object.values(LOOKS)) if (l.id !== 'pastel') l.grade += HDR_CLARITY;

// Each part of a song gets the next look of its mood, so the 4 parts never look the same.
const MOOD_LOOKS: Record<SongMood, string[]> = {
  mass: ['vivid', 'neon', 'clean', 'sunshine'],
  party: ['neon', 'vivid', 'sunshine', 'clean'],
  love: ['pastel', 'sunshine', 'hdr', 'clean'],
  melody: ['pastel', 'hdr', 'clean', 'sunshine'],
  sad: ['hdr', 'pastel', 'clean', 'hdr'],
  devotional: ['golden', 'sunshine', 'clean', 'golden'],
  happy: ['sunshine', 'vivid', 'pastel', 'clean'],
};

export function lookFor(mood: SongMood | null, partN = 1): Look {
  const ids = MOOD_LOOKS[mood || 'melody'] || MOOD_LOOKS.melody;
  return LOOKS[ids[(Math.max(1, partN) - 1) % ids.length]];
}

/** The looks a song's parts use, for the Songs page. */
export function styleFor(mood: SongMood | null) {
  return Array.from(new Set((MOOD_LOOKS[mood || 'melody'] || MOOD_LOOKS.melody).map((id) => LOOKS[id].name))).join(' · ');
}

// ---------- fonts (Google Fonts, installed in the Dockerfile) --------------------------------

type Font = { f: string; size: number; w: number; upper?: boolean; bold?: boolean; italic?: boolean };
const LATIN_BOLD: Font[] = [
  { f: 'Anton', size: 104, w: 0.48, upper: true },
  { f: 'Bebas Neue', size: 122, w: 0.4, upper: true },
  { f: 'League Gothic', size: 128, w: 0.36, upper: true },
  { f: 'Oswald', size: 98, w: 0.5, upper: true, bold: true },
  { f: 'Alfa Slab One', size: 80, w: 0.68 },
  { f: 'Bungee', size: 74, w: 0.74, upper: true },
  { f: 'Righteous', size: 88, w: 0.6 },
  { f: 'Bangers', size: 102, w: 0.5, upper: true },
  { f: 'Luckiest Guy', size: 84, w: 0.62, upper: true },
  { f: 'Black Ops One', size: 80, w: 0.66, upper: true },
  { f: 'Bowlby One', size: 72, w: 0.76, upper: true },
  { f: 'Rubik Mono One', size: 64, w: 0.86, upper: true },
  { f: 'Stardos Stencil', size: 92, w: 0.56, upper: true, bold: true },
  { f: 'Poppins', size: 84, w: 0.64, bold: true },
];
const LATIN_SOFT: Font[] = [
  { f: 'Pacifico', size: 84, w: 0.62 },
  { f: 'Lobster', size: 94, w: 0.5 },
  { f: 'Kaushan Script', size: 90, w: 0.55 },
  { f: 'Yellowtail', size: 104, w: 0.46 },
  { f: 'Satisfy', size: 104, w: 0.45 },
  { f: 'Dancing Script', size: 104, w: 0.47, bold: true },
  { f: 'Abril Fatface', size: 90, w: 0.58 },
  { f: 'DM Serif Display', size: 94, w: 0.54 },
  { f: 'Playfair Display', size: 90, w: 0.56, italic: true, bold: true },
  { f: 'Shrikhand', size: 82, w: 0.66 },
  { f: 'Ultra', size: 72, w: 0.76 },
  { f: 'Permanent Marker', size: 86, w: 0.6 },
];
const NATIVE: Record<string, Font[]> = {
  te: [
    { f: 'Ramabhadra', size: 84, w: 0.62 }, { f: 'Mallanna', size: 92, w: 0.58 }, { f: 'Timmana', size: 94, w: 0.56 },
    { f: 'NTR', size: 88, w: 0.6 }, { f: 'Gidugu', size: 94, w: 0.56 }, { f: 'Suranna', size: 94, w: 0.56 },
    { f: 'Ravi Prakash', size: 98, w: 0.52 }, { f: 'Baloo Tammudu 2', size: 84, w: 0.62, bold: true }, { f: 'Anek Telugu', size: 90, w: 0.56, bold: true },
  ],
  hi: [
    { f: 'Yatra One', size: 86, w: 0.6 }, { f: 'Kalam', size: 90, w: 0.58, bold: true }, { f: 'Teko', size: 104, w: 0.46, bold: true },
    { f: 'Rozha One', size: 90, w: 0.58 }, { f: 'Modak', size: 82, w: 0.66 }, { f: 'Amita', size: 86, w: 0.6, bold: true }, { f: 'Baloo 2', size: 86, w: 0.6, bold: true },
  ],
  ta: [{ f: 'Baloo Thambi 2', size: 74, w: 0.7, bold: true }, { f: 'Catamaran', size: 76, w: 0.68, bold: true }],
  kn: [{ f: 'Baloo Tamma 2', size: 78, w: 0.66, bold: true }, { f: 'Anek Kannada', size: 84, w: 0.6, bold: true }],
};
const FALLBACK: Font = { f: 'Noto Sans', size: 78, w: 0.62, bold: true };

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A main font and an accent font (for the chorus) for one clip. */
export function fontsFor(look: Look, script: 'native' | 'roman', language: string, seed: string): { main: Font; accent: Font } {
  const h = hash(seed);
  const latin = script === 'roman' || language === 'en';
  if (!latin) {
    const pool = NATIVE[language] || [FALLBACK];
    const main = pool[h % pool.length];
    const accent = pool.length > 1 ? pool[(h + 1 + ((h >>> 8) % (pool.length - 1))) % pool.length] : main;
    return { main, accent };
  }
  const soft = look.fonts === 'soft' || (look.fonts === 'mixed' && h % 2 === 1);
  const a = soft ? LATIN_SOFT : LATIN_BOLD;
  const b = soft ? LATIN_BOLD : LATIN_SOFT;
  return { main: a[h % a.length], accent: b[(h >>> 5) % b.length] };
}

// ---------- faces and beats ------------------------------------------------------------------

type Box = [number, number, number, number]; // x, y, w, h (0–1 of the source frame)
type FaceTrack = { w: number; h: number; frames: { t: number; b: Box[] }[] };

const FACES_PY = path.join(process.cwd(), 'scripts', 'faces.py');

/** Faces in the clip, about 2 checks a second. No faces (or no detector) → empty list. */
async function findFaces(src: string, start: number, dur: number): Promise<FaceTrack | null> {
  try {
    const out = await run('python3', [FACES_PY, src, start.toFixed(2), dur.toFixed(2)], 600_000);
    const j = JSON.parse(out) as FaceTrack;
    return j && Array.isArray(j.frames) && j.w > 0 && j.h > 0 ? j : null;
  } catch (e) {
    console.error('[nova-songs] faces', e instanceof Error ? e.message : e);
    return null;
  }
}

/** Loudness every 50 ms → strong beats and the moments the energy jumps (drops, new sections). */
async function findBeats(src: string, start: number, dur: number): Promise<{ beats: number[]; lifts: number[] }> {
  const rate = 8000;
  const buf: Buffer = await new Promise((resolve, reject) => {
    const p = spawn('nice', ['-n', '10', 'ffmpeg', '-v', 'error', '-ss', start.toFixed(2), '-t', dur.toFixed(2), '-i', src, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', 'pipe:1']);
    const chunks: Buffer[] = [];
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg audio exited ${code}`))));
  }).catch(() => Buffer.alloc(0)) as Buffer;
  const win = rate / 20;
  const n = Math.floor(buf.length / 2 / win);
  if (n < 20) return { beats: [], lifts: [] };
  const rms: number[] = [];
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < win; k++) { const v = buf.readInt16LE((i * win + k) * 2) / 32768; s += v * v; }
    rms.push(Math.sqrt(s / win));
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const median = sorted[Math.floor(n / 2)];
  const beats: number[] = [];
  for (let i = 4; i < n; i++) {
    const before = (rms[i - 1] + rms[i - 2] + rms[i - 3] + rms[i - 4]) / 4;
    const t = i / 20;
    if (rms[i] > median * 1.05 && rms[i] > before * 1.45 && (!beats.length || t - beats[beats.length - 1] >= 0.32)) beats.push(t);
  }
  // energy lifts: the next 2 s are clearly louder than the last 2 s
  const lifts: number[] = [];
  const avg = (a: number, b: number) => { let s = 0; for (let i = a; i < b; i++) s += rms[i]; return s / Math.max(1, b - a); };
  for (let i = 40; i < n - 40; i += 2) {
    const t = i / 20;
    if (avg(i, i + 40) > avg(i - 40, i) * 1.4 && (!lifts.length || t - lifts[lifts.length - 1] >= 4)) lifts.push(t);
  }
  return { beats, lifts };
}

// ---------- layout ---------------------------------------------------------------------------

type Layout = {
  band: boolean; // landscape video in a band over its blurred copy
  fx: number; // where the crop sits sideways (0 = left, 1 = right)
  toCanvas: (b: Box) => Box | null; // a face box in canvas pixels
};

function layoutFor(faces: FaceTrack | null, srcW: number, srcH: number, hasVideo: boolean): Layout {
  if (!hasVideo || !srcW || !srcH) return { band: false, fx: 0.5, toCanvas: () => null };
  const aspect = srcW / srcH;
  const band = aspect * BAND_H >= CW * 1.02;
  // scale of the source on the canvas, and how much is left over sideways
  const s = band ? BAND_H / srcH : Math.max(CH / srcH, CW / srcW);
  const spare = Math.max(0, srcW * s - CW);
  // follow the faces: the biggest faces weigh the most
  let fx = 0.5;
  if (faces && spare > 0) {
    let sum = 0, wsum = 0;
    for (const fr of faces.frames) for (const b of fr.b) { const wt = b[2] * b[3]; sum += (b[0] + b[2] / 2) * wt; wsum += wt; }
    if (wsum > 0) {
      const cx = (sum / wsum) * srcW * s; // face centre on the scaled source
      fx = Math.min(1, Math.max(0, (cx - CW / 2) / spare));
    }
  }
  const top = band ? BAND_TOP : -Math.max(0, srcH * s - CH) * 0.45;
  const toCanvas = (b: Box): Box | null => {
    const x = b[0] * srcW * s - spare * fx;
    const y = top + b[1] * srcH * s;
    const w = b[2] * srcW * s;
    const h = b[3] * srcH * s;
    // a little bigger than the face itself (hair, chin, the slow zoom)
    return [x - w * 0.15, y - h * 0.25, w * 1.3, h * 1.45];
  };
  return { band, fx, toCanvas };
}

type Zone = { id: string; x: number; y: number; an: 4 | 5 | 6; width: number };
// Clear of the watermark (top, ~y 290) and the Shorts title and buttons (bottom, right).
const ZONES: Record<string, Zone> = {
  top: { id: 'top', x: CW / 2, y: 440, an: 5, width: 940 },
  bottom: { id: 'bottom', x: CW / 2, y: 1480, an: 5, width: 940 },
  center: { id: 'center', x: CW / 2, y: BAND_TOP + BAND_H / 2, an: 5, width: 940 },
  upperLeft: { id: 'upperLeft', x: 70, y: BAND_TOP + 190, an: 4, width: 640 },
  upperRight: { id: 'upperRight', x: CW - 70, y: BAND_TOP + 190, an: 6, width: 640 },
  lowerLeft: { id: 'lowerLeft', x: 70, y: BAND_TOP + BAND_H - 190, an: 4, width: 640 },
};
// the two spots a section's lines move between
const PAIRS: [string, string][] = [
  ['top', 'bottom'], ['upperLeft', 'lowerLeft'], ['bottom', 'top'], ['upperRight', 'lowerLeft'], ['upperLeft', 'upperRight'],
];
const FALLBACK_ZONES = ['top', 'bottom', 'upperLeft', 'upperRight', 'lowerLeft', 'center'];

function wrap(text: string, maxChars: number): string[] {
  const rows: string[] = [];
  let cur = '';
  for (const w of text.split(' ')) {
    if (cur && Array.from(cur + ' ' + w).length > maxChars) { rows.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) rows.push(cur);
  return rows;
}

function textBox(z: Zone, rows: string[], size: number, font: Font): Box {
  const bw = Math.min(z.width, Math.max(...rows.map((r) => Array.from(r).length)) * size * font.w);
  const bh = rows.length * size * 1.18;
  const x = z.an === 5 ? z.x - bw / 2 : z.an === 4 ? z.x : z.x - bw;
  return [x, z.y - bh / 2, bw, bh];
}

const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));

// ---------- lyrics (ASS) ---------------------------------------------------------------------

const ts = (s: number) => {
  const cs = Math.max(0, Math.round(s * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), sec = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
};
const bgr = (rgb: string, alpha = '00') => `&H${alpha}${rgb.slice(4, 6)}${rgb.slice(2, 4)}${rgb.slice(0, 2)}`;
const assText = (s: string) => s.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();

type Cue = { t: number; fx: Fx; strong: boolean };

/** Lyrics that move between face-free spots, plus the moments the picture reacts. */
function planLyrics(o: {
  lines: SongLine[]; all: SongLine[]; part: { start: number; end: number }; look: Look; fonts: { main: Font; accent: Font };
  latin: boolean; script: 'native' | 'roman'; layout: Layout; faces: FaceTrack | null; lifts: number[]; seed: number;
}) {
  const { look, fonts, layout } = o;
  const len = o.part.end - o.part.start;
  const repeats = new Map<string, number>();
  for (const l of o.all) repeats.set(norm(l.roman), (repeats.get(norm(l.roman)) || 0) + 1);
  const isChorus = (l: SongLine) => l.section === 'chorus' || l.section === 'hook' || (!l.section && (repeats.get(norm(l.roman)) || 0) > 1);
  const facesAt = (t0: number, t1: number): Box[] => {
    if (!o.faces) return [];
    const out: Box[] = [];
    for (const fr of o.faces.frames) if (fr.t >= t0 - 0.5 && fr.t <= t1 + 0.5) for (const b of fr.b) { const c = layout.toCanvas(b); if (c) out.push(c); }
    return out;
  };
  const style = (name: string, f: Font, size: number) =>
    `Style: ${name},${f.f},${size},${bgr(look.hi)},&H00FFFFFF,${bgr(look.edge)},${bgr(look.edge, '70')},${f.bold ? -1 : 0},${f.italic ? -1 : 0},0,0,100,100,0,0,1,5,3,5,40,40,0,1`;
  const glowStyle = (name: string, f: Font, size: number) =>
    `Style: ${name},${f.f},${size},&HFF000000,&HFF000000,${bgr(look.glow, '60')},&HFF000000,${f.bold ? -1 : 0},${f.italic ? -1 : 0},0,0,100,100,0,0,1,14,0,5,40,40,0,1`;
  const head = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${CW}`, `PlayResY: ${CH}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    style('Main', fonts.main, fonts.main.size), glowStyle('MainGlow', fonts.main, fonts.main.size),
    style('Accent', fonts.accent, fonts.accent.size), glowStyle('AccentGlow', fonts.accent, fonts.accent.size),
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const ev: string[] = [];
  const cues: Cue[] = [];
  const entries = ['pop', 'rise', 'blur', 'spread', 'drop'];
  let section = o.seed % PAIRS.length;
  let side = 0;
  let prev: { zone: Zone; x: number; y: number; chorus: boolean; end: number } | null = null;
  let fxTurn = o.seed;
  o.lines.forEach((l, i) => {
    let text = assText(o.script === 'roman' ? l.roman : l.native);
    if (!text) return;
    const next = o.lines[i + 1];
    const t0 = Math.max(0, l.start - o.part.start - 0.15);
    // a lyric leaves soon after it is sung: nothing stays on screen over music-only stretches
    const t1 = Math.min(len, next ? Math.min(next.start - o.part.start - 0.15, l.end - o.part.start + 0.5) : l.end - o.part.start + 0.5);
    if (t1 <= t0 + 0.2) return;
    const chorus = isChorus(l);
    const font = chorus ? fonts.accent : fonts.main;
    if (o.latin && font.upper) text = text.toUpperCase();
    // a new section: after a pause, when the chorus starts or ends, or when the energy jumps
    const lift = o.lifts.some((t) => t > t0 - 0.6 && t < t0 + 0.6);
    const newSection = !prev || t0 - prev.end > 1.2 || chorus !== prev.chorus || lift;
    if (prev && newSection) { section = (section + 1) % PAIRS.length; side = 0; }
    else if (prev && t1 - t0 >= 1.8) side = 1 - side; // long lines alternate inside the section
    const want = chorus ? 'center' : PAIRS[section][side];
    const faces = facesAt(t0, t1);
    // first choice, then the others; a spot that covers a face is never used if another is free
    let best: { zone: Zone; rows: string[]; size: number; hit: number } | null = null;
    for (const id of [want, ...PAIRS[section].filter((z) => z !== want), ...FALLBACK_ZONES.filter((z) => z !== want)]) {
      const zone = ZONES[id];
      if (layout.band && id === 'center' && !chorus) continue;
      let size = Math.round(font.size * (zone.an === 5 ? (chorus ? 1.1 : 1) : 0.86));
      let rows = wrap(text, Math.max(6, Math.floor(zone.width / (size * font.w))));
      if (rows.length > 3) { size = Math.round(size * 0.8); rows = wrap(text, Math.max(6, Math.floor(zone.width / (size * font.w)))); }
      const box = textBox(zone, rows, size, font);
      const hit = faces.reduce((s, f) => s + overlap(box, f), 0);
      if (!best || hit < best.hit) best = { zone, rows, size, hit };
      if (hit === 0) break;
    }
    const { zone, rows, size } = best!;
    const { x, y } = zone;
    // entrance: glide from the last spot when the lyrics move, else a small animation
    const moved = prev && prev.zone.id !== zone.id && t0 - prev.end < 0.6;
    const from = moved ? `\\move(${Math.round(prev!.x)},${Math.round(prev!.y)},${x},${y},0,280)` : `\\pos(${x},${y})`;
    const kind = entries[(i + o.seed) % entries.length];
    const anim = moved ? '' :
      kind === 'pop' ? '\\fscx122\\fscy122\\t(0,200,\\fscx100\\fscy100)' :
      kind === 'blur' ? '\\blur10\\t(0,240,\\blur0.6)' :
      kind === 'spread' ? '\\fsp24\\t(0,260,\\fsp0)' : '';
    const pos = !moved && (kind === 'rise' || kind === 'drop') ? `\\move(${x},${y + (kind === 'rise' ? 45 : -45)},${x},${y},0,240)` : from;
    const tags = `\\an${zone.an}${pos}\\fad(120,140)${anim}${size !== font.size ? `\\fs${size}` : ''}`;
    // each word lights up in its share of the line's time (longer words take longer)
    const total = Math.max(10, Math.round((l.end - l.start) * 100));
    const lead = Math.max(0, Math.round((l.start - o.part.start - t0) * 100));
    const all = rows.join(' ');
    const weightSum = all.split(' ').reduce((s, w) => s + Array.from(w).length + 1, 0);
    const kara = rows.map((r) => r.split(' ').map((w) => `{\\kf${Math.max(1, Math.round(((Array.from(w).length + 1) / weightSum) * total))}}${w}`).join(' ')).join('\\N');
    const st = chorus ? 'Accent' : 'Main';
    ev.push(`Dialogue: 0,${ts(t0)},${ts(t1)},${st}Glow,,0,0,0,,{${tags}\\blur12}${rows.join('\\N')}`);
    ev.push(`Dialogue: 1,${ts(t0)},${ts(t1)},${st},,0,0,0,,{${tags}}{\\k${lead}}${kara}`);
    // the picture reacts when a line starts (not the very first: the intro flash does that)
    if (prev) {
      const strong = newSection;
      const fx = strong ? (look.fx.includes('flash') ? 'flash' : look.fx[0]) : look.fx[fxTurn++ % look.fx.length];
      cues.push({ t: Math.max(0, l.start - o.part.start - 0.05), fx: fx === 'pulse' ? 'punch' : fx, strong });
    }
    prev = { zone, x, y, chorus, end: t1 };
  });
  return { ass: [...head, ...ev].join('\n') + '\n', cues };
}

// ---------- the picture ----------------------------------------------------------------------

const f3 = (n: number) => n.toFixed(3);
/** "a + b + c" of a decaying bump after each time: 1 at t, 0 after len seconds. */
function bumps(times: number[], amount: number, len: number) {
  if (!times.length) return '0';
  return times.map((t) => `${f3(amount)}*between(t,${f3(t)},${f3(t + len)})*(1-(t-${f3(t)})/${f3(len)})`).join('+');
}

async function makePng(file: string, w: number, h: number, alpha: string, rgb = 'r=255:g=255:b=255') {
  if (await fs.stat(file).catch(() => null)) return;
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=white:s=${w}x${h}:d=1,format=rgba,geq=${rgb}:a='${alpha}'`, '-frames:v', '1', file]);
}

/** Black bars baked into the video (film songs are often letterboxed): the area without them. */
async function findBars(src: string, start: number, dur: number, w: number, h: number) {
  const out = await new Promise<string>((resolve) => {
    const p = spawn('nice', ['-n', '10', 'ffmpeg', '-ss', (start + Math.max(0, dur / 2 - 4)).toFixed(2), '-t', '8', '-i', src, '-vf', 'fps=2,cropdetect=24:2:0', '-an', '-f', 'null', '-']);
    let err = '';
    p.stderr.on('data', (d) => (err = (err + d).slice(-20000)));
    p.on('error', () => resolve(''));
    p.on('close', () => resolve(err));
  });
  const counts = new Map<string, number>();
  for (const m of out.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)) counts.set(m[0], (counts.get(m[0]) || 0) + 1);
  const best = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
  const m = best?.match(/crop=(\d+):(\d+):(\d+):(\d+)/);
  if (!m) return null;
  const [cw, ch, cx, cy] = m.slice(1).map(Number);
  // only real bars (4%+ of the frame), and never a crop that leaves a sliver
  if (cw < w * 0.5 || ch < h * 0.5 || (cw > w * 0.96 && ch > h * 0.96)) return null;
  return { w: even(cw - 2), h: even(ch - 2), x: cx + 1, y: cy + 1 };
}

async function videoSize(src: string) {
  const out = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation', '-of', 'json', src], 60_000).catch(() => '{}');
  const j = JSON.parse(out) as { streams?: { width?: number; height?: number; side_data_list?: { rotation?: number }[] }[] };
  const st = j.streams?.[0];
  const rot = Math.abs(Number(st?.side_data_list?.[0]?.rotation) || 0) % 180 === 90;
  const w = Number(st?.width) || 0, h = Number(st?.height) || 0;
  return rot ? { w: h, h: w } : { w, h };
}

/** Render one lyric clip. */
/** Echo / reverb on the song's audio (ffmpeg only; no change to the timing, so the lyrics stay in sync). */
export function soundGraph(sound: string | undefined): string {
  const base = 'aresample=44100,aformat=channel_layouts=stereo';
  // wet = a copy with many short echoes (a room), mixed under the dry song
  const mix = (wet: string) => `${base},asplit=2[ad][aw];[aw]${wet}[awet];[ad][awet]amix=inputs=2:duration=first:dropout_transition=0,volume=2,alimiter=limit=0.95`;
  switch (sound) {
    case 'echo': return `${base},aecho=0.85:0.6:260|520:0.3|0.16,alimiter=limit=0.95`;
    case 'reverb': return mix('aecho=0.8:0.9:19|31|47|67|89|113:0.6|0.5|0.42|0.34|0.26|0.2,lowpass=f=7000,volume=0.55');
    case 'hall': return mix('aecho=0.8:0.9:37|71|113|157|211|277|353:0.6|0.52|0.44|0.37|0.3|0.24|0.18,lowpass=f=5500,volume=0.65');
    case 'dreamy': return mix('aecho=0.8:0.88:41|83|127|173|229|307:0.55|0.48|0.4|0.33|0.27|0.2,aecho=0.85:0.6:320|610:0.3|0.18,highpass=f=200,lowpass=f=4800,volume=0.55');
    default: return base;
  }
}

export async function renderLyricClip(o: {
  src: string; hasVideo: boolean; part: { first: number; last: number; start: number; end: number };
  lines: SongLine[]; look: Look; script: 'native' | 'roman'; language: string; seed: string; out: string; work: string; sound?: string;
}) {
  const { src, part, look, out, work } = o;
  const d = Math.min(60, part.end - part.start);
  const D = d.toFixed(2);
  const base = path.basename(out, '.mp4');
  const latin = o.script === 'roman' || o.language === 'en';
  const fonts = fontsFor(look, o.script, o.language, o.seed);
  const full = o.hasVideo ? await videoSize(src) : { w: 0, h: 0 };
  const [found, { beats, lifts }, bars] = await Promise.all([
    o.hasVideo ? findFaces(src, part.start, d) : Promise.resolve(null),
    findBeats(src, part.start, d),
    o.hasVideo && full.w ? findBars(src, part.start, d, full.w, full.h) : Promise.resolve(null),
  ]);
  // without the black bars: the picture's real size, and faces measured in it
  const size = bars ? { w: bars.w, h: bars.h } : full;
  const faces: FaceTrack | null = found && bars ? {
    w: bars.w, h: bars.h,
    frames: found.frames.map((fr) => ({ t: fr.t, b: fr.b.map((b): Box => [(b[0] * full.w - bars.x) / bars.w, (b[1] * full.h - bars.y) / bars.h, (b[2] * full.w) / bars.w, (b[3] * full.h) / bars.h]) })),
  } : found;
  const unbar = bars ? `crop=${bars.w}:${bars.h}:${bars.x}:${bars.y},` : '';
  const layout = layoutFor(faces, size.w, size.h, o.hasVideo && size.w > 0);
  const { ass, cues } = planLyrics({
    lines: o.lines.slice(part.first, part.last + 1), all: o.lines, part, look, fonts, latin, script: o.script, layout, faces, lifts, seed: hash(o.seed),
  });
  const assFile = path.join(work, `${base}.ass`);
  await fs.writeFile(assFile, ass, 'utf8');

  // effects: punch-ins on the band, white flashes, light sweeps, soft pulses on beats
  const punch = cues.filter((c) => c.fx === 'punch' || c.strong).map((c) => c.t);
  const flash = cues.filter((c) => c.fx === 'flash').map((c) => c.t);
  const sweep = cues.filter((c) => c.fx === 'sweep').map((c) => c.t);
  const busy = [...punch, ...flash, ...sweep];
  const pulse = look.fx.includes('pulse') ? beats.filter((b) => !busy.some((t) => Math.abs(t - b) < 0.5)).slice(0, 80) : [];
  const zoom = `(1+0.05*t/${D}+${bumps(punch, 0.06, 0.35)})`;
  const light = `${bumps(flash, 0.22, 0.28)}+${bumps(pulse, 0.045, 0.16)}`;

  const k = OW / CW;
  const bandH = even(BAND_H * k);
  const bandTop = even(BAND_TOP * k);
  const upscale = o.hasVideo && (layout.band ? bandH / size.h : OH / size.h) > 1.05;
  const clean = upscale ? 'hqdn3d=1.5:1.5:4:4,' : '';
  const sharpen = `unsharp=5:5:${upscale ? '0.75' : '0.35'}:3:3:0`;

  const inputs = ['-ss', part.start.toFixed(2), '-t', D, '-i', src];
  const g: string[] = [];
  let v: string;
  if (o.hasVideo && layout.band) {
    const mask = path.join(work, `band-${OW}.png`);
    const feather = Math.round(36 * k);
    await makePng(mask, OW, bandH, `255*min(1\\,min(Y\\,H-1-Y)/${feather})`);
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', D, '-i', mask);
    g.push(`[0:v]${unbar}fps=${FPS},setsar=1,split=2[s1][s2]`);
    g.push(`[s1]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,gblur=sigma=10,eq=brightness=0.07:saturation=1.35,scale=${OW}:${OH}:flags=bicubic,setsar=1[bg]`);
    g.push(`[s2]${clean}scale=w=-2:h='trunc(${bandH}*${zoom}/2)*2':eval=frame:flags=lanczos,crop=${OW}:${bandH}:x='(iw-ow)*${f3(layout.fx)}':y='(ih-oh)/2',${sharpen},setsar=1[bd]`);
    g.push(`[1:v]format=gray,setsar=1[mk];[bd][mk]alphamerge[bda]`);
    g.push(`[bg][bda]overlay=0:${bandTop}:format=auto:shortest=1[v0]`);
    v = 'v0';
  } else if (o.hasVideo) {
    const coverH = even(Math.max(OH, (OW * size.h) / Math.max(1, size.w)));
    g.push(`[0:v]${unbar}fps=${FPS},setsar=1,${clean}scale=w=-2:h='trunc(${coverH}*${zoom}/2)*2':eval=frame:flags=lanczos,crop=${OW}:${OH}:x='(iw-ow)*${f3(layout.fx)}':y='(ih-oh)*0.45',${sharpen},setsar=1[v0]`);
    v = 'v0';
  } else {
    g.push(`gradients=s=270x480:c0=${look.bg[0]}:c1=${look.bg[1]}:c2=${look.bg[2]}:nb_colors=3:x0=0:y0=0:x1=270:y1=480:speed=0.012:d=${D}:r=${FPS},scale=${OW}:${OH},setsar=1[v0]`);
    v = 'v0';
  }
  // bright grade + glow on the highlights (luma only, so colours stay true)
  g.push(`[${v}]${look.grade},format=yuv420p[gr]`);
  v = 'gr';
  if (look.bloom > 0) {
    g.push(`[${v}]split[ga][gb];[gb]scale=${even(OW / 4)}:${even(OH / 4)},curves=all='0/0 0.62/0 1/1',gblur=sigma=8,scale=${OW}:${OH},format=yuv420p[gl]`);
    g.push(`[ga][gl]blend=c0_mode=screen:c0_opacity=${look.bloom}:c1_mode=normal:c1_opacity=0:c2_mode=normal:c2_opacity=0[bl]`);
    v = 'bl';
  }
  if (look.leak) {
    const [c0, c1, a] = look.leak;
    g.push(`gradients=s=180x320:c0=${c0}:c1=${c1}:x0=0:y0=0:x1=180:y1=320:speed=0.03:d=${D}:r=${FPS},format=rgba,colorchannelmixer=aa=${a},scale=${OW}:${OH},format=yuva420p[lk]`);
    g.push(`[${v}][lk]overlay=0:0:format=yuv420:shortest=1[lv]`);
    v = 'lv';
  }
  if (sweep.length) {
    const sw = even(OW * 0.5);
    const streak = path.join(work, `streak-${OW}.png`);
    await makePng(streak, sw, OH, `150*pow(max(0\\,1-abs((X-W/2)+(Y-H/2)*0.35)/(W*0.22))\\,2)`);
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', D, '-i', streak);
    const idx = inputs.filter((x) => x === '-i').length - 1;
    const len = 0.6;
    const xs = sweep.map((t) => `between(t,${f3(t)},${f3(t + len)})*(${OW + sw}*(t-${f3(t)})/${len}+${100000 - sw})`).join('+');
    g.push(`[${idx}:v]format=rgba[sk];[${v}][sk]overlay=x='-100000+${xs}':y=0:eval=frame:format=yuv420:shortest=1[sv]`);
    v = 'sv';
  }
  // flashes and pulses, then a white flash in and a soft fade to white at the end
  g.push(`[${v}]eq=brightness='${light}':eval=frame,fade=t=in:st=0:d=0.35:color=white,fade=t=out:st=${Math.max(0, d - 0.5).toFixed(2)}:d=0.5:color=white[fx]`);
  const esc = assFile.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
  g.push(`[fx]ass='${esc}',format=yuv420p[vout]`);
  g.push(`[0:a]${soundGraph(o.sound)},afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, d - (o.sound && o.sound !== 'off' ? 1.8 : 1.2)).toFixed(2)}:d=${o.sound && o.sound !== 'off' ? 1.8 : 1.2}[aout]`);
  await run('ffmpeg', [
    '-y', '-v', 'error', ...inputs, '-filter_complex', g.join(';'), '-map', '[vout]', '-map', '[aout]', '-t', D,
    '-c:v', 'libx264', '-preset', PRESET, '-crf', '17', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-movflags', '+faststart', out,
  ], RENDER_LIMIT); // too slow = it fails, you restart it
  await fs.unlink(assFile).catch(() => {});
  return { look: look.name, font: fonts.main.f, faces: faces ? faces.frames.filter((f) => f.b.length).length : -1, band: layout.band };
}
