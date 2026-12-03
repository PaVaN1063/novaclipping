// Clean Cuts: whole series episodes → parts of up to 15 minutes for Instagram.
//
//  1. Episodes come from Drive: Nova Clipping / <channel> / Series / <show> / Raw (any folders inside
//     Raw are gone through one by one). Only while the VM is idle: no Studio clipping, no song.
//  2. Gemini watches a small copy and finds what isn't the story: the intro, a "previously on" recap,
//     the end credits (and adverts / next-time previews). Those are cut out.
//  3. The rest is split into equal parts of at most 14½ minutes (Instagram's API takes Reels up to
//     15 minutes and 300 MB), each cut at a scene change near the split, and each part starts with
//     the last 2 seconds of the one before so they follow on.
//  4. Each part: the full 16:9 picture in the middle of a 9:16 frame, black above and below, nothing
//     cropped, no text or effects; only the watermark, small, inside the picture.
//  5. Every part gets the Instagram copyright check. On the weekend days (Fri–Sun, from the start
//     date) Nova schedules the day's posts in order: show, episode, part. Risky parts wait for you.
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { deleteGeminiFile, uploadToGemini } from './ai';
import { children, download, findRoot, isFolder, isVideo, makeFolder, moveFile, type DriveItem } from './gdrive';
import { askJson } from './llm';
import { emptySafety } from './safety';
import {
  defaultSeries, newId, readDb, STORAGE_DIR, updateDb,
  type Db, type LibraryClip, type SeriesEpisode, type SeriesShow, type SeriesState,
} from './store';
import { autoApproveDue, thumbHolds } from './thumbs';
import { watermarkLayer } from './watermark';

const DIR = path.join(STORAGE_DIR, 'series');
const MAX_PART = 14.5 * 60; // seconds
const OVERLAP = 2; // each part starts with the last 2 s of the one before
const SNAP = 25; // look this far around a split for a scene change
const MAX_BYTES = 295 * 1024 * 1024;
const MAX_TRIES = 3;
const SCAN_EVERY = 30 * 60_000;
const W = 1080;
const H = 1920;

type G = { __seriesBusy?: boolean; __seriesScanAt?: number };
const g = globalThis as unknown as G;

export function seriesState(d: Db): SeriesState {
  return (d.series ||= defaultSeries());
}

// ---------- small helpers ---------------------------------------------------------------------

function ff(cmd: string, args: string[], timeoutMs = 4 * 3600_000): Promise<{ out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn('nice', ['-n', '12', cmd, ...args]);
    let out = '';
    let err = '';
    p.stdout.on('data', (x) => (out += x));
    p.stderr.on('data', (x) => (err = (err + x).slice(-400_000)));
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve({ out, err }) : reject(new Error(`${cmd} exited ${code}: ${err.trim().split('\n').slice(-3).join(' ')}`)); });
  });
}

async function probe(file: string) {
  const { out } = await ff('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,r_frame_rate:stream_side_data=rotation:format=duration', '-of', 'json', file], 120_000);
  const j = JSON.parse(out) as { streams?: { codec_type?: string; width?: number; height?: number; r_frame_rate?: string; side_data_list?: { rotation?: number }[] }[]; format?: { duration?: string } };
  const v = j.streams?.find((s) => s.codec_type === 'video');
  const rot = Math.abs(Number(v?.side_data_list?.[0]?.rotation) || 0) % 180 === 90;
  const [a, b] = String(v?.r_frame_rate || '30/1').split('/').map(Number);
  return {
    width: (rot ? v?.height : v?.width) || 1920,
    height: (rot ? v?.width : v?.height) || 1080,
    fps: a && b ? a / b : 30,
    duration: Number(j.format?.duration) || 0,
    audio: !!j.streams?.some((s) => s.codec_type === 'audio'),
  };
}

const clean = (s: string) => s.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();

/** "Tom and Jerry - Episode 12", "S01E05", "012 Puss Gets the Boot" → 12, 5, 12. */
export function episodeNumber(name: string): number | null {
  const m = name.match(/(?:episode|ep|e)[\s._-]*(\d{1,4})/i) || name.match(/(?:^|\D)(\d{1,4})(?:\D|$)/);
  return m ? Number(m[1]) : null;
}

