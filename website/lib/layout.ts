// Nova Girl face cam ("gamer layout") for gaming clips from your Google Drive "My game" folder.
//
// The character sits in a strip across the TOP of the clip (about a third of the height) like a streamer's
// face cam; the gameplay fills the rest, cut around its middle (nothing important is lost and the
// watermark at the bottom stays). A thin accent line separates the two.
//
//  · Narrated clips get one of your Gallery PHOTOS with the mouth marked: her mouth opens and closes with
//    the narrator's voice (a simple lip-sync) and her head sways and bobs a little.
//  · Clips without narration get your Gallery VIDEO (looped), or a photo with a gentle idle motion.
//
// Robust on the small VM: no endless inputs, progress is watched (a stuck ffmpeg is stopped and the reason is
// shown), it waits while the VM is busy, and a clip that could not get its face cam after 3 tries is not blocked.
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { advance, filePath, getSettings, list as galleryList, markSince, mouthOf, type Kind } from './gallery';
import { burnBottom, cleanCopy } from './watermark';
import { readDb, updateDb, type Db, type LibraryClip } from './store';

const STUDIO_OUTPUT = process.env.STUDIO_OUTPUT || '/studio-output';
const MAX_TRIES = 3;
const FRAME = 0.04; // the mouth is decided 25 times a second
const MOUTH_STRETCH = [1, 1.1, 1.22, 1.38]; // closed → wide open
const TOP = 0.32; // the face cam strip: this part of the height
const FPS = 30;
// Studio clips watermarked from this time on carry the watermark at the BOTTOM (see watermark.ts).
const BOTTOM_WM_SINCE = '2026-12-04T05:00:00.000Z';

type G = { __layouting?: boolean; __layoutSkips?: number };
const g = globalThis as unknown as G;

export const nolayoutOf = (file: string) => file.replace(/(\.[^.]+)?$/, '.nolayout$1');
export const voiceOf = (file: string) => file.replace(/(\.[^.]+)?$/, '.voice.wav');
export const voiceInfoOf = (file: string) => file.replace(/(\.[^.]+)?$/, '.voice.json');

const isStudio = (c: LibraryClip) => !!c.file && path.resolve(c.file).startsWith(path.resolve(STUDIO_OUTPUT) + path.sep);

/** A clip from your Google Drive "My game" folder (or a montage of such a video): these get the face cam. */
export function isMyGame(db: Db, c: LibraryClip) {
  const j = db.jobs.find((x) => x.id === c.jobId);
  // the face cam goes on montages only (single clips are montage material, not posted)
  return !!j?.drive && j.drive.owner === 'own' && !c.song && !c.episode && !!c.montage;
}

/** True while a clip must wait for its layout (so nothing previews, checks or posts it half done). */
export function layoutWaiting(c: LibraryClip, since: string | null) {
  if (c.layout === 'pending' || c.layout === 'working') return true;
  return c.layout === undefined && (isStudio(c) || !!c.montage) && !!since && c.createdAt >= since; // not decided yet
}

// ---------- ffmpeg with progress watching --------------------------------------------------------

function run(cmd: string, args: string[], timeoutMs = 300_000): Promise<{ out: Buffer; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve({ out: Buffer.concat(out), err }) : reject(new Error(`${cmd} ${code === null ? 'was stopped' : `exited ${code}`}: ${err.trim().split('\n').slice(-2).join(' ')}`)); });
  });
}

/**
 * The big render. ffmpeg reports how far it got; if it stops moving for 2.5 minutes it is stopped with the
 * reason, and if it reached the end but does not quit, it is stopped and the finished file is used.
 */
