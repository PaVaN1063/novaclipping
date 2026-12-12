// Songs page: full video songs → lyric clips.
//
//  1. A song comes from Drive (Nova Clipping / <channel> / Songs / Raw) or an upload.
//  2. Gemini listens to it once and writes every SUNG line with its time, in the song's
//     own script (Telugu, Hindi…) and in English letters (Tinglish, Hinglish), plus the
//     language and the mood. Music-only parts have no lines, so they are never used.
//  3. Nova picks 4 parts of up to 60 s (chorus first), cutting only between lines.
//  4. Each part is made in every version: Telugu song → Telugu + Tinglish, Hindi song →
//     Hindi + Hinglish, English song → English. 4 parts × 2 = 8 clips.
//  5. Each part gets a bright look from its mood and its own display fonts; the lyrics move
//     around the screen and stay off faces (see lyric-render.ts). Words light up as they are sung.
//  6. The clips wait for your OK on the Songs page, then join the posting plan, with the
//     two versions of a part at least 2 days apart.
//  7. Storage: as soon as the clips are made, the song file is deleted from the VM AND from
//     Drive (for good). Posted lyric clips are deleted right after posting (lib/studio-engine.ts).
//     Songs Nova suggested (lib/song-ideas.ts) get their credit line in the clip descriptions.
import { promises as fs } from 'fs';
import path from 'path';
import { deleteGeminiFile, uploadToGemini } from './ai';
import { children, deleteFile, download, findRoot, isFolder, isVideo, makeFolder, moveFile, type DriveItem } from './gdrive';
import { askJson } from './llm';
import { lookFor, renderLyricClip, run, styleFor } from './lyric-render';
import { sendMail } from './mail';
import { APP_URL } from './role';
import { emptySafety } from './safety';
import { creditFor } from './song-ideas';
import { newId, readDb, SONG_MOODS, songPlatforms, STORAGE_DIR, updateDb, type Db, type LibraryClip, type Song, type SongLine, type SongMood, type SongPart } from './store';

const SONG_DIR = path.join(STORAGE_DIR, 'songs');
const OUT_DIR = path.join(SONG_DIR, 'clips');
const PARTS = 4;
const MAX_CLIP = 60;
const MAX_TRIES = 3;
const SCAN_EVERY = 30 * 60_000;
// Songs made at the same time (also while the Studio clips: song renders run at low priority).
const SONG_PARALLEL = Math.max(1, Math.min(4, Number(process.env.SONG_PARALLEL) || 1));
type G = { __songRunning?: Set<string>; __songBooted?: boolean; __songTick?: boolean; __songScanAt?: number };
const g = globalThis as unknown as G;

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
        properties: { start: { type: 'NUMBER' }, end: { type: 'NUMBER' }, native: { type: 'STRING' }, roman: { type: 'STRING' }, section: { type: 'STRING', enum: ['verse', 'chorus', 'hook', 'bridge'] } },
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
      `Listen to this whole song (${Math.round(duration)} seconds). Its file is named “${song.name}” — file names usually carry the real song and film name.`,
      'Return:',
      '- title: the song’s real name. Use the name in the file name when it names the song; otherwise the name you are SURE of; if unsure, a short name from its hook line. Never guess a different famous song. No language or brackets in it. movie: the film or album if the file name says it or you are sure, else empty.',
      '- language: te (Telugu), hi (Hindi), en (English) or another 2-letter code; languageName: the language in English.',
      `- mood: one of ${SONG_MOODS.join(', ')} (mass = high-energy hero song; melody = soft and calm).`,
      '- lines: EVERY sung line in order. start and end in seconds from the start of the audio, precise to 0.1 s (start = when the first word begins, end = when the last word ends).',
      '  Leave out parts that are only music. Keep each line short (at most about 8 words; split longer phrases). A repeated chorus is listed every time it is sung.',
      '  native = the words exactly as sung, in the song’s own script (Telugu script for Telugu, Devanagari for Hindi, English as is).',
      '  roman = the same words in English letters the way people type them on phones (Tinglish / Hinglish), e.g. "nuvvante naaku istam". For English songs roman = native.',
      '  section = verse, chorus, hook (the catchiest repeated line) or bridge.',
    ].join('\n');
    const r = await askJson<{ title: string; movie?: string; language: string; languageName?: string; mood: SongMood; lines: SongLine[] }>(
      db, prompt, lyricSchema, { video: { uri: f.uri, mimeType: f.mimeType || 'audio/mpeg' }, timeoutMs: 300_000 },
    );
    const lines = (r.data.lines || [])
      .map((l) => ({ start: Number(l.start), end: Number(l.end), native: String(l.native || '').trim(), roman: String(l.roman || l.native || '').trim(), ...(['verse', 'chorus', 'hook', 'bridge'].includes(String(l.section)) ? { section: l.section } : {}) }))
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

