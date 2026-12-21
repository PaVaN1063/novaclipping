// AI narrator for silent gameplay (Minecraft, no-commentary runs, …):
//   1. Gemini watches the clip and writes a voice-over in the chosen style
//      (storyteller, making fun, love, hype, mystery, kids — or Auto).
//   2. Gemini text-to-speech reads it in a young female voice.
//   3. ffmpeg lays it over the game sound (turned down) and burns word-by-word
//      captions, the current word highlighted.
// The clip waits (not checked, not posted) until this is done. The original is
// kept next to it, so a clip can be narrated again in another style.
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { deleteGeminiFile, uploadToGemini } from './ai';
import { askJson } from './llm';
import { clipText } from './safety';
import { isMyGame, voiceInfoOf, voiceOf } from './layout';
import { getSettings as gallerySettings, list as galleryList } from './gallery';
import { readDb, updateDb, type Db, type LibraryClip, type NarrationStyle } from './store';

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const TTS_MODELS = ['gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-tts'];
const WORDS_PER_SEC = 2.2; // relaxed, natural pace
const DELAY = 0.4; // the voice starts this many seconds in
const MAX_TRIES = 3;

type G = { __narrating?: boolean };
const g = globalThis as unknown as G;

export const STYLE_INFO: Record<NarrationStyle, { label: string; write: string; voice: string; about?: string; sample: string }> = {
  auto: { label: 'Auto (AI picks)', write: 'Pick the style below that fits this clip best.', voice: 'naturally, matching the mood', about: 'The AI picks the best style for each clip.', sample: "Hey! This is how I'll sound on your clips. Let's make something people can't scroll past." },
  story: { label: 'Storyteller', write: 'A cinematic storyteller telling what happens as a little story ("Our hero…", "Little did he know…"), building to the moment.', voice: 'like a warm, captivating storyteller', sample: 'Our hero thought it was just another quiet night. Little did he know, something was waiting in the dark.' },
  funny: { label: 'Making fun', write: 'A playful roast: tease the player’s mistakes and silly moments with witty, sarcastic jokes. Light and friendly, never mean about real people.', voice: 'playful and teasing, with a soft little laugh', sample: 'Oh no. He really jumped without checking. Again. Ten out of ten confidence, zero out of ten skill.' },
  love: { label: 'Love', write: 'A sweet, wholesome love-story narration: treat what happens as cute romance or a heartfelt bond (player and pet, two characters, the player and their build).', voice: 'softly and sweetly, full of warmth', sample: 'And just like that, he built her a little house by the river. Some love stories are made of blocks.' },
  hype: { label: 'Hype', write: 'An excited esports commentator calling the action, building hype to the big moment.', voice: 'excited and happy, like a girl cheering her friend on — energetic but still soft and smooth, never shouting', sample: 'Three enemies, one shot left, and he does it! What a play! Are you kidding me?' },
  mystery: { label: 'Mystery', write: 'A suspenseful, slightly creepy mystery narration that builds tension and ends on a twist or cliffhanger.', voice: 'low and suspenseful, almost a soft whisper', sample: 'The door was open. It was never open. And somewhere below, something started to dig.' },
  kids: { label: 'Kids', write: 'A gentle, simple, cheerful narration for young children. Short easy words, friendly and positive, nothing scary.', voice: 'gently and cheerfully, like reading to a small child', sample: 'Look at the little sheep! Can you count them with me? One, two, three. Yay!' },
};
/**
 * Nova's voices: young Indian women speaking natural Indian English — soft, low and human (never a harsh announcer).
 * Each one is a Gemini voice plus a direction for who she is and how she speaks.
 */