async function setEpisode(id: string, patch: Partial<SeriesEpisode>) {
  await updateDb((d) => {
    const e = (d.episodes ||= []).find((x) => x.id === id);
    if (e) Object.assign(e, patch, { at: new Date().toISOString() });
  });
}

// ---------- Drive: Nova Clipping / <channel> / Series / <show> / Raw ---------------------------

async function findOrMake(parentId: string, name: string, kids?: DriveItem[]) {
  const list = kids || (await children(parentId));
  return list.find((k) => isFolder(k) && k.name.trim().toLowerCase() === name.toLowerCase()) || (await makeFolder(name, parentId));
}

/** Every video inside Raw, folder by folder (up to 3 folders deep), oldest folder first. */
async function walk(folderId: string, rel: string, depth: number, out: { item: DriveItem; folder: string; parent: string }[]) {
  const kids = await children(folderId);
  for (const v of kids.filter(isVideo).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) out.push({ item: v, folder: rel, parent: folderId });
  if (depth >= 3) return;
  for (const f of kids.filter(isFolder).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    await walk(f.id, rel ? `${rel}/${f.name.trim()}` : f.name.trim(), depth + 1, out);
  }
}

/** New shows and episodes from Drive join the list. */
export async function scanSeries(force = false) {
  const db = await readDb();
  if (!db.secrets.drive.privateKey) return;
  if (!force && g.__seriesScanAt && Date.now() - g.__seriesScanAt < SCAN_EVERY) return;
  g.__seriesScanAt = Date.now();
  try {
    const root = await findRoot();
    if (!root) throw new Error('Nova can’t see the “Nova Clipping” folder in Drive.');
    const wanted = db.drive.channels.map((c) => c.toLowerCase());
    const shows: SeriesShow[] = [];
    const found: { show: SeriesShow; item: DriveItem; folder: string; parent: string }[] = [];
    for (const ch of (await children(root.id)).filter(isFolder)) {
      if (!wanted.includes(ch.name.trim().toLowerCase())) continue;
      const series = (await children(ch.id)).find((k) => isFolder(k) && k.name.trim().toLowerCase() === 'series');
      if (!series) continue;
      for (const sf of (await children(series.id)).filter(isFolder)) {
        const kids = await children(sf.id);
        const known = (db.shows || []).find((x) => x.folderId === sf.id);
        const show: SeriesShow = known || {
          id: newId(), name: sf.name.trim(), channel: ch.name.trim(), folderId: sf.id,
          rawId: (await findOrMake(sf.id, 'Raw', kids)).id, clippedId: (await findOrMake(sf.id, 'Clipped', kids)).id, failedId: (await findOrMake(sf.id, 'Failed', kids)).id,
          createdAt: new Date().toISOString(),
        };
        show.name = sf.name.trim();
        shows.push(show);
        const list: { item: DriveItem; folder: string; parent: string }[] = [];
        await walk(show.rawId, '', 0, list);
        for (const x of list) found.push({ show, ...x });
      }
    }
    await updateDb((d) => {
      const s = seriesState(d);
      for (const sh of shows) {
        const i = (d.shows ||= []).findIndex((x) => x.id === sh.id);
        if (i >= 0) d.shows[i] = { ...d.shows[i], name: sh.name };
        else d.shows.push(sh);
      }
      const have = new Set((d.episodes ||= []).map((e) => e.driveFileId));
      const now = new Date().toISOString();
      for (const f of found) {
        if (have.has(f.item.id)) continue;
        d.episodes.push({
          id: newId(), showId: f.show.id, name: clean(f.item.name), folder: f.folder, number: episodeNumber(f.item.name),
          driveFileId: f.item.id, driveParentId: f.parent, state: 'waiting', step: null, error: null, tries: 0, file: null, duration: null,
          removed: [], parts: 0, createdAt: now, startedAt: null, doneAt: null, at: now,
        });
      }
      s.lastScanAt = now;
      s.lastError = null;
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await updateDb((d) => { const s = seriesState(d); s.lastScanAt = new Date().toISOString(); s.lastError = msg; });
  }
}

/** Move the episode in Drive from Raw/<folder> to Clipped/<folder> (or Failed/<folder>). */
async function moveDone(show: SeriesShow, ep: SeriesEpisode, to: 'clipped' | 'failed') {
  let parent = to === 'clipped' ? show.clippedId : show.failedId;
  for (const part of ep.folder.split('/').filter(Boolean)) parent = (await findOrMake(parent, part)).id;
  await moveFile(ep.driveFileId, ep.driveParentId, parent);
}

// ---------- 1. what to cut out ---------------------------------------------------------------

type Cut = { start: number; end: number; what: string };

async function findCuts(db: Db, show: SeriesShow, ep: SeriesEpisode, src: string, work: string, duration: number): Promise<{ cuts: Cut[]; scenes: number[] }> {
  // a small copy (240p, 2 frames a second) for Gemini and for finding the scene changes
  const proxy = path.join(work, 'proxy.mp4');
  await ff('ffmpeg', ['-y', '-v', 'error', '-i', src, '-vf', 'scale=-2:240,fps=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '34', '-ac', '1', '-ar', '16000', '-c:a', 'aac', '-b:a', '32k', proxy]);
  const { err } = await ff('ffmpeg', ['-v', 'info', '-i', proxy, '-an', '-vf', "select='gt(scene,0.28)',showinfo", '-f', 'null', '-']);
  const scenes = Array.from(err.matchAll(/pts_time:([\d.]+)/g)).map((m) => Number(m[1])).filter((t) => Number.isFinite(t));

  const key = db.secrets.gemini.apiKey;
  if (!key) return { cuts: [], scenes };
  const schema = {
    type: 'OBJECT',
    properties: { cuts: { type: 'ARRAY', items: { type: 'OBJECT', properties: { start: { type: 'NUMBER' }, end: { type: 'NUMBER' }, what: { type: 'STRING', enum: ['intro', 'recap', 'credits', 'other'] } }, required: ['start', 'end', 'what'] } } },
    required: ['cuts'],
  };
  const prompt = [
    `This is a full episode of “${show.name}” (${ep.name}), ${Math.round(duration)} seconds long.`,
    'Find the parts that are NOT the story, so they can be cut out:',
    '- intro: the opening titles / theme song / title card (also a studio logo before it).',
    '- recap: a “previously on” summary of earlier episodes.',
    '- credits: the end credits / closing titles / end card.',
    '- other: adverts, sponsor messages, a “next time” preview of the next episode.',
    'Give start and end in seconds, precise to 1 second. Only list parts you are sure of; never cut the story itself. An empty list is fine.',
  ].join('\n');
  const f = await uploadToGemini(key, proxy, `episode-${ep.id}.mp4`);
  try {
    const r = await askJson<{ cuts: Cut[] }>(db, prompt, schema, { video: { uri: f.uri, mimeType: f.mimeType || 'video/mp4' }, timeoutMs: 600_000 });
    const max: Record<string, number> = { intro: 240, recap: 240, credits: 420, other: 300 };
    const cuts = (r.data.cuts || [])
      .map((c) => ({ start: Math.max(0, Number(c.start)), end: Math.min(duration, Number(c.end)), what: String(c.what) }))
      .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end - c.start >= 2 && c.end - c.start <= (max[c.what] || 240))
      // the intro and the recap are near the start, the credits near the end
      .filter((c) => (c.what === 'credits' ? c.start > duration * 0.6 : c.what === 'intro' || c.what === 'recap' ? c.start < duration * 0.35 : true))
      .sort((a, b) => a.start - b.start);
    return { cuts, scenes };
  } finally {
    void Promise.resolve(deleteGeminiFile(key, f.name)).catch(() => {});
  }
}

// ---------- 2. the parts -----------------------------------------------------------------------

type Seg = [number, number];

/** What stays: the whole episode minus the cuts. */
function keepOf(duration: number, cuts: Cut[]): Seg[] {
  const out: Seg[] = [];
  let at = 0;
  for (const c of cuts) {
    if (c.start > at + 0.5) out.push([at, c.start]);
    at = Math.max(at, c.end);
  }
  if (duration > at + 0.5) out.push([at, duration]);
  return out;
}

/** Story time (without the cuts) → time in the file. */
function toSource(keep: Seg[], t: number) {
  let left = t;
  for (const [a, b] of keep) {
    if (left <= b - a) return a + left;
    left -= b - a;
  }
  return keep[keep.length - 1][1];
}

/** Equal parts of at most 14½ minutes, each split moved to the nearest scene change. */
export function planParts(keep: Seg[], scenes: number[]): Seg[][] {
  const total = keep.reduce((s, [a, b]) => s + (b - a), 0);
  const n = Math.max(1, Math.ceil(total / MAX_PART));
  const inKeep = (t: number) => keep.some(([a, b]) => t > a + 1 && t < b - 1);
  const splits: number[] = [];
  for (let k = 1; k < n; k++) {
    const target = toSource(keep, (k * total) / n);
    const near = scenes.filter((s) => Math.abs(s - target) <= SNAP && inKeep(s)).sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
    splits.push(near ?? target);
  }
  const edges = [keep[0][0], ...splits, keep[keep.length - 1][1]];
  const parts: Seg[][] = [];
  for (let k = 0; k < n; k++) {
    const from = k === 0 ? edges[0] : Math.max(edges[0], edges[k] - OVERLAP);
    const to = edges[k + 1];
    const segs = keep.map(([a, b]): Seg => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b - a > 0.3);
    parts.push(segs);
  }
  return parts;
}

// ---------- 3. making one part -----------------------------------------------------------------

async function renderPart(src: string, info: Awaited<ReturnType<typeof probe>>, segs: Seg[], wm: { png: string; opacity: number } | null, out: string, bitrate = 2200) {
  // the picture fits the width; black above and below (nothing cropped)
  const scale = Math.min(W / info.width, H / info.height);
  const pw = Math.round((info.width * scale) / 2) * 2;
  const ph = Math.round((info.height * scale) / 2) * 2;
  const top = Math.round((H - ph) / 2);
  const fps = Math.min(30, Math.max(12, Math.round(info.fps)));
  const inputs: string[] = [];
  const g: string[] = [];
  segs.forEach(([a, b], i) => {
    inputs.push('-ss', a.toFixed(3), '-to', b.toFixed(3), '-i', src);
    g.push(`[${i}:v]fps=${fps},scale=${pw}:${ph}:flags=lanczos,setsar=1[v${i}]`);
    if (info.audio) g.push(`[${i}:a]aresample=44100,aformat=channel_layouts=stereo[a${i}]`);
  });
  const k = segs.length;
  g.push(`${segs.map((_, i) => `[v${i}]${info.audio ? `[a${i}]` : ''}`).join('')}concat=n=${k}:v=1:a=${info.audio ? 1 : 0}[vc]${info.audio ? '[ac]' : ''}`);
  g.push(`[vc]pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black[vp]`);
  let last = 'vp';
  if (wm) {
    // small, on the picture itself: bottom-right corner of the video
    inputs.push('-i', wm.png);
    g.push(`[${k}:v]format=rgba,scale=iw*0.6:-1,colorchannelmixer=aa=${Math.min(0.85, Math.max(0.5, wm.opacity)).toFixed(2)}[wm]`);
    g.push(`[vp][wm]overlay=x=W-w-${Math.round(W * 0.03)}:y=${top + ph}-h-${Math.round(ph * 0.04)}:format=auto[vw]`);
    last = 'vw';
  }
  g.push(`[${last}]format=yuv420p[vout]`);
  await ff('ffmpeg', [
    '-y', '-v', 'error', ...inputs, '-filter_complex', g.join(';'), '-map', '[vout]', ...(info.audio ? ['-map', '[ac]'] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', `${bitrate}k`, '-bufsize', `${bitrate * 2}k`, '-g', String(fps * 2), '-pix_fmt', 'yuv420p',
    ...(info.audio ? ['-c:a', 'aac', '-b:a', '128k'] : []), '-movflags', '+faststart', out,
  ]);
}

// ---------- titles -----------------------------------------------------------------------------

async function titlesFor(db: Db, show: SeriesShow, ep: SeriesEpisode, n: number) {
  const schema = { type: 'OBJECT', properties: { parts: { type: 'ARRAY', items: { type: 'OBJECT', properties: { title: { type: 'STRING' }, description: { type: 'STRING' }, hashtags: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['title', 'description', 'hashtags'] } } }, required: ['parts'] };
  const epLabel = ep.number ? `Episode ${ep.number}` : ep.name;
  const prompt = [
    `Instagram Reels: “${show.name}” — ${epLabel} (${ep.name}), posted in ${n} parts, in order.`,
    `For EACH of the ${n} parts, in English: a catchy title of 40–80 characters that starts with “${show.name} ${epLabel} Part X/${n}” and adds a short hook about the episode (at most one emoji, no hashtags, no brackets);`,
    `a 1–2 sentence description that says which part it is and to follow for the next part;`,
    'and 8–12 hashtags without spaces that are popular for this show and for cartoon / TV clips on Instagram (mix the show name tag with big general tags like #cartoon #reels #viral).',
  ].join('\n');
  try {
    const r = await askJson<{ parts: { title: string; description: string; hashtags: string[] }[] }>(db, prompt, schema);
    return Array.from({ length: n }, (_, i) => r.data.parts?.[i]);
  } catch {
    return Array.from({ length: n }, () => undefined);
  }
}

// ---------- the whole episode ------------------------------------------------------------------

async function processEpisode(id: string) {
  const db = await readDb();
  const ep = db.episodes?.find((e) => e.id === id);
  const show = db.shows?.find((s) => s.id === ep?.showId);
  if (!ep || !show) return;
  const work = path.join(DIR, `.work-${ep.id}`);
  const outDir = path.join(DIR, show.id, ep.id);
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(outDir, { recursive: true });
  let wm: Awaited<ReturnType<typeof watermarkLayer>> = null;
  try {
    await setEpisode(ep.id, { startedAt: new Date().toISOString(), doneAt: null, error: null });
    let src = ep.file;
    if (!src || !(await fs.stat(src).catch(() => null))) {
      await setEpisode(ep.id, { state: 'downloading', step: 'Downloading from Drive…' });
      src = path.join(DIR, `${ep.id}${(ep.name.match(/\.(mp4|mkv|mov|webm|m4v|avi)$/i) || ['.mp4'])[0]}`);
      const size = await download(ep.driveFileId, src);
      if (size < 200_000) throw new Error('The file is too small to be an episode.');
      await setEpisode(ep.id, { file: src });
    }
    const info = await probe(src);
    if (info.duration < 60) throw new Error('The episode is shorter than a minute.');

    await setEpisode(ep.id, { state: 'finding', step: 'Finding the intro, recap and credits…', duration: Math.round(info.duration) });
    const { cuts, scenes } = await findCuts(await readDb(), show, ep, src, work, info.duration);
    const keep = keepOf(info.duration, cuts);
    if (!keep.length) throw new Error('Nothing was left after cutting the intro and credits.');
    // scene changes in the small copy are in the same time as the file
    const parts = planParts(keep, scenes);

    // the watermark is required: no watermark text = the episode waits
    wm = await watermarkLayer(work);
    if (!wm) throw new Error('No watermark set (Settings → Watermark).');
    const words = await titlesFor(await readDb(), show, ep, parts.length);
    const made: LibraryClip[] = [];
    for (let i = 0; i < parts.length; i++) {
      await setEpisode(ep.id, { state: 'cutting', step: `Making part ${i + 1} of ${parts.length}…`, removed: cuts, parts: parts.length });
      const out = path.join(outDir, `part-${i + 1}.mp4`);
      await renderPart(src, info, parts[i], { png: wm.png, opacity: wm.s.opacity }, out);
      let st = await fs.stat(out);
      if (st.size > MAX_BYTES) { // Instagram takes up to 300 MB: make it again a little smaller
        await renderPart(src, info, parts[i], { png: wm.png, opacity: wm.s.opacity }, out, Math.floor((2200 * MAX_BYTES) / st.size * 0.92));
        st = await fs.stat(out);
      }
      const len = parts[i].reduce((s, [a, b]) => s + (b - a), 0);
      const t = words[i];
      const epLabel = ep.number ? `Episode ${ep.number}` : ep.name;
      made.push({
        id: newId(), projectId: '', jobId: '', studioJobId: '', index: 3000 + i,
        title: (t?.title || `${show.name} ${epLabel} Part ${i + 1}/${parts.length}`).replace(/#[\p{L}\p{N}_]+/gu, '').trim().slice(0, 100),
        description: (t?.description || `${show.name} ${epLabel}, part ${i + 1} of ${parts.length}. Follow for the next part!`).slice(0, 2000),
        hashtags: (t?.hashtags || ['#cartoon', '#reels', '#viral']).map((h) => '#' + String(h).replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '').toLowerCase()).filter((h) => h.length > 2).slice(0, 12),
        file: out, preview: null, size: st.size, duration: Math.round(len),
        viralScore: 70, status: 'approval', statusAt: new Date().toISOString(), createdAt: new Date().toISOString(),
        scheduledFor: null, postedAt: null, postedTo: [], postClipId: null, autoPosted: false,
        watermarked: true, safety: emptySafety(), narration: 'skipped',
        episode: { showId: show.id, episodeId: ep.id, part: i + 1, of: parts.length },
      });
    }
    await updateDb((d) => {
      const proj = cleanCutsProject(d);
      // making it again replaces its old parts that weren't scheduled or posted
      for (const old of d.library) {
        if (old.episode?.episodeId === ep.id && !['posted', 'scheduled', 'deleted'].includes(old.status) && !made.some((m) => m.file === old.file)) {
          old.status = 'deleted'; old.statusAt = new Date().toISOString(); old.file = null;
        }
      }
      d.library = d.library.filter((c) => !(c.episode?.episodeId === ep.id && c.status === 'deleted' && !c.postedAt));
      for (const m of made) d.library.push({ ...m, projectId: proj });
    });
    await setEpisode(ep.id, { state: 'done', step: null, error: null, doneAt: new Date().toISOString(), file: null });
    await fs.unlink(src).catch(() => {});
    await moveDone(show, ep, 'clipped').catch((e) => console.error('[nova-series] move', e));
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    const tries = ep.tries + 1;
    await setEpisode(ep.id, { state: 'failed', step: null, error: msg, tries });
    if (tries >= MAX_TRIES) await moveDone(show, ep, 'failed').catch(() => {});
  } finally {
    if (wm) await fs.unlink(wm.png).catch(() => {});
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

function cleanCutsProject(d: Db) {
  let p = d.projects.find((x) => x.name.toLowerCase() === 'clean cuts');
  if (!p) { p = { id: newId(), name: 'Clean Cuts', createdAt: new Date().toISOString() }; d.projects.push(p); }
  return p.id;
}

// ---------- weekend posting --------------------------------------------------------------------

function istNow(at = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
  const day = `${p.year}-${p.month}-${p.day}`;
  return { day, hour: Number(p.hour), minute: Number(p.minute), dow: new Date(`${day}T12:00:00Z`).getUTCDay() };
}
/** A time on an India date (hours may have a fraction). */
const istAt = (day: string, hour: number) => Date.parse(`${day}T00:00:00+05:30`) + Math.round(hour * 3600_000);

/** Safe to post: checked, Instagram low risk, and the parts before it in its episode are out or going. */
export function postableEpisode(d: Db, c: LibraryClip) {
  if (!c.episode || !c.file || !['approval', 'ready', 'confirm'].includes(c.status)) return false;
  if (thumbHolds(d, c)) return false; // its show's thumbnail is waiting for your answer
  const k = c.safety;
  if (!k || k.status !== 'done' || k.verdict === 'fail' || k.platforms?.instagram?.risk !== 'low') return false;
  const before = d.library.filter((x) => x.episode?.episodeId === c.episode!.episodeId && x.episode.part < c.episode!.part && x.status !== 'deleted');
  return before.every((x) => x.status === 'posted' || x.status === 'scheduled');
}

/** In posting order: shows as they were added, episodes by number / folder / name, then parts. */
function postingOrder(d: Db) {
  const showAt = new Map((d.shows || []).map((s, i) => [s.id, i]));
  const ep = new Map((d.episodes || []).map((e) => [e.id, e]));
  const key = (c: LibraryClip) => {
    const e = ep.get(c.episode!.episodeId);
    return [showAt.get(c.episode!.showId) ?? 99, e?.folder || '', e?.number ?? 99999, e?.name || '', c.episode!.part] as const;
  };
  return (a: LibraryClip, b: LibraryClip) => {
    const x = key(a), y = key(b);
    for (let i = 0; i < x.length; i++) {
      if (x[i] === y[i]) continue;
      return typeof x[i] === 'number' ? (x[i] as number) - (y[i] as number) : String(x[i]).localeCompare(String(y[i]), undefined, { numeric: true });
    }
    return 0;
  };
}

async function scheduleToday() {
  const db = await readDb();
  const s = db.series;
  if (!s?.posting) return;
  const t = istNow();
  if (t.day < s.startFrom || !s.days.includes(t.dow) || s.scheduledDays.includes(t.day)) return;
  if (t.hour < Math.max(0, s.startHour - 2)) return; // schedule the day a little before its first post
  const { scheduleClip } = await import('./studio-engine');
  await updateDb((d) => {
    const st = seriesState(d);
    if (st.scheduledDays.includes(t.day)) return;
    const span = Math.max(1, st.endHour - st.startHour);
    const gap = st.perDay > 1 ? span / (st.perDay - 1) : 0;
    const slots = Array.from({ length: st.perDay }, (_, i) => istAt(t.day, st.startHour + i * gap)).filter((at) => at > Date.now() + 2 * 60_000);
    const order = postingOrder(d);
    for (const at of slots) {
      // pick again for every slot: part 2 can follow part 1 once part 1 is scheduled
      const next = d.library.filter((c) => postableEpisode(d, c)).sort(order)[0];
      if (!next) break;
      if (!scheduleClip(d, next, ['instagram'], at)) break; // Instagram not connected
    }
    st.scheduledDays = [...st.scheduledDays, t.day].slice(-60);
  });
}

/** Weekend posting turned off: parts scheduled for later go back to waiting (their posts are cancelled). */
export function unscheduleEpisodes(d: Db) {
  const now = Date.now();
  for (const c of d.library) {
    if (!c.episode || c.status !== 'scheduled' || !c.postClipId) continue;
    const posts = d.posts.filter((p) => p.clipId === c.postClipId);
    if (posts.some((p) => p.status === 'working' || p.status === 'done')) continue;
    if (c.scheduledFor && Date.parse(c.scheduledFor) < now) continue;
    d.posts = d.posts.filter((p) => p.clipId !== c.postClipId);
    c.status = 'approval'; c.statusAt = new Date().toISOString(); c.scheduledFor = null; c.postClipId = null;
  }
  const today = istNow().day;
  const s = seriesState(d);
  s.scheduledDays = s.scheduledDays.filter((x) => x < today);
}

// ---------- every worker tick --------------------------------------------------------------------

export async function runSeries() {
  await autoApproveDue().catch((e) => console.error('[nova-series] thumbnails', e));
  await scheduleToday().catch((e) => console.error('[nova-series] schedule', e));
  if (g.__seriesBusy) return;
  const db = await readDb();
  if (!db.series) await updateDb((d) => { seriesState(d); });
  const s = (await readDb()).series!;
  if (!s.clipping) return; // paused: nothing new is taken (what is made stays)
  void scanSeries().catch(() => {});
  // only while the VM is idle: no Studio clipping, no montage, no song
  if (db.jobs.some((j) => j.status === 'clipping' || j.status === 'sending')) return;
  if ((globalThis as { __montaging?: boolean }).__montaging) return;
  const { songsRunning } = await import('./songs');
  if (songsRunning().length) return;
  const order = (a: SeriesEpisode, b: SeriesEpisode) => {
    const sa = (db.shows || []).findIndex((x) => x.id === a.showId), sb = (db.shows || []).findIndex((x) => x.id === b.showId);
    return sa - sb || a.folder.localeCompare(b.folder, undefined, { numeric: true }) || (a.number ?? 99999) - (b.number ?? 99999) || a.name.localeCompare(b.name, undefined, { numeric: true });
  };
  // after a restart, an episode that was being made starts again
  const stuck = (db.episodes || []).filter((e) => ['downloading', 'finding', 'cutting'].includes(e.state));
  if (stuck.length) await updateDb((d) => { for (const e of d.episodes || []) if (stuck.some((x) => x.id === e.id)) { e.state = 'waiting'; e.step = null; } });
  const next = ((await readDb()).episodes || [])
    .filter((e) => e.state === 'waiting' || (e.state === 'failed' && e.tries < MAX_TRIES && Date.now() - Date.parse(e.at) > 30 * 60_000))
    .sort(order)[0];
  if (!next) return;
  g.__seriesBusy = true;
  void processEpisode(next.id).finally(() => { g.__seriesBusy = false; });
}
