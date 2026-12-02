// Songs page: full video songs → lyric clips.
//
//  1. A song comes from Drive (Nova Clipping / <channel> / Songs / Raw) or an upload.
//  2. Gemini listens to it once and writes every SUNG line with its time, in the song's
//     own script (Telugu, Hindi…) and in English letters (Tinglish, Hinglish), plus the
//     language and the mood. Music-only parts have no lines, so they are never used.
//  3. Nova picks 4 parts of up to 60 s (chorus first), cutting only between lines.
//  4. Each part is made in every version: Telugu song → Telugu + Tinglish, Hindi song →
//     Hindi + Hinglish, English song → English. 4 parts × 2 = 8 clips.
//  5. The look (background, font, colours) follows the mood; lyric clips have their own
//     fonts and backgrounds, never the ones normal clips use. Words light up as they are sung.
//  6. The clips wait for your OK on the Songs page, then join the posting plan, with the
//     two versions of a part at least 2 days apart.
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { deleteGeminiFile, uploadToGemini } from './ai';
import { children, download, findRoot, isFolder, isVideo, makeFolder, moveFile, type DriveItem } from './gdrive';
import { askJson } from './llm';
import { sendMail } from './mail';
import { APP_URL } from './role';
import { emptySafety } from './safety';
import { newId, readDb, SONG_MOODS, STORAGE_DIR, updateDb, type Db, type LibraryClip, type Song, type SongLine, type SongMood, type SongPart } from './store';

const SONG_DIR = path.join(STORAGE_DIR, 'songs');
const OUT_DIR = path.join(SONG_DIR, 'clips');
const PARTS = 4;
const MAX_CLIP = 60;
const MAX_TRIES = 3;
const KEEP_SOURCE = 7 * 86_400_000; // the song file stays 7 days so lyric fixes can re-make clips
const SCAN_EVERY = 30 * 60_000;
const W = 1080;
const H = 1920;

type G = { __songBusy?: boolean; __songScanAt?: number };
const g = globalThis as unknown as G;

// ---------- looks (one per mood) -------------------------------------------------------------
//
// The song's own video fills the screen; on top of it, layers by mood: a colour grade, a slow
// zoom, a moving light wash in the mood's colours, film grain or beat bars, a vignette and a
// soft dark fade behind the lyrics. Lyric fonts are their own (never the normal clip fonts).
type Look = {
  name: string;
  c0: string; c1: string; // light-wash colours
  grade: string; // colour grade for the mood (eq gamma per colour)
  wash: number; // opacity of the light wash
  grain: boolean; bars: boolean;
  hi: string; // colour of the sung word (RRGGBB)
  font: string; italic?: boolean; // English letters
  teFont: string; hiFont: string; // Telugu / Hindi letters
  size: number;
};
const LOOKS: Record<SongMood, Look> = {
  love: { name: 'Pink glow · grain', c0: '0xff5f9e', c1: '0x6a11cb', grade: 'gamma_r=1.08:gamma_b=1.05', wash: 0.24, grain: true, bars: false, hi: 'FFD6EC', font: 'Pacifico', teFont: 'Mallanna', hiFont: 'Kalam', size: 76 },
  sad: { name: 'Blue night · grain', c0: '0x0f2027', c1: '0x2c5364', grade: 'gamma_r=0.95:gamma_b=1.12:saturation=0.95', wash: 0.30, grain: true, bars: false, hi: '9CD3FF', font: 'Playfair Display', italic: true, teFont: 'Noto Sans Telugu', hiFont: 'Noto Sans Devanagari', size: 74 },
  mass: { name: 'Fire · beat bars', c0: '0xff4b1f', c1: '0x1a0000', grade: 'gamma_r=1.12:gamma_g=1.02:gamma_b=0.9', wash: 0.22, grain: false, bars: true, hi: 'FFD000', font: 'Anton', teFont: 'Ramabhadra', hiFont: 'Yatra One', size: 92 },
  party: { name: 'Neon · beat bars', c0: '0xff3cf0', c1: '0x0072ff', grade: 'gamma_r=1.05:gamma_b=1.08', wash: 0.22, grain: false, bars: true, hi: 'FF3CF0', font: 'Poppins', teFont: 'Ramabhadra', hiFont: 'Yatra One', size: 84 },
  melody: { name: 'Soft dream · grain', c0: '0xf8cdda', c1: '0x1d2b64', grade: 'gamma_r=1.03:gamma_b=1.04', wash: 0.20, grain: true, bars: false, hi: 'FFE9A8', font: 'Dancing Script', teFont: 'Mallanna', hiFont: 'Kalam', size: 84 },
  devotional: { name: 'Golden light', c0: '0xf7971e', c1: '0x8e0e00', grade: 'gamma_r=1.1:gamma_g=1.04:gamma_b=0.9', wash: 0.24, grain: false, bars: false, hi: 'FFF3B0', font: 'Montserrat', teFont: 'Ramabhadra', hiFont: 'Kalam', size: 78 },
  happy: { name: 'Sunny glow', c0: '0xf9d423', c1: '0xff4e50', grade: 'gamma_r=1.05:gamma_g=1.04', wash: 0.20, grain: false, bars: false, hi: 'FFFFFF', font: 'Poppins', teFont: 'Ramabhadra', hiFont: 'Yatra One', size: 80 },
};
export const lookFor = (mood: SongMood | null) => LOOKS[mood || 'melody'];