type VoiceDef = { id: string; label: string; base: string; persona: string };
const VOICE_DEFS: VoiceDef[] = [
  { id: 'priya', label: 'Priya — soft & young (Indian English)', base: 'Leda',
    persona: 'Priya, a 20-year-old college girl from Bengaluru, India. Natural Indian English accent. Light, young, soft voice — small and sweet, not deep, not mature. Gentle and friendly, like talking to a friend while playing.' },
  { id: 'diya', label: 'Diya — light & cute (Indian English)', base: 'Aoede',
    persona: 'Diya, a 19-year-old girl from Pune, India. Natural Indian English accent. Small, light, cute and airy voice — youthful and soft, no heavy bass, a little playful.' },
  { id: 'meera', label: 'Meera — sweet & smooth (Indian English)', base: 'Zephyr',
    persona: 'Meera, a 21-year-old girl from Chennai, India. Natural Indian English accent. Sweet, smooth and youthful voice, soft and light, never deep or mature — a cute gamer girl streaming.' },
];
export const VOICES: { id: string; label: string }[] = VOICE_DEFS.map(({ id, label }) => ({ id, label }));
export const DEFAULT_VOICE = 'priya';
/** The saved voice, or Priya when it is an old voice that no longer exists. */
export const voiceId = (v?: string | null) => (VOICE_DEFS.some((x) => x.id === v) ? v! : DEFAULT_VOICE);
const voiceDef = (v?: string | null) => VOICE_DEFS.find((x) => x.id === voiceId(v))!;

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

/** ffmpeg's own report (stderr), for volumedetect. */
function ffReport(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    const p = spawn('ffmpeg', args);
    let err = '';
    p.stderr.on('data', (d) => (err = (err + d).slice(-4000)));
    p.on('error', () => resolve(''));
    p.on('close', () => resolve(err));
  });
}

async function probe(file: string) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file], 30_000);
  const j = JSON.parse(out) as { streams?: { codec_type?: string; width?: number; height?: number }[]; format?: { duration?: string } };
  const v = j.streams?.find((s) => s.codec_type === 'video');
  return { width: v?.width || 1080, height: v?.height || 1920, duration: Number(j.format?.duration) || 30, audio: !!j.streams?.some((s) => s.codec_type === 'audio') };
}

/** The untouched copy kept next to a narrated clip. */
export const originalOf = (file: string) => file.replace(/(\.[^.]+)?$/, '.nonarr$1');

/** Does this clip need a narrator? (Mostly silent = almost no words spoken.) */
async function wantsNarration(db: Db, c: LibraryClip): Promise<boolean> {
  const n = db.narration;
  const asked = c.narrationStyle || db.jobs.find((j) => j.id === c.jobId)?.narrationStyle;
  if (n.when === 'off' && !asked) return false;
  if (n.when === 'always' || asked) return true;
  // A "My game" clip gets the Nova face cam: Nova is the streamer, so she also talks over it (even when the game has voices).
  if (c.needsCharacter || (isMyGame(db, c) && (await gallerySettings()).enabled && ((await galleryList('photos')).length + (await galleryList('videos')).length) > 0)) return true;
  const spoken = (await clipText(c)).trim();
  const words = spoken ? spoken.split(/\s+/).length : 0;
  const secs = c.duration || 30;
  return words / secs < 0.4; // talking is ~2–3 words a second
}

// ---------- script --------------------------------------------------------------------------

type Line = { at: number; text: string };
type Script = { style: string; text: string; lines: Line[] };

