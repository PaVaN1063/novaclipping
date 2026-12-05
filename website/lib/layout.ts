// Studio "gamer layout": your layout picture (a bordered picture with the gamer inside, uploaded in Gallery → Photos)
// covers the TOP of the clip at full width; the gameplay is shown below it. When the narrator spoke on the clip,
// the gamer's mouth opens and closes with the voice and her head sways and bobs a little (a simple talking motion, not exact lip-sync).
// The watermark stays at the bottom of the clip.
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { advance, getSettings, list as galleryList, markSince, mouthOf, nextCharacter } from './gallery';
import { burnBottom, cleanCopy } from './watermark';
import { readDb, updateDb, type LibraryClip } from './store';

const STUDIO_OUTPUT = process.env.STUDIO_OUTPUT || '/studio-output';
const MAX_TRIES = 3;
const FRAME = 0.04; // the mouth is decided 25 times a second
const MOUTH_STRETCH = [1, 1.1, 1.22, 1.38]; // closed → wide open

type G = { __layouting?: boolean };
const g = globalThis as unknown as G;

export const nolayoutOf = (file: string) => file.replace(/(\.[^.]+)?$/, '.nolayout$1');
export const voiceOf = (file: string) => file.replace(/(\.[^.]+)?$/, '.voice.wav');
export const voiceInfoOf = (file: string) => file.replace(/(\.[^.]+)?$/, '.voice.json');

const isStudio = (c: LibraryClip) => !!c.file && path.resolve(c.file).startsWith(path.resolve(STUDIO_OUTPUT) + path.sep);

/** True while a clip must wait for its layout (so nothing previews, checks or posts it half done). */
export function layoutWaiting(c: LibraryClip, since: string | null) {
  if (c.layout === 'pending' || c.layout === 'working') return true;
  return c.layout === undefined && (isStudio(c) || !!c.montage) && !!since && c.createdAt >= since; // not decided yet
}

function run(cmd: string, args: string[], timeoutMs = 900_000): Promise<{ out: Buffer; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn('nice', ['-n', '5', cmd, ...args]);
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve({ out: Buffer.concat(out), err }) : reject(new Error(code === null ? `${cmd} was stopped: the VM ran out of memory or it took over ${Math.round(timeoutMs / 60_000)} minutes` : `${cmd} exited ${code}: ${err.trim().split('\n').slice(-2).join(' ')}`)); });
  });
}