/** The versions a song is made in. */
export function versionsFor(language: string | null, languageName: string | null): { version: string; label: string; script: 'native' | 'roman' }[] {
  const lang = (language || 'en').toLowerCase();
  if (lang === 'en') return [{ version: 'en', label: 'English', script: 'native' }];
  if (lang === 'te') return [{ version: 'te', label: 'Telugu', script: 'native' }, { version: 'te-en', label: 'Tinglish', script: 'roman' }];
  if (lang === 'hi') return [{ version: 'hi', label: 'Hindi', script: 'native' }, { version: 'hi-en', label: 'Hinglish', script: 'roman' }];
  const n = languageName || lang.toUpperCase();
  return [{ version: lang, label: n, script: 'native' }, { version: `${lang}-en`, label: `${n} (English letters)`, script: 'roman' }];
}

// ---------- small helpers ---------------------------------------------------------------------

function run(cmd: string, args: string[], timeoutMs = 1_200_000): Promise<string> {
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

export async function probe(file: string) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,disposition:format=duration', '-of', 'json', file], 60_000);
  const j = JSON.parse(out) as { streams?: { codec_type?: string; width?: number; disposition?: { attached_pic?: number } }[]; format?: { duration?: string } };
  // an mp3 with album art has a "video" stream that is just one picture
  const v = j.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  return { video: !!v, duration: Number(j.format?.duration) || 0, audio: !!j.streams?.some((s) => s.codec_type === 'audio') };
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
const mailSafe = (subject: string, text: string) => sendMail({ subject, text }).catch((e) => console.error('[nova-songs] mail', e));

async function setSong(id: string, patch: Partial<Song>) {
  await updateDb((d) => {
    const s = (d.songs ||= []).find((x) => x.id === id);
    if (s) Object.assign(s, patch, { at: new Date().toISOString() });
  });
}

// ---------- 1. listening: lyrics, language, mood ----------------------------------------------

const lyricSchema = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    movie: { type: 'STRING' },
    language: { type: 'STRING' },
    languageName: { type: 'STRING' },
    mood: { type: 'STRING', enum: SONG_MOODS },
    lines: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { start: { type: 'NUMBER' }, end: { type: 'NUMBER' }, native: { type: 'STRING' }, roman: { type: 'STRING' } },
        required: ['start', 'end', 'native', 'roman'],
      },
    },
  },
  required: ['title', 'language', 'mood', 'lines'],
};

