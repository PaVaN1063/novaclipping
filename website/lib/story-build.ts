// Scripts → "Build video": turns a ready script into a first-version story video (an animatic).
//
// For each line: the speaker's voice (Gemini text-to-speech: the script's female / male voice), the character's
// picture for that emotion (Gallery → Faceless: crying line → the crying picture) with a slow camera move, the
// speaker's name and the words on screen. Narrator lines show a Background picture (or the last scene).
// The lines are joined into one 9:16 video and added to Studio as a story clip that waits for your approval;
// from there the usual watermark + safety check run and it posts on story days in the daily plan.
// Fully animated shots (Flow / Veo) can replace the pictures later; this is the version the VM can make alone.
import { spawn } from 'child_process';
import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { imagePath, listCharacters, type Character } from './characters';
import { speakAs } from './narrate';
import { emptySafety } from './safety';
import { DEFAULT_VOICES, getScript, listScripts, NARRATOR, setBuild, type Script, type ScriptLine } from './scripts';
import { newId, readDb, STORAGE_DIR, updateDb, type Db, type LibraryClip } from './store';

const OUT_DIR = path.join(STORAGE_DIR, 'stories');
const W = 1080;
const H = 1920;
const FPS = 30;
const ZOOM = 1.08; // the picture is 8 % bigger than the frame so the camera can drift across it

type G = { __novaStoryBusy?: boolean };
const g = globalThis as unknown as G;

// The AI voices (Gemini prebuilt voices) for the story characters.
const VOICE_BASE: Record<string, { base: string; male: boolean; who: string }> = {
  priya: { base: 'Leda', male: false, who: 'a young woman with a soft, light voice' },
  diya: { base: 'Aoede', male: false, who: 'a young woman with a light, airy, cute voice' },
  meera: { base: 'Zephyr', male: false, who: 'a young woman with a sweet, smooth voice' },
  jack: { base: 'Puck', male: true, who: 'a young man with a calm, friendly voice' },
  ryan: { base: 'Fenrir', male: true, who: 'a young man with a bright, confident voice' },
  henry: { base: 'Charon', male: true, who: 'a grown man with a deep, steady voice' },
};