async function size(file: string): Promise<{ w: number; h: number; dur: number }> {
  const { out } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], 30_000);
  const j = JSON.parse(out.toString()) as { streams?: { width?: number; height?: number }[]; format?: { duration?: string } };
  return { w: j.streams?.[0]?.width || 1080, h: j.streams?.[0]?.height || 1920, dur: Number(j.format?.duration) || 30 };
}
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Mouth openness (0–3) every FRAME seconds of the voice file. */
async function envelope(wav: string): Promise<number[]> {
  const { out } = await run('ffmpeg', ['-v', 'error', '-i', wav, '-f', 's16le', '-ac', '1', '-ar', '8000', '-'], 120_000);
  const n = Math.floor(out.length / 2);
  const per = 8000 * FRAME;
  const rms: number[] = [];
  for (let i = 0; i + per <= n; i += per) {
    let s = 0;
    for (let k = 0; k < per; k++) { const v = out.readInt16LE((i + k) * 2); s += v * v; }
    rms.push(Math.sqrt(s / per));
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const ref = Math.max(300, sorted[Math.floor(sorted.length * 0.9)] || 1);
  const raw = rms.map((v) => { const x = v / ref; return x < 0.12 ? 0 : x < 0.38 ? 1 : x < 0.7 ? 2 : 3; });
  // smooth: a state must last 2 frames, so the mouth does not flicker
  return raw.map((v, i) => (raw[i - 1] === v || raw[i + 1] === v ? v : raw[i - 1] ?? v));
}

async function hasAudio(f: string) {
  const { out } = await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', f], 30_000);
  return out.toString().includes('audio');
}

async function layoutClip(c: LibraryClip): Promise<{ r: 'skipped' | 'done'; photo: string | null }> {
  const file = c.file!;
  const orig = nolayoutOf(file);
  await fs.copyFile(file, orig); // the file is still without its layout (new, or narrated again): this is the base
  const cam = await nextCharacter((c.layoutTries || 0) >= 1); // a video that failed once: the next try uses a photo
  if (!cam) return { r: 'skipped', photo: null };
  // "Add character" on an older clip: its picture comes from the clean copy (no old watermark), its sound from the current file
  const redo = (!!c.layoutRedo || !isStudio(c)) && !!(await fs.stat(cleanCopy(file)).catch(() => null)); // montages are always rebuilt from the clean copy
  const base = redo ? cleanCopy(file) : orig;
  const { w: W, h: H, dur } = await size(base);
  const work = path.join(path.dirname(file), `.layout-${c.id}`);
  await fs.mkdir(work, { recursive: true });
  try {
    // 1. the layout picture at full width (never more than 60% of the height)
    const pic = await size(cam.file);
    const Lh = even(Math.min(Math.round((W * pic.h) / pic.w), Math.floor(H * 0.6)));
    const isVideo = cam.kind === 'videos';
    const top = path.join(work, 'top.png');
    if (!isVideo) await run('ffmpeg', ['-y', '-v', 'error', '-i', cam.file, '-vf', `scale=${W}:${Lh}:force_original_aspect_ratio=increase,crop=${W}:${Lh},setsar=1`, '-frames:v', '1', top]);
    const Gh = H - Lh;

    // 2. the talking mouth (only when the narrator spoke and the mouth was marked on this picture)
    const mouth = isVideo ? null : await mouthOf(path.basename(cam.file)); // a Gallery video just plays (looped) on top
    const voice = voiceOf(file);
    const info = await fs.readFile(voiceInfoOf(file), 'utf8').then((t) => JSON.parse(t) as { delay: number; tempo: number }).catch(() => null);
    const hasVoice = !isVideo && !!info && !!(await fs.stat(voice).catch(() => null));
    // A big character video is made small ONCE (the right size, 25 fps, 20 s) and that copy is looped on every clip: decoding the original each time was too heavy.
    let charFile = cam.file;
    if (isVideo) {
      const prepDir = path.join(path.dirname(cam.file), '..', 'prep');
      await fs.mkdir(prepDir, { recursive: true });
      const prep = path.join(prepDir, `${path.basename(cam.file)}.${W}x${Lh}.mp4`);
      if (!(await fs.stat(prep).catch(() => null))) {
        const tmp = `${prep}.part.mp4`;
        await run('ffmpeg', ['-y', '-v', 'error', '-i', cam.file, '-an', '-t', '20', '-vf', `scale=${W}:${Lh}:force_original_aspect_ratio=increase,crop=${W}:${Lh},setsar=1,fps=25`,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p', '-threads', '2', '-movflags', '+faststart', tmp], 600_000);
        await fs.rename(tmp, prep);
      }
      charFile = prep;
    }
    const inputs = isVideo ? ['-i', base, '-stream_loop', '-1', '-i', charFile] : ['-i', base, '-loop', '1', '-framerate', '25', '-t', dur.toFixed(2), '-i', top];
    let graph = `[0:v]scale=${W}:${H},setsar=1,crop=${W}:${Gh}:0:${H - Gh}[game]`;
    let stream = '[1:v]'; // the layout picture (gets the mouth, then the head motion)
    if (isVideo) { graph += `;[1:v]scale=${W}:${Lh}:force_original_aspect_ratio=increase,crop=${W}:${Lh},setsar=1,fps=25[cv]`; stream = '[cv]'; }
    if (mouth && hasVoice) {
      const pw = even(mouth.w * W);
      const ph = even(pw * 0.6);
      const px = Math.max(0, Math.min(W - pw, Math.round(mouth.x * W - pw / 2)));
      const py = Math.max(0, Math.min(Lh - ph, Math.round(mouth.y * Lh - ph / 2)));
      for (let i = 0; i < MOUTH_STRETCH.length; i++) {
        await run('ffmpeg', ['-y', '-v', 'error', '-i', top, '-vf',
          `crop=${pw}:${ph}:${px}:${py},scale=${pw}:${even(ph * MOUTH_STRETCH[i])}:flags=bicubic,crop=${pw}:${ph},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*clip((1-hypot(2*X/W-1,2*Y/H-1))*3,0,1)'`,
          '-frames:v', '1', path.join(work, `m${i}.png`)]);
      }
      const env = await envelope(voice);
      const list = ['ffconcat version 1.0'];
      let state = 0;
      let run0 = info!.delay; // closed until the voice starts
      const push = (s: number, d: number) => { if (d > 0.001) list.push(`file 'm${s}.png'`, `duration ${d.toFixed(3)}`); };
      for (const s of env) {
        const d = FRAME / info!.tempo;
        if (s === state) run0 += d; else { push(state, run0); state = s; run0 = d; }
      }
      push(state, run0);
      push(0, Math.max(0.5, dur)); // closed for the rest of the clip
      list.push("file 'm0.png'");
      await fs.writeFile(path.join(work, 'mouth.txt'), list.join('\n'));
      inputs.push('-f', 'concat', '-safe', '0', '-i', path.join(work, 'mouth.txt'));
      graph += `;[2:v]fps=25,format=rgba[mo];[1:v]format=rgba[p0];[p0][mo]overlay=${px}:${py}:format=auto:eof_action=repeat[pm]`;
      stream = '[pm]';
    }
    if (hasVoice) {
      // head motion: a slow sway and bob (the picture is enlarged 8% so no edge shows; no tilt, it made the clip about twice as slow to render)
      const zw = even(W * 1.08);
      const zh = even(Lh * 1.08);
      const sway = Math.round(W * 0.013);
      const bob = Math.round(Lh * 0.012);
      graph += `;${stream}scale=${zw}:${zh},crop=${W}:${Lh}:x='(iw-${W})/2+${sway}*sin(2*PI*t*0.4)':y='(ih-${Lh})/2+${bob}*sin(2*PI*t*0.75+1)',setsar=1[hm]`;
      stream = '[hm]';
    }
    graph += `;${stream}[game]vstack=inputs=2[lm]`;
    const last = 'lm';
    const out = path.join(work, 'out.mp4');
    let audio = '0:a?';
    if (redo) { audio = `${inputs.filter((x) => x === '-i').length}:a?`; inputs.push('-i', orig); }
    await run('ffmpeg', ['-y', '-v', 'error', ...inputs, '-filter_complex', `${graph};[${last}]format=yuv420p[v]`, '-map', '[v]', '-map', audio,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-threads', '0', '-c:a', 'copy', '-t', dur.toFixed(2), '-movflags', '+faststart', out]);
    let st = await fs.stat(out);
    if (st.size < 10_000) throw new Error('the layout file came back empty');
    if ((await hasAudio(redo ? orig : base)) && !(await hasAudio(out))) throw new Error('the layout lost the clip sound');
    let finished = out;
    if (redo) { // the watermark goes at the bottom, as on every Studio clip
      finished = path.join(work, 'out-wm.mp4');
      await burnBottom(out, finished);
      st = await fs.stat(finished);
      if (st.size < 10_000) throw new Error('the watermarked layout file came back empty');
    }
    await fs.rename(finished, file);
    await advance(); // the next Studio clip takes the next layout picture
    return { r: 'done', photo: (isVideo ? 'v:' : '') + path.basename(cam.file) };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

/** Runs every worker tick: decide which new Studio clips get the layout, then make one (in the background). */
export async function runLayout() {
  let s = await getSettings();
  if (!s.since) { await markSince(); s = await getSettings(); }
  const since = s.since!;
  let db = await readDb();
  const narrDone = (c: LibraryClip) => {
    if (c.narration === 'pending' || c.narration === 'working') return false;
    return !(c.narration === undefined && db.narration.when !== 'off' && db.narration.since && c.createdAt >= db.narration.since);
  };
  const live = (c: LibraryClip) => !!c.file && c.watermarked === true && (isStudio(c) || !!c.montage) && !['posted', 'deleted', 'scheduled'].includes(c.status);
  const photos = s.enabled ? (await galleryList('videos')).length + (await galleryList('photos')).length : 0;
  // Only videos taken from your Google Drive games get the character by themselves (their montages too). Other clips (a link, an upload) ask you: Add character.
  const fromDrive = (x: LibraryClip) => !!db.jobs.find((j) => j.id === x.jobId)?.drive;
  // New clips: layout or skip (decided before the safety check sees them).
  const undecided = db.library.filter((x) => live(x) && x.layout === undefined && x.createdAt >= since);
  if (undecided.length) {
    await updateDb((d) => { for (const x of d.library) if (undecided.some((u) => u.id === x.id) && x.layout === undefined) { x.layout = photos && fromDrive(x) ? 'pending' : 'skipped'; if (fromDrive(x)) x.needsCharacter = true; } });
    db = await readDb();
  }
  // Gaming clips from Google Drive are never posted without the character: mark them all (older ones too) and queue the ones that have none yet.
  const gaming = db.library.filter((x) => !x.song && x.needsCharacter === undefined && fromDrive(x) && !['posted', 'deleted'].includes(x.status));
  const backfill = photos ? db.library.filter((x) => live(x) && fromDrive(x) && (x.layout === undefined || x.layout === 'skipped') && ['confirm', 'approval', 'ready', 'on_hold'].includes(x.status)) : [];
  if (gaming.length || backfill.length) {
    await updateDb((d) => {
      for (const x of d.library) {
        if (gaming.some((u) => u.id === x.id)) x.needsCharacter = true;
        if (backfill.some((u) => u.id === x.id) && (x.layout === undefined || x.layout === 'skipped')) { x.layout = 'pending'; x.layoutRedo = true; x.layoutTries = 0; x.layoutAt = undefined; x.layoutError = null; }
      }
    });
    db = await readDb();
  }
  // A clip stuck on "working" after Nova restarted (a deploy) would wait forever: nobody is making it, so start it again.
  if (!g.__layouting && db.library.some((x) => x.layout === 'working')) {
    await updateDb((d) => { for (const x of d.library) if (x.layout === 'working') { x.layout = 'pending'; x.layoutAt = undefined; } });
    db = await readDb();
  }
  if (g.__layouting) return;
  const c = db.library.find((x) => live(x) && x.layout === 'pending' && narrDone(x) && (!x.layoutAt || Date.now() - Date.parse(x.layoutAt) > 60_000));
  if (!c) return;
  g.__layouting = true;
  const t0 = Date.now();
  await updateDb((d) => { const x = d.library.find((y) => y.id === c.id); if (x) { x.layout = 'working'; x.layoutAt = new Date().toISOString(); } });
  void (async () => {
    try {
      const { r, photo } = await layoutClip(c);
      console.log(`[nova-layout] ${c.id}: ${r} in ${Math.round((Date.now() - t0) / 1000)}s`);
      const st = await fs.stat(c.file!).catch(() => null);
      const oldPreview = c.preview && c.preview !== c.file ? c.preview : null;
      await updateDb((d) => {
        const x = d.library.find((y) => y.id === c.id);
        if (!x) return;
        x.layout = r; x.layoutAt = new Date().toISOString();
        if (r === 'done') { x.layoutPhoto = photo; x.layoutError = null; }
        if (r === 'done') { x.size = st?.size || x.size; x.preview = null; }
      });
      if (r === 'done' && oldPreview) await fs.unlink(oldPreview).catch(() => {});
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[nova-layout]', msg);
      await updateDb((d) => {
        const x = d.library.find((y) => y.id === c.id);
        if (!x) return;
        const tries = (x.layoutTries || 0) + 1;
        x.layoutTries = tries; x.layoutAt = new Date().toISOString(); x.layoutError = msg.slice(0, 300);
        x.layout = tries < MAX_TRIES ? 'pending' : 'failed'; // gave up: the clip goes on without the layout
      });
    } finally {
      g.__layouting = false;
    }
  })();
}