// ---------- 2b. checking each part's timing against its own audio ---------------------------

/**
 * Gemini times lines against the WHOLE song, which drifts, and it can put lyrics on a music-only
 * stretch. So each part is listened to again on its own (a short clip is timed far more exactly):
 * every line gets its real start and end, and a line that is not actually sung there is left out.
 * Anything unclear keeps the first timing.
 */
async function retimePart(song: Song, p: SongPart, work: string): Promise<SongLine[]> {
  const all = song.lines.map((l) => ({ ...l }));
  try {
    const db = await readDb();
    const key = db.secrets.gemini.apiKey;
    if (!key) return all;
    const d = p.end - p.start;
    const audio = path.join(work, `retime-${p.n}.mp3`);
    await run('ffmpeg', ['-y', '-ss', p.start.toFixed(2), '-t', d.toFixed(2), '-i', song.file!, '-vn', '-ac', '1', '-ar', '22050', '-b:a', '64k', audio]);
    const f = await uploadToGemini(key, audio, `song-${song.id}-p${p.n}.mp3`);
    try {
      const mine = song.lines.slice(p.first, p.last + 1);
      const schema = { type: 'OBJECT', properties: { lines: { type: 'ARRAY', items: { type: 'OBJECT', properties: { i: { type: 'INTEGER' }, sung: { type: 'BOOLEAN' }, start: { type: 'NUMBER' }, end: { type: 'NUMBER' } }, required: ['i', 'sung', 'start', 'end'] } } }, required: ['lines'] };
      const prompt = [
        `This audio is a ${d.toFixed(1)} second piece of a song. Time 0 is the very start of this audio.`,
        'Below are the lines that should be sung in it, numbered. Listen carefully and for EACH line return:',
        '- sung: true only if a singer really sings that line here; false if that moment is only music (instrumental, humming without words, beats) or the words are not there.',
        '- start and end: seconds from the start of THIS audio, precise to 0.1 s (start = when the first word begins, end = when the last word ends).',
        'Do not move a line onto music, do not invent lines, keep the order. The lines:',
        ...mine.map((l, i) => `${i}: ${l.native}`),
      ].join('\n');
      const r = await askJson<{ lines: { i: number; sung: boolean; start: number; end: number }[] }>(db, prompt, schema, { video: { uri: f.uri, mimeType: f.mimeType || 'audio/mpeg' }, timeoutMs: 180_000 });
      const got = new Map<number, { sung: boolean; start: number; end: number }>();
      for (const x of r.data.lines || []) if (Number.isInteger(x.i) && x.i >= 0 && x.i < mine.length) got.set(x.i, x);
      const ok = Array.from(got.values()).filter((x) => x.sung && Number.isFinite(x.start) && Number.isFinite(x.end) && x.start >= -0.5 && x.end > x.start && x.end <= d + 1.5);
      // not enough usable answers (or most lines "not sung"): do not trust it, keep the first timing
      if (got.size < mine.length * 0.7 || ok.length < mine.length * 0.5) return all;
      let last = 0;
      mine.forEach((l, i) => {
        const x = got.get(i);
        const at = all[p.first + i];
        if (!x || !x.sung || !ok.includes(x)) { at.native = ''; at.roman = ''; return; } // music only: no lyric on screen
        const s = Math.max(last, Math.max(0, x.start));
        at.start = p.start + s;
        at.end = p.start + Math.max(s + 0.3, Math.min(d, x.end));
        last = at.end;
      });
      return all;
    } finally {
      void Promise.resolve(deleteGeminiFile(key, f.name)).catch(() => {});
      await fs.unlink(audio).catch(() => {});
    }
  } catch (e) {
    console.error('[nova-songs] retime part', p.n, e instanceof Error ? e.message : e);
    return all;
  }
}

// ---------- titles ---------------------------------------------------------------------------