function run(cmd: string, args: string[], timeoutMs = 600_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.trim().split('\n').slice(-2).join(' ')}`)); });
  });
}
async function duration(file: string): Promise<number> {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 30_000);
  return Number(out.trim()) || 0;
}

// Which picture fits an emotion (the labels are the Gallery → Faceless expressions).
const LOOKS: [RegExp, string[]][] = [
  [/cry|tear|sob/, ['crying', 'sad']],
  [/sad|hurt|lonely|upset/, ['sad', 'crying', 'tired']],
  [/shock|surpris|stun|frozen|amaz/, ['shocked', 'close-up']],
  [/angry|mad|furious|annoy/, ['angry']],
  [/smug|cocky|mock|proud|tease|show/, ['smug', 'smiling']],
  [/laugh/, ['laughing', 'happy']],
  [/happy|excit|joy|cheer|respect|warm|kind/, ['happy', 'smiling']],
  [/smil|calm|gentle|soft|confident/, ['smiling', 'base']],
  [/think|curious|wonder|whisper|unsure|awkward/, ['thinking', 'base']],
  [/tired|weak/, ['tired', 'sad']],
];
function pictureFor(c: Character, emotion: string): string | null {
  if (!c.images.length) return null;
  const e = emotion.toLowerCase();
  const wanted = LOOKS.find(([re]) => re.test(e))?.[1] || [];
  for (const label of [...wanted, 'base']) {
    const img = c.images.find((i) => i.label === label);
    if (img) return imagePath(c.id, img.file);
  }
  return imagePath(c.id, c.images[0].file);
}

const assEsc = (s: string) => s.replace(/[{}\\]/g, '').replace(/\n/g, ' ');
const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100));
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
/** The speaker's name and the line, in a box in the lower part of the frame. */
function captionFile(name: string, text: string, dur: number, narrator: boolean): string {
  const size = Math.round(H * 0.036);
  const nameSize = Math.round(H * 0.028);
  return [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 0', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // BorderStyle 3 = a box behind the text
    `Style: Line,DejaVu Sans,${size},&H00FFFFFF,&H00FFFFFF,&H90000000,&H90000000,-1,${narrator ? -1 : 0},0,0,100,100,0,0,3,${Math.round(size * 0.45)},0,2,${Math.round(W * 0.07)},${Math.round(W * 0.07)},${Math.round(H * 0.2)},1`,
    `Style: Name,DejaVu Sans,${nameSize},&H005CE4FF,&H005CE4FF,&H00000000,&H80000000,-1,0,0,0,100,100,1,0,1,${Math.round(nameSize * 0.12)},0,2,${Math.round(W * 0.07)},${Math.round(W * 0.07)},${Math.round(H * 0.2 + size * 2.9)},1`,
    '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...(narrator ? [] : [`Dialogue: 1,${assTime(0)},${assTime(dur)},Name,,0,0,0,,${assEsc(name.toUpperCase())}`]),
    `Dialogue: 0,${assTime(0.1)},${assTime(dur)},Line,,0,0,0,,${assEsc(text)}`,
    '',
  ].join('\n');
}

function voiceFor(s: Script, l: ScriptLine, chars: Map<string, Character>): { base: string; persona: string; male: boolean } {
  const v = { ...DEFAULT_VOICES, ...(s.voices || {}) };
  const c = l.who === NARRATOR ? null : chars.get(l.who) || null;
  const male = c?.voice === 'male';
  const pick = VOICE_BASE[male ? v.male : v.female] || VOICE_BASE[male ? DEFAULT_VOICES.male : DEFAULT_VOICES.female];
  const persona = c
    ? `${c.name}, a character in an animated short film${c.role ? ` (${c.role})` : ''}: ${pick.who}${male ? '' : ', natural Indian English accent'}.`
    : `The narrator of an animated short film: ${pick.who}, a calm, warm storyteller${male ? '' : ', natural Indian English accent'}.`;
  return { base: pick.base, persona, male: pick.male };
}

/** One line: voice + picture + words → a short video piece. */
async function renderLine(i: number, s: Script, l: ScriptLine, chars: Map<string, Character>, key: string, work: string, scene: { last: string | null; bg: string | null }): Promise<string> {
  const wav = path.join(work, `l${i}.wav`);
  const how = `${l.emotion || 'natural'} — acting this line in an animated short story`;
  await speakAs(key, l.text, voiceFor(s, l, chars), how, wav);
  const dur = (await duration(wav)) + 0.45;
  const c = l.who === NARRATOR ? null : chars.get(l.who) || null;
  const pic = c ? pictureFor(c, l.emotion) : scene.bg || scene.last;
  if (c && pic) scene.last = pic;
  const ass = path.join(work, `l${i}.ass`);
  await fs.writeFile(ass, captionFile(c?.name || 'Narrator', l.text, dur, !c));
  const out = path.join(work, `l${i}.mp4`);
  const zw = Math.round((W * ZOOM) / 2) * 2;
  const zh = Math.round((H * ZOOM) / 2) * 2;
  const dir = i % 2 ? `(iw-ow)*(1-t/${dur.toFixed(2)})` : `(iw-ow)*t/${dur.toFixed(2)}`; // drift left or right, taking turns
  const subs = `ass='${ass.replace(/'/g, "\\'").replace(/:/g, '\\:')}'`;
  const video = pic
    ? ['-loop', '1', '-framerate', String(FPS), '-t', dur.toFixed(2), '-i', pic]
    : ['-f', 'lavfi', '-t', dur.toFixed(2), '-i', `color=c=0x1b1b2f:s=${W}x${H}:r=${FPS}`];
  const vf = pic
    ? `[0:v]scale=${zw}:${zh}:force_original_aspect_ratio=increase,crop=${zw}:${zh},crop=${W}:${H}:x='${dir}':y='(ih-oh)/2',setsar=1,fps=${FPS},${subs},format=yuv420p[v]`
    : `[0:v]${subs},format=yuv420p[v]`;
  await run('nice', ['-n', '5', 'ffmpeg', '-y', '-v', 'error', ...video, '-i', wav,
    '-filter_complex', `${vf};[1:a]adelay=150|150,apad=pad_dur=0.5,aresample=44100,aformat=channel_layouts=stereo[a]`,
    '-map', '[v]', '-map', '[a]', '-t', dur.toFixed(2),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-r', String(FPS), '-c:a', 'aac', '-b:a', '160k', '-threads', '2', out], 900_000);
  return out;
}

function storiesProject(d: Db) {
  let p = d.projects.find((x) => x.name.toLowerCase() === 'stories');
  if (!p) { p = { id: newId(), name: 'Stories', createdAt: new Date().toISOString() }; d.projects.push(p); }
  return p.id;
}

async function buildOne(id: string) {
  const s = await getScript(id);
  if (!s) return;
  const db = await readDb();
  const key = db.secrets.gemini.apiKey;
  if (!key) throw new Error('Add the Gemini API key in Settings — the story voices use it.');
  const all = await listCharacters();
  const chars = new Map(all.map((c) => [c.id, c]));
  const bgChar = all.find((c) => c.group === 'background' && c.images.length);
  const scene = { last: null as string | null, bg: bgChar ? imagePath(bgChar.id, bgChar.images[0].file) : null };
  // A narrator line before anyone speaks shows the first speaker's picture.
  const first = s.lines.find((l) => l.who !== NARRATOR && chars.get(l.who)?.images.length);
  if (first && !scene.bg) scene.last = pictureFor(chars.get(first.who)!, first.emotion);

  const work = path.join(OUT_DIR, `.work-${s.id}`);
  await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(work, { recursive: true });
  try {
    const pieces: string[] = [];
    for (let i = 0; i < s.lines.length; i++) {
      await setBuild(s.id, { state: 'building', step: `Line ${i + 1} of ${s.lines.length}: voice and picture` });
      pieces.push(await renderLine(i, s, s.lines[i], chars, key, work, scene));
    }
    await setBuild(s.id, { step: 'Joining the lines into one video' });
    const list = path.join(work, 'list.txt');
    await fs.writeFile(list, pieces.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
    const file = path.join(OUT_DIR, `${s.id}-${Date.now().toString(36)}.mp4`);
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', file], 300_000);
    const st = await fs.stat(file);
    const dur = await duration(file);
    const clipId = newId();
    await updateDb((d) => {
      const clip: LibraryClip = {
        id: clipId, projectId: storiesProject(d), jobId: '', studioJobId: '', index: 3000,
        title: s.title.slice(0, 100),
        description: `${s.logline}\n\nFollow for a new story every week! (Animated with AI.)`.slice(0, 2000),
        hashtags: ['#shorts', '#story', '#animation', '#twist', '#moralstory'],
        file, preview: null, size: st.size, duration: Math.round(dur * 10) / 10, viralScore: 75,
        // waits for your approval in Studio; then the watermark + safety check, then it posts on a story day
        status: 'approval', statusAt: new Date().toISOString(), createdAt: new Date().toISOString(), scheduledFor: null, postedAt: null,
        postedTo: [], postClipId: null, autoPosted: false, safety: emptySafety(), narration: 'skipped',
        confirmCode: randomBytes(2).toString('hex').toUpperCase(),
        story: { series: 'Main series', episode: s.title },
      };
      d.library.push(clip);
    });
    await setBuild(s.id, { state: 'done', step: null, error: null, clipId });
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

/** Engine tick: build the oldest queued script (one at a time, in the background). */
export async function runStoryBuilds() {
  if (g.__novaStoryBusy) return;
  const s = (await listScripts()).filter((x) => x.build && (x.build.state === 'queued' || x.build.state === 'building')) // 'building' after a restart = start again
    .sort((a, b) => (a.build!.at || '').localeCompare(b.build!.at || ''))[0];
  if (!s) return;
  g.__novaStoryBusy = true;
  void buildOne(s.id)
    .catch(async (e) => { await setBuild(s.id, { state: 'failed', step: null, error: (e instanceof Error ? e.message : String(e)).slice(0, 500) }); })
    .finally(() => { g.__novaStoryBusy = false; });
}
