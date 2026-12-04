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
import { voiceInfoOf, voiceOf } from './layout';
import { readDb, updateDb, type Db, type LibraryClip, type NarrationStyle } from './store';

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const TTS_MODELS = ['gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-tts'];
const WORDS_PER_SEC = 2.4;
const DELAY = 0.4; // the voice starts this many seconds in
const MAX_TRIES = 3;

type G = { __narrating?: boolean };
const g = globalThis as unknown as G;

export const STYLE_INFO: Record<NarrationStyle, { label: string; write: string; voice: string; about?: string; sample: string }> = {
  auto: { label: 'Auto (AI picks)', write: 'Pick the style below that fits this clip best.', voice: 'naturally, matching the mood', about: 'The AI picks the best style for each clip.', sample: "Hey! This is how I'll sound on your clips. Let's make something people can't scroll past." },
  story: { label: 'Storyteller', write: 'A cinematic storyteller telling what happens as a little story ("Our hero…", "Little did he know…"), building to the moment.', voice: 'like a warm, captivating storyteller', sample: 'Our hero thought it was just another quiet night. Little did he know, something was waiting in the dark.' },
  funny: { label: 'Making fun', write: 'A playful roast: tease the player’s mistakes and silly moments with witty, sarcastic jokes. Light and friendly, never mean about real people.', voice: 'with playful, teasing sarcasm, laughing a little', sample: 'Oh no. He really jumped without checking. Again. Ten out of ten confidence, zero out of ten skill.' },
  love: { label: 'Love', write: 'A sweet, wholesome love-story narration: treat what happens as cute romance or a heartfelt bond (player and pet, two characters, the player and their build).', voice: 'softly and sweetly, full of warmth', sample: 'And just like that, he built her a little house by the river. Some love stories are made of blocks.' },
  hype: { label: 'Hype', write: 'An excited esports commentator calling the action, building hype to the big moment.', voice: 'with high-energy, excited commentator hype', sample: 'Three enemies, one shot left, and he does it! What a play! Are you kidding me?' },
  mystery: { label: 'Mystery', write: 'A suspenseful, slightly creepy mystery narration that builds tension and ends on a twist or cliffhanger.', voice: 'in a low, suspenseful, mysterious whisper', sample: 'The door was open. It was never open. And somewhere below, something started to dig.' },
  kids: { label: 'Kids', write: 'A gentle, simple, cheerful narration for young children. Short easy words, friendly and positive, nothing scary.', voice: 'gently and cheerfully, like reading to a small child', sample: 'Look at the little sheep! Can you count them with me? One, two, three. Yay!' },
};
export const VOICES: { id: string; label: string }[] = [
  { id: 'Leda', label: 'Leda — young, light' },
  { id: 'Aoede', label: 'Aoede — breezy' },
  { id: 'Kore', label: 'Kore — clear, firm' },
  { id: 'Zephyr', label: 'Zephyr — bright' },
  { id: 'Sulafat', label: 'Sulafat — warm' },
  { id: 'Achernar', label: 'Achernar — soft' },
];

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
  const spoken = (await clipText(c)).trim();
  const words = spoken ? spoken.split(/\s+/).length : 0;
  const secs = c.duration || 30;
  return words / secs < 0.4; // talking is ~2–3 words a second
}

// ---------- script --------------------------------------------------------------------------

type Script = { style: string; text: string };