async function titlesFor(song: Song, parts: SongPart[]) {
  const db = await readDb();
  const schema = { type: 'OBJECT', properties: { parts: { type: 'ARRAY', items: { type: 'OBJECT', properties: { title: { type: 'STRING' }, description: { type: 'STRING' }, hashtags: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['title', 'description', 'hashtags'] } } }, required: ['parts'] };
  const prompt = [
    `Lyric video Shorts of the song “${song.title || song.name}”${song.movie ? ` from ${song.movie}` : ''} (${song.languageName || song.language}, mood: ${song.mood}).`,
    ...parts.map((p) => `Part ${p.n}: “${song.lines.slice(p.first, p.last + 1).map((l) => l.roman).join(' / ').slice(0, 220)}”`),
    'For EACH part, in ENGLISH only: a title of 35–60 characters with the song name and a feeling hook (e.g. "Nuvvunte Chalu Lyrics 🎵 This Line Hits Different"), at most one emoji, no hashtags, no brackets and no language name;',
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
  if (!song?.file) throw new Error('The song file is gone (it is deleted right after clipping) — add the song again.');
  const work = path.join(SONG_DIR, `.work-${song.id}`);
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(OUT_DIR, { recursive: true });
  let rendering = false;
  try {
    const info = await probe(song.file);
    if (!song.lines.length) {
      await setSong(song.id, { state: 'listening', step: 'Listening to the song and writing the lyrics…', hasVideo: info.video, duration: Math.round(info.duration) });
      const heard = await listen(song, work, info.duration);
      const parts = pickParts(heard.lines, info.duration);
      if (!parts.length) throw new Error('No part of the song was long enough for a clip.');
      await setSong(song.id, { ...heard, style: styleFor(heard.mood), parts });
      song = (await readDb()).songs!.find((s) => s.id === songId)!;
    }
    const versions = versionsFor(song.language, song.languageName);
    const parts = song.parts.filter((p) => !only || only.includes(p.n));
    const total = parts.length * versions.length;
    // Rendering is the slow part: one song at a time, oldest first, so earlier songs finish
    // instead of every song crawling along together. The others wait here in the queue.
    await renderTurn(song);
    rendering = true;
    await setSong(song.id, { state: 'making', made: 0, total, style: styleFor(song.mood), step: `Making clip 1/${total}` });
    const words = await titlesFor(song, parts);
    // a song from Nova's suggestions: its licence asks for credit in every clip
    const credit = creditFor((await readDb()).songIdeas, song.name, song.title);
    let made = 0;
    for (let pi = 0; pi < parts.length; pi++) {
      const p = parts[pi];
      await setSong(song.id, { step: `Checking the timing of part ${p.n}…` });
      const timed = await retimePart(song, p, work); // lyrics matched to what is really sung in this part
      for (const v of versions) {
        await setSong(song.id, { step: `Making clip ${made + 1}/${total} · part ${p.n} · ${v.label}` });
        const out = path.join(OUT_DIR, `${song.id}-p${p.n}-${v.version}-${Date.now().toString(36)}.mp4`);
        const look = lookFor(song.mood, p.n);
        const sound = (await readDb()).songsSound ?? 'dreamy';
        await renderLyricClip({
          src: song.file!, hasVideo: song.hasVideo, part: p, lines: timed, look, script: v.script,
          language: (song.language || 'en').toLowerCase(), seed: `${song.id}-${p.n}-${v.version}`, out, work, sound,
        });
        const st = await fs.stat(out);
        const t = words[pi];
        const base = (t?.title || `${song.title || song.name} Lyrics 🎵`).replace(/#[\p{L}\p{N}_]+/gu, '').trim();
        // no language in brackets: drop any "(Telugu)" style text the title came with
        const title = noBrackets(base);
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
            description: `${t?.description || `${song!.title || 'Song'} lyrics${song!.movie ? ` from ${song!.movie}` : ''}. Follow for daily lyric edits!`}${credit ? `\n\n${credit}` : ''}`.slice(0, 2000),
            hashtags: (t?.hashtags || ['#lyrics', '#shorts', '#songlyrics']).map((h) => '#' + String(h).replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '').toLowerCase()).filter((h) => h.length > 2).slice(0, 8),
            file: out, preview: null, size: st.size, duration: Math.round((p.end - p.start) * 10) / 10,
            viralScore: Math.max(60, 82 - (p.n - 1) * 4),
            status: 'approval', statusAt: new Date().toISOString(), createdAt: new Date().toISOString(), scheduledFor: null, postedAt: null,
            postedTo: [], postClipId: null, autoPosted: false,
            // the copyright and guidelines check runs once the watermark is on (Songs page shows what posting would do)
            safety: emptySafety(),
            narration: 'skipped',
            song: { songId: song!.id, part: p.n, version: v.version, label: v.label },
          };
          // "Post as soon as it's made" (Songs page switch): the first version of a part goes out once it is
          // checked; the other version (same lyrics, other letters) waits for you, so the same song isn't posted twice.
          if (d.songsAutoPost && versions.indexOf(v) === 0) clip.autoPending = true;
          d.library.push(clip);
        });
        made++;
        await setSong(song.id, { made });
      }
    }
    await setSong(song.id, { state: 'done', step: null, error: null, doneAt: new Date().toISOString(), redo: [] });
  } finally {
    if (rendering) renderDone(songId);
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- the render queue (one song renders at a time, oldest first) ------------------------

type Waiter = { id: string; createdAt: string; go: () => void };
type RG = { __songRendering?: string | null; __songRenderQueue?: Waiter[] };
const rq = globalThis as unknown as RG;

async function renderTurn(song: Song) {
  if (!rq.__songRendering) { rq.__songRendering = song.id; return; }
  const queue = (rq.__songRenderQueue ||= []);
  await new Promise<void>((go) => {
    queue.push({ id: song.id, createdAt: song.createdAt, go });
    queue.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    void showQueue();
  });
}

function renderDone(id: string) {
  if (rq.__songRendering !== id) return;
  const next = (rq.__songRenderQueue || []).shift();
  rq.__songRendering = next ? next.id : null;
  if (next) next.go();
  void showQueue();
}

/** "Waiting to render (#2) — “Song A” is rendering" on the Songs page for every song in the queue. */
async function showQueue() {
  const db = await readDb();
  const now = (db.songs || []).find((s) => s.id === rq.__songRendering);
  const name = now ? `“${(now.title || now.name).slice(0, 50)}”` : 'another song';
  for (const [i, w] of (rq.__songRenderQueue || []).entries()) {
    await setSong(w.id, { state: 'making', step: `Lyrics ready — in the render queue (#${i + 1}). ${name} is rendering first.` });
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
    // A Drive file is "known" while Nova is still working on it or has not moved it out of Raw yet.
    // Once it was moved to Clipped / Failed and shows up in Raw again (you put it back), it is a new song:
    // the file keeps its Drive ID, so the ID alone must not block it.
    const left = (s: Song) => !!s.movedAt || (s.state === 'done' && !!s.doneAt && Date.now() - Date.parse(s.doneAt) > 10 * 60_000) || (s.state === 'failed' && s.tries >= MAX_TRIES);
    const blocked = new Set<string>();
    const back = new Set<string>();
    for (const s of db.songs || []) {
      if (!s.driveFileId) continue;
      if (left(s) && ['done', 'failed'].includes(s.state)) back.add(s.driveFileId); else blocked.add(s.driveFileId);
    }
    const known = blocked;
    const readded = new Set<string>();
    const add: Song[] = [];
    for (const f of await songFolders()) {
      const vids = (await children(f.rawId)).filter((x: DriveItem) => isVideo(x) || /\.(mp3|m4a|wav|aac)$/i.test(x.name));
      for (const v of vids.sort((a, b) => (a.createdTime || '').localeCompare(b.createdTime || ''))) {
        if (known.has(v.id)) continue;
        if (back.has(v.id)) readded.add(v.id);
        add.push(newSong({ name: v.name, from: 'drive', driveFileId: v.id, channel: f.channel }));
      }
    }
    await updateDb((d) => {
      // the earlier records of a file that came back no longer count as "moved", so it isn't added twice
      for (const s of d.songs || []) if (s.driveFileId && readded.has(s.driveFileId)) s.movedAt = null;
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
  const moved = await moveFile(song.driveFileId, f.rawId, to === 'clipped' ? f.clippedId : f.failedId).then(() => true, (e) => { console.error('[nova-songs] move', e); return false; });
  if (moved) await setSong(song.id, { movedAt: new Date().toISOString() });
}

/**
 * The clips are made: delete the song from the VM and, for good, from Drive (saves space on both).
 * If Drive refuses (the robot account may not delete files you own), the file goes to Songs / Clipped
 * and the Songs page asks you to delete it there.
 */
async function removeSource(song: Song) {
  if (song.file) {
    await fs.unlink(song.file).catch(() => {});
    await setSong(song.id, { file: null });
  }
  if (song.from !== 'drive' || !song.driveFileId) return;
  try {
    await deleteFile(song.driveFileId);
    await setSong(song.id, { driveDeleted: true, driveLeft: false, movedAt: new Date().toISOString() });
  } catch (e) {
    console.error('[nova-songs] drive delete', e instanceof Error ? e.message : e);
    await moveDriveFile(song, 'clipped');
    await setSong(song.id, { driveLeft: true });
  }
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
    await removeSource((await readDb()).songs!.find((s) => s.id === song.id)!);
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    const tries = song.tries + 1;
    await setSong(song.id, { state: 'failed', step: null, error: msg, tries });
    if (tries >= MAX_TRIES) {
      // gave up: the VM copy goes (the Drive file stays in Songs / Failed so you can try again)
      const cur = (await readDb()).songs?.find((s) => s.id === song.id);
      if (cur?.file) { await fs.unlink(cur.file).catch(() => {}); await setSong(song.id, { file: null }); }
    }
    if (tries >= MAX_TRIES && song.from === 'drive') {
      await moveDriveFile(song, 'failed');
      void mailSafe(`Nova Clipping: song “${song.name}” failed`, `Nova tried 3 times to make lyric clips of “${song.name}” and moved it to Songs / Failed in Drive.\n\nLast error: ${msg}\n\n${APP_URL}/songs`);
    }
  }
}

export const noBrackets = (t: string) => t.replace(/\s*[(\[][^()\[\]]*[)\]]/g, '').replace(/\s{2,}/g, ' ').trim() || t;

/**
 * Song clips made before these rules: titles lose "(Telugu)" style text, and posts still waiting
 * to go to a platform the song is not chosen for (YouTube is off by default) are taken out.
 * Returns true when it changed something.
 */
export function tidySongClips(d: Db): boolean {
  let changed = false;
  for (const c of d.library) {
    if (!c.song || ['posted', 'deleted'].includes(c.status)) continue;
    const q = c.postClipId ? d.clips.find((x) => x.id === c.postClipId) : null;
    const t = noBrackets(c.title);
    if (t !== c.title) { c.title = t; if (q) q.title = t; changed = true; }
    // made before song clips were checked: check them now (copyright + what posting would do)
    if (c.status !== 'scheduled' && c.safety?.status === 'done' && !c.safety.platforms) {
      c.safety = emptySafety();
      if (c.status === 'ready' && !c.line) { c.status = 'approval'; c.statusAt = new Date().toISOString(); }
      changed = true;
    }
    if (c.postClipId) {
      const allowed = songPlatforms(d, c);
      const before = d.posts.length;
      d.posts = d.posts.filter((p) => p.clipId !== c.postClipId || allowed.includes(p.platform) || !['queued', 'waiting_file', 'needs_connection', 'held'].includes(p.status));
      if (d.posts.length !== before) changed = true;
    }
  }
  return changed;
}

/** Songs being made right now (the Songs page shows why the others wait). */
export const songsRunning = () => Array.from(g.__songRunning || []);
export const SONGS_AT_ONCE = SONG_PARALLEL;

/** Runs every worker tick: up to SONG_PARALLEL songs at once, whether or not the Studio is clipping. */
export async function runSongs() {
  if (g.__songTick) return;
  g.__songTick = true;
  try {
    await songTick();
  } finally {
    g.__songTick = false;
  }
}

async function songTick() {
  const running = (g.__songRunning ||= new Set<string>());
  if (tidySongClips(structuredClone(await readDb()))) await updateDb(tidySongClips);
  const db = await readDb();
  if (!db.pauses?.songs) void scanSongDrive().catch(() => {});
  const songs = db.songs || [];
  // Song files left on the VM from before (they used to stay 7 days): finished songs don't keep them.
  for (const s of songs) {
    if (s.file && s.state === 'done' && !s.redo.length && !running.has(s.id)) {
      await fs.unlink(s.file).catch(() => {});
      await setSong(s.id, { file: null });
    }
  }
  // Nova restarted (an update) in the middle of a song: start it again (counts as a try).
  // Only right after a start: later, songs in these states are the ones running now.
  const booting = !g.__songBooted;
  g.__songBooted = true;
  const cut = booting ? songs.filter((s) => ['downloading', 'listening', 'making'].includes(s.state)) : [];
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
  if (db.pauses?.songs) return; // Songs clipping is switched off: nothing new starts (songs already running finish)
  // Start songs until SONG_PARALLEL are running (lyric fixes first, then the oldest waiting songs).
  while (running.size < SONG_PARALLEL) {
    const now = (await readDb()).songs || [];
    const redo = now.find((s) => s.state === 'done' && s.redo.length && s.file && !running.has(s.id));
    const next = redo || now
      .filter((s) => !running.has(s.id) && s.state === 'waiting')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!next) return;
    running.add(next.id);
    if (!redo) await setSong(next.id, { state: 'downloading', step: 'Starting…' }); // claimed: the next pass picks another song
    const job = redo
      ? makeClips(redo.id, redo.redo).catch(async (e) => setSong(redo.id, { state: 'done', step: null, redo: [], error: `Lyric fix failed: ${e instanceof Error ? e.message : e}` }))
      : processSong(next);
    void job.finally(() => { running.delete(next.id); });
  }
}