function renderWatched(args: string[], dur: number, out: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const p = spawn('nice', ['-n', '5', 'ffmpeg', '-hide_banner', '-nostats', '-progress', 'pipe:1', ...args]);
    let err = '';
    let at = 0; // seconds of the clip written so far
    let moved = Date.now();
    let reachedEnd = 0;
    let why = '';
    p.stdout.on('data', (d: Buffer) => {
      for (const line of d.toString().split('\n')) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m) {
          const t = Number(m[1]) / 1e6;
          if (t > at + 0.01) { at = t; moved = Date.now(); }
          if (at >= dur - 0.1 && !reachedEnd) reachedEnd = Date.now();
        }
      }
    });
    p.stderr.on('data', (d) => (err = (err + d).slice(-3000)));
    const hardLimit = Math.max(8 * 60_000, dur * 30_000);
    const tick = setInterval(() => {
      const now = Date.now();
      if (reachedEnd && now - reachedEnd > 30_000) { why = 'finished-hung'; p.kill('SIGKILL'); }
      else if (now - moved > 150_000) { why = `stuck at ${at.toFixed(1)} of ${dur.toFixed(1)} s for 2.5 min`; p.kill('SIGKILL'); }
      else if (now - started > hardLimit) { why = `too slow: ${at.toFixed(1)} of ${dur.toFixed(1)} s after ${Math.round(hardLimit / 60_000)} min (the VM is very busy)`; p.kill('SIGKILL'); }
    }, 5_000);
    p.on('error', (e) => { clearInterval(tick); reject(e); });
    p.on('close', async (code) => {
      clearInterval(tick);
      if (code === 0) return resolve();
      if (why === 'finished-hung') {
        // it wrote the whole clip but did not quit: the file is fine if it plays to the end
        const ok = await probeDur(out).then((d2) => d2 >= dur - 0.6).catch(() => false);
        if (ok) return resolve();
      }
      const tail = err.trim().split('\n').filter((l) => !/^\s*$/.test(l)).slice(-2).join(' ');
      reject(new Error(why ? `ffmpeg ${why}${tail ? ` — ${tail}` : ''}` : code === null ? `ffmpeg was stopped by the system (out of memory?) at ${at.toFixed(1)} s` : `ffmpeg exited ${code}: ${tail}`));
    });
  });
}

async function probeDur(file: string) {
  const { out } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 30_000);
  return Number(out.toString().trim()) || 0;
}

async function size(file: string): Promise<{ w: number; h: number; dur: number }> {
  const { out } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], 30_000);
  const j = JSON.parse(out.toString()) as { streams?: { width?: number; height?: number }[]; format?: { duration?: string } };
  return { w: j.streams?.[0]?.width || 1080, h: j.streams?.[0]?.height || 1920, dur: Number(j.format?.duration) || 0 };
}
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

async function hasAudio(f: string) {
  const { out } = await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', f], 30_000);
  return out.toString().includes('audio');
}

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
  return raw.map((v, i) => (raw[i - 1] === v || raw[i + 1] === v ? v : raw[i - 1] ?? v)); // no flicker
}

// ---------- picking the character ---------------------------------------------------------------

type Cam = { file: string; kind: Kind; id: string };

// Photo lip-sync looked bad (Dec 2026): the face cam uses your Gallery video, talking or not. Photos are only
// used when there is no video, and then without the moving mouth. Set to true to bring the lip-sync back.
const LIP_SYNC = false;

/** The Gallery video first (they take turns); photos only when there is no video. */
async function pickCharacter(talking: boolean, noVideo: boolean): Promise<Cam | null> {
  const s = await getSettings();
  if (!s.enabled) return null;
  const photos = (await galleryList('photos')).sort((a, b) => a.id.localeCompare(b.id));
  const videos = noVideo ? [] : (await galleryList('videos')).sort((a, b) => a.id.localeCompare(b.id));
  const withMouth = photos.filter((p) => s.mouths[p.id]);
  const order: { kind: Kind; items: typeof photos }[] = LIP_SYNC && talking
    ? [{ kind: 'photos', items: withMouth }, { kind: 'photos', items: photos }, { kind: 'videos', items: videos }]
    : [{ kind: 'videos', items: videos }, { kind: 'photos', items: photos }];
  for (const o of order) {
    if (o.items.length) { const it = o.items[s.next % o.items.length]; return { file: filePath(o.kind, it.id), kind: o.kind, id: it.id }; }
  }
  return null;
}

/** Bottom-watermarked Studio clip (the watermark survives the middle cut) or not (montages, older clips). */
function bottomWatermark(c: LibraryClip) {
  if (c.wmAt) return c.wmAt === 'bottom'; // since 22 Dec 2026 montages too
  return isStudio(c) && c.createdAt >= BOTTOM_WM_SINCE;
}

// ---------- one clip -------------------------------------------------------------------------