async function listen(song: Song, work: string, duration: number) {
  const db = await readDb();
  const key = db.secrets.gemini.apiKey;
  if (!key) throw new Error('Add your Gemini key in Settings — Nova uses Gemini to write the lyrics.');
  const audio = path.join(work, 'audio.mp3');
  await run('ffmpeg', ['-y', '-i', song.file!, '-vn', '-ac', '1', '-ar', '22050', '-b:a', '64k', audio]);
  const f = await uploadToGemini(key, audio, `song-${song.id}.mp3`);
  try {
    const prompt = [
      `Listen to this whole song (${Math.round(duration)} seconds).`,
      'Return:',
      '- title: the song’s name if you recognise it, otherwise a short name from its hook line. movie: the film or album if you know it, else empty.',
      '- language: te (Telugu), hi (Hindi), en (English) or another 2-letter code; languageName: the language in English.',
      `- mood: one of ${SONG_MOODS.join(', ')} (mass = high-energy hero song; melody = soft and calm).`,
      '- lines: EVERY sung line in order. start and end in seconds from the start of the audio, precise to 0.1 s (start = when the first word begins, end = when the last word ends).',
      '  Leave out parts that are only music. Keep each line short (at most about 8 words; split longer phrases). A repeated chorus is listed every time it is sung.',
      '  native = the words exactly as sung, in the song’s own script (Telugu script for Telugu, Devanagari for Hindi, English as is).',
      '  roman = the same words in English letters the way people type them on phones (Tinglish / Hinglish), e.g. "nuvvante naaku istam". For English songs roman = native.',
    ].join('\n');
    const r = await askJson<{ title: string; movie?: string; language: string; languageName?: string; mood: SongMood; lines: SongLine[] }>(
      db, prompt, lyricSchema, { video: { uri: f.uri, mimeType: f.mimeType || 'audio/mpeg' }, timeoutMs: 300_000 },
    );
    const lines = (r.data.lines || [])
      .map((l) => ({ start: Number(l.start), end: Number(l.end), native: String(l.native || '').trim(), roman: String(l.roman || l.native || '').trim() }))
      .filter((l) => l.native && Number.isFinite(l.start) && Number.isFinite(l.end) && l.end > l.start && l.start >= 0 && l.start < duration)
      .map((l) => ({ ...l, end: Math.min(l.end, duration, l.start + 15) }))
      .sort((a, b) => a.start - b.start);
    // no overlaps: a line ends where the next one starts
    for (let i = 0; i < lines.length - 1; i++) if (lines[i].end > lines[i + 1].start) lines[i].end = Math.max(lines[i].start + 0.3, lines[i + 1].start);
    if (lines.length < 4) throw new Error('Nova could not hear enough singing in this video (is it a song?).');
    const mood = SONG_MOODS.includes(r.data.mood) ? r.data.mood : 'melody';
    return {
      title: String(r.data.title || '').slice(0, 80) || null,
      movie: String(r.data.movie || '').slice(0, 80) || null,
      language: String(r.data.language || 'en').toLowerCase().slice(0, 5),
      languageName: String(r.data.languageName || '').slice(0, 30) || null,
      mood,
      lines,
    };
  } finally {
    void Promise.resolve(deleteGeminiFile(key, f.name)).catch(() => {});
    await fs.unlink(audio).catch(() => {});
  }
}

// ---------- 2. picking the parts -------------------------------------------------------------

/**
 * Up to 4 different parts of at most 60 s, cut only between lines and never across a long
 * music break. The chorus (lines that are sung more than once) scores highest and comes first.
 */
export function pickParts(lines: SongLine[], duration: number, want = PARTS): SongPart[] {
  if (!lines.length) return [];
  const seen = new Map<string, number>();
  for (const l of lines) seen.set(norm(l.roman), (seen.get(norm(l.roman)) || 0) + 1);
  const cands: SongPart[] = [];
  for (let i = 0; i < lines.length; i++) {
    let j = i;
    while (j + 1 < lines.length && lines[j + 1].end - lines[i].start <= MAX_CLIP - 2.5 && lines[j + 1].start - lines[j].end < 5) j++;
    const len = lines[j].end - lines[i].start;
    if (len < 12 && lines.length > 6) continue;
    let chorus = 0;
    for (let k = i; k <= j; k++) if ((seen.get(norm(lines[k].roman)) || 0) > 1) chorus++;
    const sectionStart = i === 0 || lines[i].start - lines[i - 1].end >= 1.5;
    const score = chorus * 3 + Math.min(len, 55) / 8 + (sectionStart ? 3 : 0);
    cands.push({ n: 0, first: i, last: j, start: lines[i].start, end: lines[j].end, score });
  }
  cands.sort((a, b) => b.score - a.score);
  const sig = (p: SongPart) => new Set(lines.slice(p.first, p.last + 1).map((l) => norm(l.roman)));
  const pick = (strict: boolean, out: SongPart[]) => {
    for (const c of cands) {
      if (out.length >= want) break;
      if (out.some((p) => c.start < p.end + 0.5 && p.start < c.end + 0.5)) continue; // overlaps in time
      if (strict) {
        const s = sig(c);
        const same = out.some((p) => { const q = sig(p); let n = 0; s.forEach((x) => q.has(x) && n++); return n / Math.max(1, s.size) > 0.6; });
        if (same) continue; // the same chorus again
      }
      out.push(c);
    }
    return out;
  };
  const parts = pick(false, pick(true, []));
  return parts.map((p, i) => {
    const a = Math.max(0, p.start - 0.5);
    return { ...p, n: i + 1, start: a, end: Math.min(duration, p.end + 1.2, a + MAX_CLIP) };
  });
}