async function writeScript(db: Db, c: LibraryClip, style: NarrationStyle, secs: number, video: { uri: string; mimeType: string }): Promise<Script> {
  const words = Math.max(8, Math.floor((secs - DELAY - 1) * WORDS_PER_SEC));
  const styles = (Object.keys(STYLE_INFO) as NarrationStyle[]).filter((s) => s !== 'auto' && s !== 'kids').map((s) => `- ${s}: ${STYLE_INFO[s].write}`).join('\n');
  const job = db.jobs.find((j) => j.id === c.jobId);
  const game = job?.drive?.category ? `${job.drive.category}` : 'a video game';
  const prompt = [
    `You write the voice-over for a ${secs.toFixed(1)}-second vertical short (YouTube Shorts / Instagram Reels) of ${game} gameplay that has no talking.`,
    `Clip title: “${c.title}” (the title can be wrong — trust what you SEE in the video).`,
    'Watch the whole clip first. Then narrate ONLY what really happens on screen, in the order it happens. Never describe something that is not in the clip, never guess.',
    style === 'auto' ? `Style — pick the best one for this clip:\n${styles}` : `Style — ${style}: ${STYLE_INFO[style].write}`,
    `Write 2 to 6 short lines. For each line give "at": the second in the clip (0 to ${(secs - 1).toFixed(1)}) when that line should START — at, or just before, the moment it talks about, so the words match the picture. Lines in time order, at least 1.5 s apart.`,
    `Rules: spoken by Nova, a young Indian girl gamer, in natural, simple Indian English (the way a friendly Indian streamer talks — warm, casual, never formal or robotic). About ${words} words in total (never more than ${words + 5}). Hook in the first line. Short sentences. No emojis, no hashtags, no stage directions, no sound effects in brackets, no names of real people. End with a punchy line.`,
    'Answer JSON: {"style": the style key you used, "lines": [{"at": seconds, "text": "..."}]}.',
  ].join('\n\n');
  const schema = {
    type: 'OBJECT',
    properties: {
      style: { type: 'STRING' },
      lines: { type: 'ARRAY', items: { type: 'OBJECT', properties: { at: { type: 'NUMBER' }, text: { type: 'STRING' } }, required: ['at', 'text'] } },
    },
    required: ['style', 'lines'],
  };
  const r = await askJson<{ style: string; lines: Line[] }>(db, prompt, schema, { video });
  const clean = (t: string) => (t || '').replace(/[\[(][^\])]*[\])]/g, '').replace(/[#*_]/g, '').replace(/\s+/g, ' ').trim();
  const lines = (r.data.lines || [])
    .map((l) => ({ at: Math.min(Math.max(0, Number(l.at) || 0), Math.max(0, secs - 1.2)), text: clean(l.text) }))
    .filter((l) => l.text.split(' ').length >= 1)
    .sort((x, y) => x.at - y.at);
  const text = lines.map((l) => l.text).join(' ');
  if (text.split(' ').length < 4) throw new Error('The AI wrote no narration.');
  return { style: r.data.style, text, lines };
}

// ---------- voice ---------------------------------------------------------------------------

/** Gemini text-to-speech → a .wav file. */
async function speak(key: string, text: string, voiceKey: string, how: string, out: string) {
  return speakAs(key, text, voiceDef(voiceKey), how, out);
}

/**
 * Gemini text-to-speech with any voice: `base` is the Gemini voice, `persona` who is speaking.
 * Male voices get a deeper, warm delivery and keep more of their low end. Also used by the Scripts video builder.
 */
export async function speakAs(key: string, text: string, v: { base: string; persona: string; male?: boolean }, how: string, out: string) {
  const voice = v.base;
  const errors: string[] = [];
  for (const model of TTS_MODELS) {
    try {
      const r = await fetch(`${GEMINI}/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: [
            `Speaker: ${v.persona}`,
            v.male
              ? `Delivery: ${how}. Speak like a real person in a movie scene, not a robot or a news reader: natural intonation, relaxed natural pace (not rushed), warm and clear male voice, small natural breaths. No shouting.`
              : `Delivery: ${how}. Speak like a real person, not a robot or a news reader: natural Indian English intonation, relaxed natural pace (not rushed), soft, light and youthful tone (a young girl, not deep and not mature), gentle breaths between sentences. No harsh, shrill or shouting sounds.`,
            'Read exactly this transcript, word for word:',
            text,
          ].join('\n') }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
        }),
        signal: AbortSignal.timeout(180_000),
      });
      if (!r.ok) { errors.push(`${model}: ${r.status}`); continue; }
      const j = (await r.json()) as { candidates?: { content?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] } }[] };
      const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
      if (!part?.data) { errors.push(`${model}: no audio`); continue; }
      const rate = Number(part.mimeType?.match(/rate=(\d+)/)?.[1]) || 24000;
      const pcm = `${out}.pcm`;
      await fs.writeFile(pcm, Buffer.from(part.data, 'base64'));
      // Make it softer: no muddy bass, no harsh highs or "s" hiss, even loudness (pitch stays natural and young).
      const soft = [
        v.male ? 'highpass=f=70' : 'highpass=f=120', v.male ? 'equalizer=f=200:t=q:w=1.2:g=-1' : 'equalizer=f=200:t=q:w=1.2:g=-3', 'equalizer=f=3200:t=q:w=1.5:g=-2', 'equalizer=f=7000:t=q:w=2:g=-5', 'lowpass=f=11500',
        'acompressor=threshold=-22dB:ratio=2.5:attack=15:release=250', 'loudnorm=I=-17:TP=-2.5:LRA=9',
      ].join(',');
      await run('ffmpeg', ['-y', '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', pcm, '-af', soft, '-ar', '24000', out], 60_000);
      await fs.unlink(pcm).catch(() => {});
      // A voice that is too short or silent is a failure (try the next model), never a clip with captions and no voice.
      const len = (await probe(out)).duration;
      const vd = await ffReport(['-v', 'info', '-i', out, '-af', 'volumedetect', '-f', 'null', '-']);
      const mean = Number(/mean_volume:\s*(-?[\d.]+)/.exec(vd)?.[1]);
      if (len < 0.8) { errors.push(`${model}: the voice was only ${len.toFixed(1)} s`); continue; }
      if (Number.isFinite(mean) && mean < -40) { errors.push(`${model}: the voice came out silent (${mean} dB)`); continue; }
      return;
    } catch (e) {
      errors.push(`${model}: ${e instanceof Error ? e.message : e}`);
    }
  }
  throw new Error(`Text-to-speech failed (${errors.join('; ')})`);
}

// ---------- captions ------------------------------------------------------------------------

const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100));
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
const assEsc = (s: string) => s.replace(/[{}\\]/g, '');

/** Word-by-word captions: 3 words on screen, the one being said in yellow. Each piece is shown while it is spoken. */
function captions(pieces: { text: string; start: number; length: number }[], w: number, h: number): string {
  const lines: string[] = [];
  for (const pc of pieces) lines.push(...captionLines(pc.text, pc.start, pc.length));
  return captionFile(lines, w, h);
}

function captionLines(text: string, start: number, length: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  // Longer words and pauses after punctuation take longer.
  const weight = words.map((x) => Math.max(2, x.replace(/[^\p{L}\p{N}]/gu, '').length) + (/[.!?]$/.test(x) ? 4 : /[,;:]$/.test(x) ? 2 : 0));
  const total = weight.reduce((a, b) => a + b, 0) || 1;
  const times: number[] = [];
  let t = start;
  for (const wgt of weight) { times.push(t); t += (wgt / total) * length; }
  times.push(start + length);
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += 3) {
    const group = words.slice(i, i + 3);
    for (let k = 0; k < group.length; k++) {
      const shown = group.map((x, j) => (j === k ? `{\\c&H00E5FF&\\fscx110\\fscy110}${assEsc(x.toUpperCase())}{\\r}` : assEsc(x.toUpperCase()))).join(' ');
      lines.push(`Dialogue: 0,${assTime(times[i + k])},${assTime(times[i + k + 1])},Cap,,0,0,0,,${shown}`);
    }
  }
  return lines;
}

function captionFile(lines: string[], w: number, h: number): string {
  const size = Math.round(h * 0.052);
  return [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${w}`, `PlayResY: ${h}`, 'WrapStyle: 0', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Cap,DejaVu Sans,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${Math.round(size * 0.14)},${Math.round(size * 0.06)},2,${Math.round(w * 0.08)},${Math.round(w * 0.08)},${Math.round(h * 0.3)},1`,
    '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...lines, '',
  ].join('\n');
}

// ---------- placing the voice at the right moments --------------------------------------------

type Piece = { text: string; start: number; length: number; from: number; to: number };

/** The pauses in the voice (where it can be cut between lines). */
async function pauses(wav: string): Promise<number[]> {
  const rep = await ffReport(['-v', 'info', '-i', wav, '-af', 'silencedetect=noise=-35dB:d=0.12', '-f', 'null', '-']);
  const starts = [...rep.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...rep.matchAll(/silence_end:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
  return starts.map((s, i) => (ends[i] !== undefined ? (s + ends[i]) / 2 : NaN)).filter((x) => Number.isFinite(x) && x > 0.2);
}

/**
 * Cut the voice into the script's lines (at its pauses) and put each line at its time in the clip
 * (a little faster, up to 1.18×, when it would not fit). Writes one voice track as long as the clip.
 */
async function placeVoice(wav: string, lines: Line[], dur: number, work: string): Promise<{ track: string; pieces: Piece[] }> {
  const len = (await probe(wav)).duration;
  const cuts: number[] = [];
  const groups: Line[][] = [[lines[0]]];
  if (lines.length > 1) {
    const marks = await pauses(wav).catch(() => [] as number[]);
    const total = lines.reduce((a, l) => a + l.text.length, 0) || 1;
    let chars = 0;
    for (let k = 0; k < lines.length - 1; k++) {
      chars += lines[k].text.length;
      const target = (len * chars) / total;
      const prev = cuts.length ? cuts[cuts.length - 1] : 0;
      const best = marks.filter((m) => m > prev + 0.3 && m < len - 0.3).sort((x, y) => Math.abs(x - target) - Math.abs(y - target))[0];
      if (best !== undefined && Math.abs(best - target) < 1.2) { cuts.push(best); groups.push([lines[k + 1]]); }
      else groups[groups.length - 1].push(lines[k + 1]); // no pause there: this line stays with the one before
    }
  }
  const bounds = [0, ...cuts, len];
  const raw = groups.map((gr, i) => ({ text: gr.map((l) => l.text).join(' '), want: Math.max(DELAY, gr[0].at), from: bounds[i], to: bounds[i + 1] }));
  const end = dur - 0.3;
  let tempo = 1;
  let starts: number[] = [];
  for (const t of [1, 1.06, 1.12, 1.18]) {
    tempo = t;
    starts = [];
    let prevEnd = 0;
    for (const p of raw) { const st = Math.max(p.want, prevEnd + 0.08); starts.push(st); prevEnd = st + (p.to - p.from) / t; }
    if (prevEnd <= end) break;
  }
  // still too long: pull the parts earlier from the end (never before the one before it)
  let limit = end;
  for (let i = raw.length - 1; i >= 0; i--) {
    const L = (raw[i].to - raw[i].from) / tempo;
    if (starts[i] + L > limit) starts[i] = Math.max(i === 0 ? 0.1 : 0, limit - L);
    limit = starts[i] - 0.08;
  }
  const pieces: Piece[] = raw.map((p, i) => ({ text: p.text, start: starts[i], length: Math.min((p.to - p.from) / tempo, Math.max(0.3, dur - starts[i])), from: p.from, to: p.to }));
  const parts = pieces.map((p, i) => `[s${i}]atrim=start=${p.from.toFixed(3)}:end=${p.to.toFixed(3)},asetpts=PTS-STARTPTS${tempo !== 1 ? `,atempo=${tempo}` : ''},adelay=delays=${Math.round(p.start * 1000)}:all=1[p${i}]`);
  const graph = pieces.length === 1
    ? `[0:a]${parts[0].slice(4, -4)},apad=whole_dur=${dur.toFixed(2)}[v]`
    : `[0:a]asplit=${pieces.length}${pieces.map((_, i) => `[s${i}]`).join('')};${parts.join(';')};${pieces.map((_, i) => `[p${i}]`).join('')}amix=inputs=${pieces.length}:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur=${dur.toFixed(2)}[v]`;
  const track = path.join(work, 'voice-track.wav');
  await run('ffmpeg', ['-y', '-v', 'error', '-i', wav, '-filter_complex', graph, '-map', '[v]', '-ac', '1', '-ar', '24000', '-t', dur.toFixed(2), track], 120_000);
  return { track, pieces };
}

// ---------- one clip ------------------------------------------------------------------------

async function narrateClip(c: LibraryClip): Promise<{ style: string; script: string; size: number }> {
  const db = await readDb();
  const key = db.secrets.gemini.apiKey;
  if (!key) throw new Error('Add your Gemini key in Settings — the narrator uses Gemini.');
  if (!c.file) throw new Error('The clip file is gone.');
  const n = db.narration;
  const job = db.jobs.find((j) => j.id === c.jobId);
  const style: NarrationStyle = c.narrationStyle || job?.narrationStyle || n.style;

  // Always start from the untouched clip (so narrating again never stacks voices).
  const orig = originalOf(c.file);
  // (a clip that already has the face cam is narrated from its copy without it; the face cam is made again afterwards)
  if (!(await fs.stat(orig).catch(() => null))) {
    const noCam = c.file.replace(/(\.[^.]+)?$/, '.nolayout$1');
    await fs.copyFile((await fs.stat(noCam).catch(() => null)) ? noCam : c.file, orig);
  }
  const info = await probe(orig);
  const work = path.join(path.dirname(c.file), `.narr-${c.id}`);
  await fs.mkdir(work, { recursive: true });
  try {
    // Gemini must SEE the clip: without it the words would be a guess that does not match the picture (tries again later).
    let video: { uri: string; mimeType: string; name: string };
    try { const f = await uploadToGemini(key, orig, `${c.title}.mp4`); video = { uri: f.uri, mimeType: f.mimeType || 'video/mp4', name: f.name }; }
    catch (e) { throw new Error(`Gemini could not watch the clip (${e instanceof Error ? e.message : e}) — it tries again, it never guesses`); }
    let script: Script;
    try { script = await writeScript(db, c, style, info.duration, video); } finally { void Promise.resolve(deleteGeminiFile(key, video.name)).catch(() => {}); }
    const used = (Object.keys(STYLE_INFO) as NarrationStyle[]).includes(script.style as NarrationStyle) ? (script.style as NarrationStyle) : style === 'auto' ? 'story' : style;

    const wav = path.join(work, 'voice.wav');
    await speak(key, script.text, voiceId(n.voice), STYLE_INFO[used].voice, wav);
    // Each line is spoken at its moment in the clip: the voice is cut at its pauses into the lines and each part is placed at its time.
    const placed = await placeVoice(wav, script.lines, info.duration, work);
    const track = placed.track;
    const spoken = placed.pieces.reduce((a, p) => a + p.length, 0);

    const ass = path.join(work, 'cap.ass');
    if (n.captions) await fs.writeFile(ass, captions(placed.pieces, info.width, info.height));
    const vol = Math.min(1, Math.max(0, n.gameVolume));
    const voice = `[1:a]volume=1.15[nv]`; // the voice is already normalised (a bigger boost clips and sounds harsh)
    const audio = info.audio
      ? `[0:a]volume=${vol.toFixed(2)}[ga];${voice};[ga][nv]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`
      : `${voice};[nv]apad=whole_dur=${info.duration.toFixed(2)}[a]`;
    const vid = n.captions ? `[0:v]ass='${ass.replace(/'/g, "\\'").replace(/:/g, '\\:')}'[v]` : '[0:v]null[v]';
    const out = path.join(work, 'out.mp4');
    await run('ffmpeg', ['-y', '-i', orig, '-i', track, '-filter_complex', `${vid};${audio}`, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-t', info.duration.toFixed(2), '-movflags', '+faststart', out]);
    // The mix must really carry the voice: a quiet or silent result is a failure (it tries again), never a clip with captions and no voice.
    const first = placed.pieces[0]?.start ?? DELAY;
    const vd = await ffReport(['-v', 'info', '-ss', String(first + 0.2), '-t', String(Math.max(1, Math.min(spoken, 6))), '-i', out, '-vn', '-af', 'volumedetect', '-f', 'null', '-']);
    const mean = Number(/mean_volume:\s*(-?[\d.]+)/.exec(vd)?.[1]);
    const hasA = (await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', out], 30_000)).includes('audio');
    if (!hasA) throw new Error('the narrated clip has no audio track');
    if (Number.isFinite(mean) && mean < -45) throw new Error(`the narration came out silent (${mean} dB)`);
    await fs.rename(out, c.file);
    // keep the voice and its timing: the gamer layout's mouth moves with it
    await fs.copyFile(track, voiceOf(c.file)).catch(() => {});
    await fs.writeFile(voiceInfoOf(c.file), JSON.stringify({ delay: 0, tempo: 1 })).catch(() => {}); // the saved voice already sits at the right times
    await fs.unlink(c.file.replace(/(\.[^.]+)?$/, '.nolayout$1')).catch(() => {}); // the old face-cam base is outdated now
    const st = await fs.stat(c.file);
    return { style: used, script: script.text, size: st.size };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- the worker step -----------------------------------------------------------------

const active = (c: LibraryClip) => !!c.file && c.watermarked === true && c.overlay !== 'pending' && !['posted', 'deleted', 'scheduled'].includes(c.status);

/** Runs every worker tick: decide which new clips get a narrator, then narrate one (in the background). */
export async function runNarration() {
  let db = await readDb();
  if (!db.narration.since) {
    await updateDb((d) => { d.narration.since = new Date().toISOString(); });
    db = await readDb();
  }
  const since = db.narration.since!;
  // New clips: narrate or skip (decided before the safety check sees them).
  for (const c of db.library.filter((x) => active(x) && x.narration === undefined && x.createdAt >= since)) {
    const yes = await wantsNarration(db, c).catch(() => false);
    await updateDb((d) => { const x = d.library.find((y) => y.id === c.id); if (x && x.narration === undefined) x.narration = yes ? 'pending' : 'skipped'; });
  }
  // A clip stuck on "working" after Nova restarted (a deploy) would block its layout and preview forever: start it again.
  if (!g.__narrating && db.library.some((x) => x.narration === 'working')) {
    await updateDb((d) => { for (const x of d.library) if (x.narration === 'working') { x.narration = 'pending'; x.narrationAt = null; } });
  }
  if (g.__narrating) return;
  db = await readDb();
  const c = db.library.find((x) => active(x) && x.narration === 'pending' && (!x.narrationAt || Date.now() - Date.parse(x.narrationAt) > 10 * 60_000));
  if (!c) return;
  g.__narrating = true;
  await updateDb((d) => { const x = d.library.find((y) => y.id === c.id); if (x) { x.narration = 'working'; x.narrationAt = new Date().toISOString(); } });
  void (async () => {
    try {
      const r = await narrateClip(c);
      const oldPreview = c.preview && c.preview !== c.file ? c.preview : null;
      await updateDb((d) => {
        const x = d.library.find((y) => y.id === c.id);
        if (!x) return;
        // Narrated again: the face cam is made again on the new voice (from the clip without the old face cam), with lip-sync.
        if (x.layout === 'done' || x.layout === 'failed' || x.needsCharacter) { x.layout = 'pending'; x.layoutRedo = true; x.layoutTries = 0; x.layoutAt = undefined; }
        x.narration = 'done'; x.narrationUsed = r.style as NarrationStyle; x.narrationScript = r.script; x.size = r.size; x.preview = null;
        x.narrationAt = new Date().toISOString();
        // Check it again with the new voice: the safety check runs on the narrated clip.
        if (x.safety && x.safety.status === 'done') x.safety = { ...x.safety, status: 'pending', tries: 0, override: false };
      });
      if (oldPreview) await fs.unlink(oldPreview).catch(() => {});
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[nova-narrate]', msg);
      await updateDb((d) => {
        const x = d.library.find((y) => y.id === c.id);
        if (!x) return;
        const tries = (x.narrationTries || 0) + 1;
        x.narrationTries = tries;
        x.narrationAt = new Date().toISOString();
        if (tries < MAX_TRIES) { x.narration = 'pending'; return; } // tries again in 10 minutes
        // Gave up: you decide (a silent clip without its narrator).
        x.narration = 'failed';
        x.narrationScript = `Narrator failed: ${msg.slice(0, 200)}`;
        if (x.status !== 'on_hold') { x.status = 'approval'; x.statusAt = new Date().toISOString(); x.line = null; }
      });
    } finally {
      g.__narrating = false;
    }
  })();
}

// ---------- voice test (Settings) -------------------------------------------------------

/** A short sample of a voice in a style, as mp3 (kept on the VM, so each one is made only once). */
export async function voiceSample(voice: string, style: NarrationStyle): Promise<Buffer> {
  if (!VOICES.some((v) => v.id === voice)) throw new Error('Unknown voice.');
  const db = await readDb();
  const key = db.secrets.gemini.apiKey;
  if (!key) throw new Error('Add your Gemini key in Settings — the voice comes from Gemini.');
  const dir = path.join(process.cwd(), 'data', 'voice-samples');
  const mp3 = path.join(dir, `v3-${voice}-${style}.mp3`);
  const cached = await fs.readFile(mp3).catch(() => null);
  if (cached) return cached;
  await fs.mkdir(dir, { recursive: true });
  const wav = path.join(dir, `v3-${voice}-${style}.wav`);
  try {
    await speak(key, STYLE_INFO[style].sample, voice, STYLE_INFO[style].voice, wav);
    await run('ffmpeg', ['-y', '-i', wav, '-c:a', 'libmp3lame', '-b:a', '96k', mp3], 60_000);
    return await fs.readFile(mp3);
  } finally {
    await fs.unlink(wav).catch(() => {});
  }
}