async function writeScript(db: Db, c: LibraryClip, style: NarrationStyle, secs: number, video: { uri: string; mimeType: string } | null): Promise<Script> {
  const words = Math.max(8, Math.floor((secs - DELAY - 1) * WORDS_PER_SEC));
  const styles = (Object.keys(STYLE_INFO) as NarrationStyle[]).filter((s) => s !== 'auto' && s !== 'kids').map((s) => `- ${s}: ${STYLE_INFO[s].write}`).join('\n');
  const job = db.jobs.find((j) => j.id === c.jobId);
  const game = job?.drive?.category ? `${job.drive.category}` : 'a video game';
  const prompt = [
    `You write the voice-over for a ${Math.round(secs)}-second vertical short (YouTube Shorts / Instagram Reels) of ${game} gameplay that has no talking.`,
    `Clip title: “${c.title}”.${c.description ? ` Description: ${c.description.slice(0, 300)}` : ''}`,
    video ? 'Watch the clip and narrate what actually happens on screen, in order, timed so the big moment lands when it happens.' : 'Narrate what most likely happens, based on the title.',
    style === 'auto' ? `Style — pick the best one for this clip:\n${styles}` : `Style — ${style}: ${STYLE_INFO[style].write}`,
    `Rules: spoken by one young woman narrator. English. About ${words} words (never more than ${words + 5}). Hook in the first sentence. Short sentences. No emojis, no hashtags, no stage directions, no sound effects in brackets, no names of real people. End with a punchy line.`,
    'Answer JSON: {"style": the style key you used, "text": the narration}.',
  ].join('\n\n');
  const schema = { type: 'OBJECT', properties: { style: { type: 'STRING' }, text: { type: 'STRING' } }, required: ['style', 'text'] };
  const r = await askJson<Script>(db, prompt, schema, { video });
  const text = (r.data.text || '').replace(/[\[(][^\])]*[\])]/g, '').replace(/[#*_]/g, '').replace(/\s+/g, ' ').trim();
  if (text.split(' ').length < 4) throw new Error('The AI wrote no narration.');
  return { style: r.data.style, text };
}

// ---------- voice ---------------------------------------------------------------------------

/** Gemini text-to-speech → a .wav file. */
async function speak(key: string, text: string, voice: string, how: string, out: string) {
  const errors: string[] = [];
  for (const model of TTS_MODELS) {
    try {
      const r = await fetch(`${GEMINI}/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `Read this ${how}, at a lively pace for a short video:\n${text}` }] }],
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
      await run('ffmpeg', ['-y', '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', pcm, out], 60_000);
      await fs.unlink(pcm).catch(() => {});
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

/** Word-by-word captions: 3 words on screen, the one being said in yellow. */
function captions(text: string, start: number, length: number, w: number, h: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  // Longer words and pauses after punctuation take longer.
  const weight = words.map((x) => Math.max(2, x.replace(/[^\p{L}\p{N}]/gu, '').length) + (/[.!?]$/.test(x) ? 4 : /[,;:]$/.test(x) ? 2 : 0));
  const total = weight.reduce((a, b) => a + b, 0) || 1;
  const times: number[] = [];
  let t = start;
  for (const wgt of weight) { times.push(t); t += (wgt / total) * length; }
  times.push(start + length);
  const size = Math.round(h * 0.052);
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += 3) {
    const group = words.slice(i, i + 3);
    for (let k = 0; k < group.length; k++) {
      const shown = group.map((x, j) => (j === k ? `{\\c&H00E5FF&\\fscx110\\fscy110}${assEsc(x.toUpperCase())}{\\r}` : assEsc(x.toUpperCase()))).join(' ');
      lines.push(`Dialogue: 0,${assTime(times[i + k])},${assTime(times[i + k + 1])},Cap,,0,0,0,,${shown}`);
    }
  }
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
  if (!(await fs.stat(orig).catch(() => null))) await fs.copyFile(c.file, orig);
  const info = await probe(orig);
  const work = path.join(path.dirname(c.file), `.narr-${c.id}`);
  await fs.mkdir(work, { recursive: true });
  try {
    let video: { uri: string; mimeType: string; name: string } | null = null;
    try { const f = await uploadToGemini(key, orig, `${c.title}.mp4`); video = { uri: f.uri, mimeType: f.mimeType || 'video/mp4', name: f.name }; } catch { video = null; }
    let script: Script;
    try { script = await writeScript(db, c, style, info.duration, video); } finally { if (video) void Promise.resolve(deleteGeminiFile(key, video.name)).catch(() => {}); }
    const used = (Object.keys(STYLE_INFO) as NarrationStyle[]).includes(script.style as NarrationStyle) ? (script.style as NarrationStyle) : style === 'auto' ? 'story' : style;

    const wav = path.join(work, 'voice.wav');
    await speak(key, script.text, n.voice || 'Leda', STYLE_INFO[used].voice, wav);
    const voiceLen = (await probe(wav)).duration;
    const room = Math.max(3, info.duration - DELAY - 0.3);
    const tempo = Math.min(1.35, Math.max(1, voiceLen / room));
    const spoken = Math.min(voiceLen / tempo, room);

    const ass = path.join(work, 'cap.ass');
    if (n.captions) await fs.writeFile(ass, captions(script.text, DELAY + 0.05, spoken, info.width, info.height));
    const vol = Math.min(1, Math.max(0, n.gameVolume));
    const voice = `[1:a]atempo=${tempo.toFixed(3)},adelay=${Math.round(DELAY * 1000)}|${Math.round(DELAY * 1000)},volume=1.6[nv]`;
    const audio = info.audio
      ? `[0:a]volume=${vol.toFixed(2)}[ga];${voice};[ga][nv]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`
      : `${voice};[nv]apad=whole_dur=${info.duration.toFixed(2)}[a]`;
    const vid = n.captions ? `[0:v]ass='${ass.replace(/'/g, "\\'").replace(/:/g, '\\:')}'[v]` : '[0:v]null[v]';
    const out = path.join(work, 'out.mp4');
    await run('ffmpeg', ['-y', '-i', orig, '-i', wav, '-filter_complex', `${vid};${audio}`, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-t', info.duration.toFixed(2), '-movflags', '+faststart', out]);
    // The mix must really carry the voice: a quiet or silent result is a failure (it tries again), never a clip with captions and no voice.
    const vd = await ffReport(['-v', 'info', '-ss', String(DELAY + 0.3), '-t', String(Math.max(1, Math.min(spoken, 6))), '-i', out, '-vn', '-af', 'volumedetect', '-f', 'null', '-']);
    const mean = Number(/mean_volume:\s*(-?[\d.]+)/.exec(vd)?.[1]);
    const hasA = (await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', out], 30_000)).includes('audio');
    if (!hasA) throw new Error('the narrated clip has no audio track');
    if (Number.isFinite(mean) && mean < -45) throw new Error(`the narration came out silent (${mean} dB)`);
    await fs.rename(out, c.file);
    // keep the voice and its timing: the gamer layout's mouth moves with it
    await fs.copyFile(wav, voiceOf(c.file)).catch(() => {});
    await fs.writeFile(voiceInfoOf(c.file), JSON.stringify({ delay: DELAY, tempo })).catch(() => {});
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
        if (x.layout === 'done') x.layout = undefined; // narrated again: the layout is made again on the new voice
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
  const mp3 = path.join(dir, `${voice}-${style}.mp3`);
  const cached = await fs.readFile(mp3).catch(() => null);
  if (cached) return cached;
  await fs.mkdir(dir, { recursive: true });
  const wav = path.join(dir, `${voice}-${style}.wav`);
  try {
    await speak(key, STYLE_INFO[style].sample, voice, STYLE_INFO[style].voice, wav);
    await run('ffmpeg', ['-y', '-i', wav, '-c:a', 'libmp3lame', '-b:a', '96k', mp3], 60_000);
    return await fs.readFile(mp3);
  } finally {
    await fs.unlink(wav).catch(() => {});
  }
}