async function layoutClip(c: LibraryClip): Promise<{ r: 'skipped' | 'done'; photo: string | null }> {
  const file = c.file!;
  const voice = voiceOf(file);
  const info = await fs.readFile(voiceInfoOf(file), 'utf8').then((t) => JSON.parse(t) as { delay?: number; tempo?: number }).catch(() => null);
  const talking = !!info && !!(await fs.stat(voice).catch(() => null));
  const cam = await pickCharacter(talking, (c.layoutTries || 0) >= 2); // the last try never uses the (heavier) video
  if (!cam) return { r: 'skipped', photo: null };

  // The current file already has the narrator (voice + captions). Bottom-watermarked clips keep their watermark
  // through the cut; the others (montages, older clips) lose their top watermark in the cut and get it at the bottom.
  const keepWm = bottomWatermark(c);
  const base = file;
  const { w: W, h: H, dur } = await size(base);
  if (!dur) throw new Error('could not read the clip length');
  const Lh = even(H * TOP);
  const Gh = H - Lh;
  // gameplay window: keep the middle; when the watermark is at the bottom keep down to just under it
  const y0 = keepWm ? clamp(Math.round(H * 0.885) - Gh, 0, H - Gh) : clamp(Math.round(H * 0.19), 0, H - Gh);

  const work = path.join(path.dirname(file), `.layout-${c.id}`);
  await fs.mkdir(work, { recursive: true });
  try {
    const inputs: string[] = ['-i', base];
    let graph = `[0:v]fps=${FPS},scale=${W}:${H},setsar=1,crop=${W}:${Gh}:0:${y0}[game]`;
    const line = `drawbox=x=0:y=ih-6:w=iw:h=6:color=0x7c5cff@0.95:t=fill`;

    if (cam.kind === 'videos') {
      // the Gallery video, made small once (right size, 20 s) and looped a fixed number of times (never endless)
      const prepDir = path.join(path.dirname(cam.file), '..', 'prep');
      await fs.mkdir(prepDir, { recursive: true });
      const prep = path.join(prepDir, `${path.basename(cam.file)}.${W}x${Lh}.mp4`);
      if (!(await fs.stat(prep).catch(() => null))) {
        const tmp = `${prep}.part.mp4`;
        await run('nice', ['-n', '5', 'ffmpeg', '-y', '-v', 'error', '-i', cam.file, '-an', '-t', '20', '-vf', `scale=${W}:${Lh}:force_original_aspect_ratio=increase,crop=${W}:${Lh},setsar=1,fps=${FPS}`,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-threads', '2', '-movflags', '+faststart', tmp], 900_000);
        await fs.rename(tmp, prep);
      }
      const plen = Math.max(1, await probeDur(prep));
      inputs.push('-stream_loop', String(Math.max(0, Math.ceil(dur / plen))), '-i', prep);
      graph += `;[1:v]fps=${FPS},setsar=1,${line}[top]`;
    } else {
      // the photo, scaled to cover the strip and cut around her face (the marked mouth)
      const pic = await size(cam.file);
      const k = Math.max(W / pic.w, Lh / pic.h);
      const sw = even(pic.w * k);
      const sh = even(pic.h * k);
      const mouth = await mouthOf(cam.id);
      const cx = Math.round((sw - W) / 2);
      const cy = clamp(Math.round(mouth ? mouth.y * sh - Lh * 0.62 : sh * 0.15), 0, sh - Lh);
      const top = path.join(work, 'top.png');
      await run('ffmpeg', ['-y', '-v', 'error', '-i', cam.file, '-vf', `scale=${sw}:${sh},crop=${W}:${Lh}:${cx}:${cy},setsar=1`, '-frames:v', '1', top]);
      inputs.push('-loop', '1', '-framerate', String(FPS), '-t', dur.toFixed(2), '-i', top);
      let stream = '[1:v]';

      // lip-sync: the mouth area opens and closes with the narrator's voice
      if (LIP_SYNC && mouth && talking) {
        const pw = even(clamp(mouth.w * sw, 24, W * 0.4));
        const ph = even(pw * 0.6);
        const px = clamp(Math.round(mouth.x * sw - cx - pw / 2), 0, W - pw);
        const py = clamp(Math.round(mouth.y * sh - cy - ph / 2), 0, Lh - ph);
        for (let i = 0; i < MOUTH_STRETCH.length; i++) {
          await run('ffmpeg', ['-y', '-v', 'error', '-i', top, '-vf',
            `crop=${pw}:${ph}:${px}:${py},scale=${pw}:${even(ph * MOUTH_STRETCH[i])}:flags=bicubic,crop=${pw}:${ph},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*clip((1-hypot(2*X/W-1,2*Y/H-1))*3,0,1)'`,
            '-frames:v', '1', path.join(work, `m${i}.png`)]);
        }
        const env = await envelope(voice);
        const delay = info?.delay ?? 0;
        const tempo = info?.tempo ?? 1;
        const list = ['ffconcat version 1.0'];
        let state = 0;
        let run0 = delay; // closed until the voice starts
        const push = (s: number, d: number) => { if (d > 0.001) list.push(`file 'm${s}.png'`, `duration ${d.toFixed(3)}`); };
        for (const s of env) {
          const d = FRAME / tempo;
          if (s === state) run0 += d; else { push(state, run0); state = s; run0 = d; }
        }
        push(state, run0);
        push(0, Math.max(0.5, dur)); // closed for the rest of the clip
        list.push("file 'm0.png'");
        await fs.writeFile(path.join(work, 'mouth.txt'), list.join('\n'));
        inputs.push('-f', 'concat', '-safe', '0', '-i', path.join(work, 'mouth.txt'));
        graph += `;[2:v]fps=${FPS},format=rgba[mo];[1:v]format=rgba[p0];[p0][mo]overlay=${px}:${py}:format=auto:eof_action=repeat[pm]`;
        stream = '[pm]';
      }
      // life: a slow sway, a bob and a breathing zoom (a little livelier while she talks)
      const zw = even(W * 1.08);
      const zh = even(Lh * 1.08);
      const sway = Math.round(W * (talking ? 0.013 : 0.008));
      const bob = Math.round(Lh * (talking ? 0.014 : 0.009));
      graph += `;${stream}scale=${zw}:${zh},crop=${W}:${Lh}:x='(iw-${W})/2+${sway}*sin(2*PI*t*0.35)':y='(ih-${Lh})/2+${bob}*sin(2*PI*t*${talking ? 0.8 : 0.5}+1)',setsar=1,format=yuv420p,${line}[top]`;
    }

    graph += `;[top][game]vstack=inputs=2:shortest=1,format=yuv420p[v]`;
    const out = path.join(work, 'out.mp4');
    await renderWatched(['-y', '-v', 'error', ...inputs, '-filter_complex', graph, '-map', '[v]', '-map', '0:a?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-threads', '2', '-c:a', 'copy', '-t', dur.toFixed(2), '-movflags', '+faststart', out], dur, out);
    let st = await fs.stat(out);
    if (st.size < 10_000) throw new Error('the face cam file came back empty');
    if ((await hasAudio(base)) && !(await hasAudio(out))) throw new Error('the face cam lost the clip sound');
    let finished = out;
    if (!keepWm) {
      finished = path.join(work, 'out-wm.mp4');
      await burnBottom(out, finished);
      st = await fs.stat(finished);
      if (st.size < 10_000) throw new Error('the watermarked face cam file came back empty');
    }
    // keep the clip without the face cam once (Add character again, or a new narration, starts from it)
    if (!(await fs.stat(nolayoutOf(file)).catch(() => null))) await fs.copyFile(file, nolayoutOf(file)).catch(() => {});
    await fs.rename(finished, file);
    await advance(); // the next clip takes the next picture
    return { r: 'done', photo: (cam.kind === 'videos' ? 'v:' : '') + cam.id };
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- the worker step ------------------------------------------------------------------

/** Runs every worker tick: decide which new clips get the face cam, then make one (in the background). */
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
  const items = s.enabled ? (await galleryList('videos')).length + (await galleryList('photos')).length : 0;
  const mine = (x: LibraryClip) => isMyGame(db, x);

  // Tidy up: only "My game" clips need the face cam; with an empty or switched-off Gallery nothing is held back.
  const wrong = db.library.filter((x) => !['posted', 'deleted'].includes(x.status) && (
    (x.needsCharacter && (!mine(x) || !items) && x.layout !== 'done') ||
    (!mine(x) && x.layout === 'pending' && !x.layoutRedo)));
  if (wrong.length) {
    await updateDb((d) => { for (const x of d.library) if (wrong.some((w) => w.id === x.id)) { x.needsCharacter = false; if (x.layout === 'pending' && !x.layoutRedo) x.layout = 'skipped'; } });
    db = await readDb();
  }

  // New clips: face cam or not (decided before the safety check sees them).
  const undecided = db.library.filter((x) => live(x) && x.layout === undefined && x.createdAt >= since);
  if (undecided.length) {
    await updateDb((d) => {
      for (const x of d.library) {
        if (!undecided.some((u) => u.id === x.id) || x.layout !== undefined) continue;
        const yes = !!items && mine(x);
        x.layout = yes ? 'pending' : 'skipped';
        x.needsCharacter = yes;
      }
    });
    db = await readDb();
  }

  // A clip stuck on "working" after Nova restarted (a deploy): nobody is making it, start it again.
  if (!g.__layouting && db.library.some((x) => x.layout === 'working')) {
    await updateDb((d) => { for (const x of d.library) if (x.layout === 'working') { x.layout = 'pending'; x.layoutAt = undefined; } });
    db = await readDb();
  }
  if (g.__layouting) return;
  const c = db.library.find((x) => live(x) && x.layout === 'pending' && narrDone(x) && (!x.layoutAt || Date.now() - Date.parse(x.layoutAt) > 60_000));
  if (!c) return;
  // The VM is busy (clipping, a song, a montage): wait for a calmer moment so ffmpeg is not starved. After ~30 minutes it goes anyway.
  if (os.loadavg()[0] > os.cpus().length * 1.5 && (g.__layoutSkips = (g.__layoutSkips || 0) + 1) < 90) return;
  g.__layoutSkips = 0;
  g.__layouting = true;
  const t0 = Date.now();
  await updateDb((d) => { const x = d.library.find((y) => y.id === c.id); if (x) { x.layout = 'working'; x.layoutAt = new Date().toISOString(); x.layoutStartedAt = new Date().toISOString(); } });
  void (async () => {
    try {
      const { r, photo } = await layoutClip(c);
      console.log(`[nova-layout] ${c.id}: ${r} in ${Math.round((Date.now() - t0) / 1000)}s`);
      const st = await fs.stat(c.file!).catch(() => null);
      const oldPreview = c.preview && c.preview !== c.file ? c.preview : null;
      await updateDb((d) => {
        const x = d.library.find((y) => y.id === c.id);
        if (!x) return;
        x.layout = r; x.layoutAt = new Date().toISOString(); x.layoutRedo = false;
        if (r === 'done') { x.layoutPhoto = photo; x.layoutError = null; x.size = st?.size || x.size; x.preview = null; x.layoutSecs = Math.round((Date.now() - t0) / 1000); }
        else x.needsCharacter = false; // nothing to add (Gallery empty / off): never held back
      });
      if (r === 'done' && oldPreview) await fs.unlink(oldPreview).catch(() => {});
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[nova-layout]', c.id, msg);
      await updateDb((d) => {
        const x = d.library.find((y) => y.id === c.id);
        if (!x) return;
        const tries = (x.layoutTries || 0) + 1;
        x.layoutTries = tries; x.layoutAt = new Date().toISOString(); x.layoutError = msg.slice(0, 300);
        x.layout = tries < MAX_TRIES ? 'pending' : 'failed';
      });
    } finally {
      g.__layouting = false;
    }
  })();
}

/** Where a clip stands with its face cam, in words (Studio / Library cards). */
export function layoutStatus(db: Db, c: LibraryClip): string | null {
  if (c.layout === 'working') {
    const secs = c.layoutStartedAt ? Math.round((Date.now() - Date.parse(c.layoutStartedAt)) / 1000) : 0;
    return `🎮 Adding Nova face cam… ${secs >= 60 ? `${Math.floor(secs / 60)} min ` : ''}${secs % 60} s${c.layoutTries ? ` · try ${c.layoutTries + 1} of ${MAX_TRIES}` : ''}`;
  }
  if (c.layout === 'pending') {
    if (c.narration === 'pending' || c.narration === 'working') return '🎮 Face cam next — waiting for the narrator first';
    const line = db.library.filter((x) => x.layout === 'pending' && x.createdAt < c.createdAt && !['posted', 'deleted', 'scheduled'].includes(x.status)).length;
    const retry = c.layoutTries ? ` · try ${c.layoutTries + 1} of ${MAX_TRIES}` : '';
    return line ? `🎮 Face cam in line (#${line + 1})${retry}` : `🎮 Face cam starts soon${retry}`;
  }
  if (c.layout === 'done') return '🎮 Nova face cam ✓';
  if (c.layout === 'failed') return '🎮 Face cam could not be added — press Add character to try again';
  if (c.layout === 'skipped') return null;
  return null;
}

/** For "clip deleted": every file a clip leaves next to it. */
export function sideFiles(file: string) {
  const base = file.replace(/(\.[^.]+)?$/, '');
  return [cleanCopy(file), nolayoutOf(file), voiceOf(file), voiceInfoOf(file), `${base}.nonarr.mp4`, `${file}.wmfail`];
}