// ---------- 3. making one clip ---------------------------------------------------------------

const ts = (s: number) => {
  const cs = Math.max(0, Math.round(s * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), sec = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
};
const bgr = (rgb: string) => `&H00${rgb.slice(4, 6)}${rgb.slice(2, 4)}${rgb.slice(0, 2)}`;
const assText = (s: string) => s.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();

/** Karaoke subtitles: the line being sung (words light up), the next line dimmed below it, the song name on top. */
export function lyricAss(lines: SongLine[], part: { first: number; last: number; start: number; end: number }, look: Look, script: 'native' | 'roman', language: string) {
  const font = script === 'roman' || language === 'en' ? look.font : language === 'te' ? look.teFont : language === 'hi' ? look.hiFont : 'Noto Sans';
  const latin = font === look.font;
  const size = latin ? look.size : Math.round(look.size * 0.9);
  const y = 1290; // lower part of the screen, over the dark fade (the watermark stays on top)
  const italic = latin && look.italic ? -1 : 0;
  const head = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Cur,${font},${size},${bgr(look.hi)},&H00FFFFFF,&H00101010,&H96000000,-1,${italic},0,0,100,100,0,0,1,5,3,5,80,80,0,1`,
    `Style: Next,${font},${Math.round(size * 0.62)},&H8CFFFFFF,&H8CFFFFFF,&H90000000,&H00000000,0,${italic},0,0,100,100,0,0,1,2,0,5,100,100,0,1`,
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const ev: string[] = [];
  const len = part.end - part.start;
  for (let i = part.first; i <= part.last; i++) {
    const l = lines[i];
    const text = assText(script === 'roman' ? l.roman : l.native);
    if (!text) continue;
    const next = i < part.last ? lines[i + 1] : null;
    const t0 = Math.max(0, l.start - part.start - 0.15);
    const t1 = Math.min(len, next ? Math.min(next.start - part.start - 0.15, l.end - part.start + 1.2) : l.end - part.start + 1.0);
    if (t1 <= t0 + 0.2) continue;
    // each word lights up in its share of the line's time (longer words take longer)
    const words = text.split(' ');
    const weights = words.map((w) => Array.from(w).length + 1);
    const sum = weights.reduce((a, b) => a + b, 0);
    const total = Math.max(10, Math.round((l.end - l.start) * 100));
    const lead = Math.max(0, Math.round((l.start - part.start - t0) * 100));
    const k = words.map((w, n) => `{\\kf${Math.max(1, Math.round((weights[n] / sum) * total))}}${w}`).join(' ');
    ev.push(`Dialogue: 1,${ts(t0)},${ts(t1)},Cur,,0,0,0,,{\\pos(${W / 2},${y})\\fad(140,120)}{\\k${lead}}${k}`);
    if (next) {
      const nt = assText(script === 'roman' ? next.roman : next.native);
      if (nt) ev.push(`Dialogue: 0,${ts(t0)},${ts(t1)},Next,,0,0,0,,{\\pos(${W / 2},${y + Math.round(size * 2.6)})\\fad(140,120)}${nt}`);
    }
  }
  return [...head, ...ev].join('\n') + '\n';
}

/** Render one lyric clip: the song video full screen + mood layers + karaoke lyrics. */
export async function renderLyricClip(o: {
  src: string; hasVideo: boolean; part: { start: number; end: number }; look: Look; ass: string; out: string; work: string;
}) {
  const { src, part, look, out, work } = o;
  const d = Math.min(MAX_CLIP, part.end - part.start);
  const D = d.toFixed(2);
  const base = path.basename(out, '.mp4');
  const assFile = path.join(work, `${base}.ass`);
  await fs.writeFile(assFile, o.ass, 'utf8');
  // one picture for the dark fade behind the lyrics, a little at the top, and the vignette
  const fade = path.join(work, 'fade.png');
  if (!(await fs.stat(fade).catch(() => null))) {
    const lower = '0.78*clip((Y/H-0.48)/0.4\\,0\\,1)';
    const top = '0.35*clip((0.14-Y/H)/0.14\\,0\\,1)';
    const vig = '0.55*clip((hypot((X/W-0.5)*2\\,(Y/H-0.5)*2)/1.414-0.55)/0.45\\,0\\,1)';
    await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', `color=black:s=${W}x${H}:d=1,format=rgba,geq=r=0:g=0:b=0:a='255*max(max(${lower}\\,${top})\\,${vig})'`, '-frames:v', '1', fade]);
  }
  const inputs = ['-ss', part.start.toFixed(2), '-t', D, '-i', src, '-loop', '1', '-framerate', '30', '-t', D, '-i', fade];
  const wash = `gradients=s=270x480:c0=${look.c0}:c1=${look.c1}:x0=0:y0=0:x1=270:y1=480:speed=0.02:d=${D}:r=30,format=rgba,colorchannelmixer=aa=${look.wash},scale=${W}:${H},format=yuva420p`;
  const parts: string[] = [];
  if (o.hasVideo) {
    // the song video, filling the frame, slowly zooming in, graded for the mood
    parts.push(`[0:v]fps=30,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},` +
      `scale=w='${W}*(1+0.06*t/${D})':h=-2:eval=frame,crop=${W}:${H},setsar=1,` +
      `eq=saturation=1.15:contrast=1.06:brightness=-0.03:${look.grade}[v1]`);
  } else {
    parts.push(`gradients=s=540x960:c0=${look.c0}:c1=${look.c1}:x0=0:y0=0:x1=540:y1=960:speed=0.015:d=${D}:r=30,scale=${W}:${H},setsar=1[v1]`);
  }
  parts.push(`${wash}[wash];[v1][wash]overlay=0:0:format=yuv420[v2]`);
  let last = 'v2';
  let audio = '[0:a]';
  if (look.bars) {
    parts.push(`[0:a]asplit[av][ab];[av]showcqt=s=${W}x300:r=30:bar_v=8:sono_h=0:axis=0,colorkey=black:0.15:0.1,format=rgba,colorchannelmixer=aa=0.55,format=yuva420p,setsar=1[fq];[${last}][fq]overlay=0:${H - 300}:format=yuv420:shortest=1[v3]`);
    last = 'v3';
    audio = '[ab]';
  }
  parts.push(`[1:v]format=yuva420p[fd];[${last}][fd]overlay=0:0:format=yuv420:shortest=1[v4]`);
  last = 'v4';
  parts.push(`[${last}]${look.grain ? 'noise=alls=6:allf=t' : 'null'}[v5]`);
  const esc = assFile.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
  parts.push(`[v5]ass='${esc}',format=yuv420p[vout]`);
  parts.push(`${audio}aresample=44100,aformat=channel_layouts=stereo,afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, d - 1.2).toFixed(2)}:d=1.2[aout]`);
  await run('ffmpeg', [
    '-y', ...inputs, '-filter_complex', parts.join(';'), '-map', '[vout]', '-map', '[aout]', '-t', D,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-r', '30', '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', out,
  ]);
  await fs.unlink(assFile).catch(() => {});
}

// ---------- titles ---------------------------------------------------------------------------

async function titlesFor(song: Song, parts: SongPart[]) {
  const db = await readDb();
  const schema = { type: 'OBJECT', properties: { parts: { type: 'ARRAY', items: { type: 'OBJECT', properties: { title: { type: 'STRING' }, description: { type: 'STRING' }, hashtags: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['title', 'description', 'hashtags'] } } }, required: ['parts'] };
  const prompt = [
    `Lyric video Shorts of the song “${song.title || song.name}”${song.movie ? ` from ${song.movie}` : ''} (${song.languageName || song.language}, mood: ${song.mood}).`,
    ...parts.map((p) => `Part ${p.n}: “${song.lines.slice(p.first, p.last + 1).map((l) => l.roman).join(' / ').slice(0, 220)}”`),
    'For EACH part, in ENGLISH only: a title of 35–60 characters with the song name and a feeling hook (e.g. "Nuvvunte Chalu Lyrics 🎵 This Line Hits Different"), at most one emoji, no hashtags;',
    'a 1–2 sentence description ending with "Follow for daily lyric edits!"; and 5–7 hashtags without spaces including #lyrics, #shorts and the language songs tag (e.g. #telugusongs).',
  ].join('\n');
  try {
    const r = await askJson<{ parts: { title: string; description: string; hashtags: string[] }[] }>(db, prompt, schema);
    return parts.map((_, i) => r.data.parts?.[i]);
  } catch {
    return parts.map(() => undefined);
  }
}

// ---------- the whole song -------------------------------------------------------------------

async function makeClips(songId: string, only: number[] | null) {
  let song = (await readDb()).songs?.find((s) => s.id === songId);
  if (!song?.file) throw new Error('The song file is gone (kept 7 days) — add the song again.');
  const work = path.join(SONG_DIR, `.work-${song.id}`);
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(OUT_DIR, { recursive: true });
  try {
    const info = await probe(song.file);
    if (!song.lines.length) {
      await setSong(song.id, { state: 'listening', step: 'Listening to the song and writing the lyrics…', hasVideo: info.video, duration: Math.round(info.duration) });
      const heard = await listen(song, work, info.duration);
      const parts = pickParts(heard.lines, info.duration);
      if (!parts.length) throw new Error('No part of the song was long enough for a clip.');
      await setSong(song.id, { ...heard, style: lookFor(heard.mood).name, parts });
      song = (await readDb()).songs!.find((s) => s.id === songId)!;
    }
    const look = lookFor(song.mood);
    const versions = versionsFor(song.language, song.languageName);
    const parts = song.parts.filter((p) => !only || only.includes(p.n));
    const total = parts.length * versions.length;
    await setSong(song.id, { state: 'making', made: 0, total, style: look.name, step: `Making clip 1/${total}` });
    const words = await titlesFor(song, parts);
    let made = 0;
    for (let pi = 0; pi < parts.length; pi++) {
      const p = parts[pi];
      for (const v of versions) {
        await setSong(song.id, { step: `Making clip ${made + 1}/${total} · part ${p.n} · ${v.label}` });
        const out = path.join(OUT_DIR, `${song.id}-p${p.n}-${v.version}-${Date.now().toString(36)}.mp4`);
        const ass = lyricAss(song.lines, p, look, v.script, (song.language || 'en').toLowerCase());
        await renderLyricClip({ src: song.file!, hasVideo: song.hasVideo, part: p, look, ass, out, work });
        const st = await fs.stat(out);
        const t = words[pi];
        const base = (t?.title || `${song.title || song.name} Lyrics 🎵`).replace(/#[\p{L}\p{N}_]+/gu, '').trim();
        const title = versions.length > 1 ? `${base} (${v.label})` : base;
        await updateDb((d) => {
          // a lyric fix replaces the old clip of this part + version (unless it was already posted)
          for (const old of d.library) {
            if (old.song?.songId === song!.id && old.song.part === p.n && old.song.version === v.version && !['posted', 'scheduled', 'deleted'].includes(old.status)) {
              old.status = 'deleted'; old.statusAt = new Date().toISOString(); old.line = null;
              if (old.file) void fs.unlink(old.file).catch(() => {});
              old.file = null;
            }
          }
          const clip: LibraryClip = {
            id: newId(), projectId: songsProject(d), jobId: '', studioJobId: '', index: 2000 + p.n * 10 + versions.indexOf(v),
            title: title.slice(0, 100),
            description: (t?.description || `${song!.title || 'Song'} lyrics${song!.movie ? ` from ${song!.movie}` : ''}. Follow for daily lyric edits!`).slice(0, 2000),
            hashtags: (t?.hashtags || ['#lyrics', '#shorts', '#songlyrics']).map((h) => '#' + String(h).replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '').toLowerCase()).filter((h) => h.length > 2).slice(0, 8),
            file: out, preview: null, size: st.size, duration: Math.round((p.end - p.start) * 10) / 10,
            viralScore: Math.max(60, 82 - (p.n - 1) * 4),
            status: 'approval', statusAt: new Date().toISOString(), createdAt: new Date().toISOString(), scheduledFor: null, postedAt: null,
            postedTo: [], postClipId: null, autoPosted: false,
            // You decided to post songs and handle claims yourself: every song clip waits for your OK instead of the copyright check.
            safety: { ...emptySafety(), status: 'done', verdict: 'warn', reasons: ['Song clip — the label may claim it. It posts only after your OK.'], override: true, checkedAt: new Date().toISOString() },
            narration: 'skipped',
            song: { songId: song!.id, part: p.n, version: v.version, label: v.label },
          };
          d.library.push(clip);
        });
        made++;
        await setSong(song.id, { made });
      }
    }
    await setSong(song.id, { state: 'done', step: null, error: null, doneAt: new Date().toISOString(), redo: [] });
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

function songsProject(d: Db) {
  let p = d.projects.find((x) => x.name.toLowerCase() === 'songs');
  if (!p) { p = { id: newId(), name: 'Songs', createdAt: new Date().toISOString() }; d.projects.push(p); }
  return p.id;
}

// ---------- Drive: Nova Clipping / <channel> / Songs / Raw ---------------------------------

type SongFolder = { channel: string; folderId: string; rawId: string; clippedId: string; failedId: string };

async function songFolders(): Promise<SongFolder[]> {
  const db = await readDb();
  const root = await findRoot();
  if (!root) throw new Error('Nova can’t see the “Nova Clipping” folder in Drive.');
  const wanted = db.drive.channels.map((c) => c.toLowerCase());
  const out: SongFolder[] = [];
  for (const ch of (await children(root.id)).filter(isFolder)) {
    if (!wanted.includes(ch.name.trim().toLowerCase())) continue;
    const songs = (await children(ch.id)).find((k) => isFolder(k) && k.name.trim().toLowerCase() === 'songs');
    if (!songs) continue;
    const kids = await children(songs.id);
    const find = async (name: string) => kids.find((k) => isFolder(k) && k.name.trim().toLowerCase() === name.toLowerCase()) || (await makeFolder(name, songs.id));
    out.push({ channel: ch.name.trim(), folderId: songs.id, rawId: (await find('Raw')).id, clippedId: (await find('Clipped')).id, failedId: (await find('Failed')).id });
  }
  return out;
}

/** New songs in the Drive Songs/Raw folders join the list (one at a time is made). */
export async function scanSongDrive(force = false) {
  const db = await readDb();
  if (!db.secrets.drive.privateKey) return;
  if (!force && g.__songScanAt && Date.now() - g.__songScanAt < SCAN_EVERY) return;
  g.__songScanAt = Date.now();
  try {
    const known = new Set((db.songs || []).filter((s) => s.driveFileId).map((s) => s.driveFileId!));
    const add: Song[] = [];
    for (const f of await songFolders()) {
      const vids = (await children(f.rawId)).filter((x: DriveItem) => isVideo(x) || /\.(mp3|m4a|wav|aac)$/i.test(x.name));
      for (const v of vids.sort((a, b) => (a.createdTime || '').localeCompare(b.createdTime || ''))) {
        if (known.has(v.id)) continue;
        add.push(newSong({ name: v.name, from: 'drive', driveFileId: v.id, channel: f.channel }));
      }
    }
    await updateDb((d) => {
      d.songs = [...add, ...(d.songs || [])].slice(0, 200);
      d.songsDrive = { lastScanAt: new Date().toISOString(), lastError: null };
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await updateDb((d) => { d.songsDrive = { lastScanAt: new Date().toISOString(), lastError: msg }; });
  }
}

export function newSong(o: { name: string; from: Song['from']; driveFileId?: string | null; channel?: string | null; uploadId?: string | null; file?: string | null }): Song {
  const now = new Date().toISOString();
  return {
    id: newId(), name: o.name.replace(/\.[a-z0-9]{2,4}$/i, '').slice(0, 120), from: o.from, driveFileId: o.driveFileId || null, channel: o.channel || null,
    uploadId: o.uploadId || null, file: o.file || null, hasVideo: true, duration: null, state: 'waiting', step: null, title: null, movie: null,
    language: null, languageName: null, mood: null, style: null, lines: [], parts: [], made: 0, total: 0, redo: [], tries: 0, error: null,
    createdAt: now, doneAt: null, at: now,
  };
}

async function moveDriveFile(song: Song, to: 'clipped' | 'failed') {
  if (!song.driveFileId) return;
  const f = (await songFolders().catch(() => [])).find((x) => x.channel === song.channel);
  if (!f) return;
  await moveFile(song.driveFileId, f.rawId, to === 'clipped' ? f.clippedId : f.failedId).catch((e) => console.error('[nova-songs] move', e));
}

async function processSong(song: Song) {
  await setSong(song.id, { startedAt: new Date().toISOString(), doneAt: null });
  try {
    if (!song.file) {
      if (song.from !== 'drive' || !song.driveFileId) throw new Error('The song file is missing.');
      await setSong(song.id, { state: 'downloading', step: 'Downloading from Drive…' });
      await fs.mkdir(SONG_DIR, { recursive: true });
      const ext = (path.extname(song.name).toLowerCase().match(/^\.(mp4|mkv|mov|webm|m4v|mp3|m4a|wav|aac)$/) || ['.mp4'])[0];
      const dest = path.join(SONG_DIR, `${song.id}${ext}`);
      const size = await download(song.driveFileId, dest);
      if (size < 50_000) throw new Error('The file is too small to be a song.');
      await setSong(song.id, { file: dest });
    }
    await makeClips(song.id, null);
    await moveDriveFile((await readDb()).songs!.find((s) => s.id === song.id)!, 'clipped');
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    const tries = song.tries + 1;
    await setSong(song.id, { state: 'failed', step: null, error: msg, tries });
    if (tries >= MAX_TRIES && song.from === 'drive') {
      await moveDriveFile(song, 'failed');
      void mailSafe(`Nova Clipping: song “${song.name}” failed`, `Nova tried 3 times to make lyric clips of “${song.name}” and moved it to Songs / Failed in Drive.\n\nLast error: ${msg}\n\n${APP_URL}/songs`);
    }
  }
}

/** Runs every worker tick: one song at a time, only while normal clipping is idle. */
export async function runSongs() {
  if (g.__songBusy) return;
  void scanSongDrive().catch(() => {});
  const db = await readDb();
  const songs = db.songs || [];
  // Old song files go after 7 days (lyric fixes need them until then).
  for (const s of songs) {
    if (s.file && s.state === 'done' && s.doneAt && Date.now() - Date.parse(s.doneAt) > KEEP_SOURCE && !s.redo.length) {
      await fs.unlink(s.file).catch(() => {});
      await setSong(s.id, { file: null });
    }
  }
  // Nova restarted (an update) in the middle of a song: start it again (counts as a try).
  const cut = songs.filter((s) => ['downloading', 'listening', 'making'].includes(s.state));
  if (cut.length) {
    const half = db.library.filter((c) => c.song && cut.some((s) => s.id === c.song!.songId) && !['posted', 'scheduled', 'deleted'].includes(c.status));
    for (const c of half) if (c.file) await fs.unlink(c.file).catch(() => {});
    await updateDb((d) => {
      d.library = d.library.filter((c) => !half.some((h) => h.id === c.id));
      for (const s of d.songs || []) {
        if (!cut.some((x) => x.id === s.id)) continue;
        s.tries += 1;
        s.state = s.tries >= MAX_TRIES ? 'failed' : 'waiting';
        s.step = null;
        s.error = s.tries >= MAX_TRIES ? 'Stopped 3 times by Nova restarting.' : null;
        s.at = new Date().toISOString();
      }
    });
    return;
  }
  if (db.jobs.some((j) => j.status === 'clipping' || j.status === 'sending')) return;
  if ((globalThis as { __montaging?: boolean }).__montaging) return;
  const redo = songs.find((s) => s.state === 'done' && s.redo.length && s.file);
  const next = redo || songs
    .filter((s) => s.state === 'waiting' || (s.state === 'failed' && s.tries < MAX_TRIES && Date.now() - Date.parse(s.at) > 30 * 60_000))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  if (!next) return;
  g.__songBusy = true;
  const job = redo
    ? makeClips(redo.id, redo.redo).catch(async (e) => setSong(redo.id, { state: 'done', step: null, redo: [], error: `Lyric fix failed: ${e instanceof Error ? e.message : e}` }))
    : processSong(next);
  void job.finally(() => { g.__songBusy = false; });
}
