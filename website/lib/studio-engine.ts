// Nova Studio on the engine (VM): runs clipping projects on the clipping
// engine (the Studio backend, http://backend:8000), brings finished clips into
// the library, makes small preview copies, and applies the automation rules.
// Called from the worker every 20 seconds. Engine only.
import { readLogs } from './job-insight';
import { burnWatermark, cleanCopy, gaveUp, isWatermarked } from './watermark';
import { getSettings } from './gallery';
import { layoutWaiting, sideFiles } from './layout';
import { checkClip, emptySafety, postable } from './safety';
import { randomBytes } from 'crypto';
import { spawn } from 'child_process';
import { createReadStream, promises as fs } from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { publishers } from './publishers';
import { startStatus, type Platform } from './platforms';
import { sendMail } from './mail';
import { APP_URL } from './role';
import {
  songPlatforms,
  STORAGE_DIR,
  emptyAi,
  newId,
  readDb,
  updateDb,
  type Batch,
  type Clip,
  type Db,
  type LibStatus,
  type LibraryClip,
  type Post,
  type StudioJob,
} from './store';

export const STUDIO_API = (process.env.STUDIO_API_URL || 'http://backend:8000').replace(/\/+$/, '');
export const STUDIO_OUTPUT = process.env.STUDIO_OUTPUT || '/studio-output';
export const PREVIEW_DIR = path.join(process.cwd(), 'storage', 'previews');
const DAY = 86_400_000;

// ---------- viral score -------------------------------------------------------

/** The score a clip would get if posted now: a trending moment cools off day by day. */
export function currentScore(c: Pick<LibraryClip, 'viralScore' | 'createdAt' | 'status' | 'postedAt'>) {
  const until = c.postedAt ? Date.parse(c.postedAt) : Date.now();
  const days = Math.max(0, (until - Date.parse(c.createdAt)) / DAY);
  return Math.max(0, Math.round(c.viralScore * Math.pow(0.96, days)));
}

export const AUTO_AT = 85;
export const CONFIRM_AT = 70;
export const POST_GAP_MIN = 5; // auto-posted and confirmed clips go out this many minutes apart

export function statusForScore(score: number, autoPost: boolean): LibStatus | 'auto' {
  if (score >= AUTO_AT) return autoPost ? 'auto' : 'confirm';
  if (score >= CONFIRM_AT) return 'confirm';
  if (score >= 50) return 'approval';
  return 'on_hold';
}

// ---------- progress -----------------------------------------------------------

function progressFromLogs(logs: string[], status: string, targetClips: number, fromUpload = false): { progress: number; stage: string } {
  const r = readLogs(logs, status, fromUpload, targetClips);
  return { progress: r.progress, stage: r.stage };
}

// ---------- talking to the clipping engine ---------------------------------------

export async function studioFetch(p: string, init: RequestInit & { duplex?: 'half' } = {}, gemini?: string | null) {
  const headers = new Headers(init.headers);
  if (gemini) headers.set('X-Gemini-Key', gemini);
  const r = await fetch(`${STUDIO_API}${p}`, { ...init, headers, cache: 'no-store' });
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try {
      const j = (await r.json()) as { detail?: unknown };
      if (typeof j.detail === 'string') msg = j.detail;
    } catch {}
    throw new Error(msg);
  }
  return r;
}

async function sendFile(filePath: string, fileName: string, gemini: string): Promise<string> {
  const slot = (await (await studioFetch('/api/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: fileName }),
  }, gemini)).json()) as { upload_id: string };
  const body = Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream;
  await studioFetch(`/api/uploads/${slot.upload_id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body,
    duplex: 'half',
  }, gemini);
  return slot.upload_id;
}

async function startJob(db: Db, job: StudioJob): Promise<string> {
  const gemini = db.secrets.gemini.apiKey;
  if (!gemini) throw new Error('Add your Gemini key in Settings first.');
  const payload: Record<string, unknown> = { acknowledged: true };
  if (job.targetClips) payload.target_clips = job.targetClips; // else the engine decides (3–6)
  if (job.source.kind === 'url' && job.helper?.state === 'done' && job.helper.uploadId) {
    // Your PC helper downloaded this one (YouTube blocks the VM): send its file.
    const up = db.uploads.find((u) => u.id === job.helper!.uploadId);
    if (!up?.storedAs) throw new Error('The video your PC helper downloaded is missing. Retry the job.');
    payload.upload_id = await sendFile(path.join(STORAGE_DIR, up.storedAs), up.fileName, gemini);
  } else if (job.source.kind === 'url') {
    payload.url = job.source.url;
  } else {
    const up = db.uploads.find((u) => u.id === (job.source as { uploadId: string }).uploadId);
    if (!up?.storedAs) throw new Error('The uploaded video is missing. Upload it again.');
    payload.upload_id = await sendFile(path.join(STORAGE_DIR, up.storedAs), up.fileName, gemini);
  }
  const r = (await (await studioFetch('/api/process', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }, gemini)).json()) as { job_id: string };
  return r.job_id;
}

type StudioStatus = {
  status: string;
  logs?: string[];
  result?: { clips?: { video_url?: string }[] } | null;
};

// ---------- library ----------------------------------------------------------------

type Short = {
  predicted_score?: number;
  video_title_for_youtube_short?: string;
  video_description_for_instagram?: string;
  video_description_for_tiktok?: string;
  start?: number;
  end?: number;
};

const tagsIn = (s: string) => Array.from(new Set((s.match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.toLowerCase()))).slice(0, 15);
const stripTags = (s: string) => s.replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\s+/g, ' ').trim();

async function importClips(job: StudioJob, st: StudioStatus): Promise<Omit<LibraryClip, 'status' | 'statusAt'>[]> {
  const dir = path.join(STUDIO_OUTPUT, job.studioJobId!);
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const metaName = names.find((n) => n.endsWith('_metadata.json'));
  const meta = metaName ? (JSON.parse(await fs.readFile(path.join(dir, metaName), 'utf8')) as { shorts?: Short[] }) : {};
  const shorts = meta.shorts || [];
  const base = metaName ? metaName.replace(/_metadata\.json$/, '') : '';
  const urls = st.result?.clips || [];
  const now = new Date().toISOString();
  const out: Omit<LibraryClip, 'status' | 'statusAt'>[] = [];
  const count = Math.max(shorts.length, urls.length);
  for (let i = 0; i < count; i++) {
    const fromUrl = urls[i]?.video_url ? decodeURIComponent(urls[i].video_url!.split('?')[0].split('/').pop() || '') : '';
    const name = fromUrl && names.includes(fromUrl) ? fromUrl : `${base}_clip_${i + 1}.mp4`;
    const file = path.join(dir, name);
    const st2 = await fs.stat(file).catch(() => null);
    if (!st2) continue;
    const s = shorts[i] || {};
    const desc = s.video_description_for_instagram || s.video_description_for_tiktok || '';
    out.push({
      id: newId(),
      projectId: job.projectId,
      jobId: job.id,
      studioJobId: job.studioJobId!,
      index: i,
      title: (s.video_title_for_youtube_short || `Clip ${i + 1}`).slice(0, 100),
      description: stripTags(desc).slice(0, 2000),
      hashtags: tagsIn(desc),
      file,
      preview: null,
      size: st2.size,
      duration: s.start != null && s.end != null ? Math.round((s.end - s.start) * 10) / 10 : null,
      viralScore: Math.max(0, Math.min(100, Math.round(Number(s.predicted_score) || 0))),
      createdAt: now,
      scheduledFor: null,
      postedAt: null,
      postedTo: [],
      postClipId: null,
      autoPosted: false,
      watermarked: await isWatermarked(file),
    });
  }
  // Good English titles (translated when the clip AI wrote Hindi, Telugu…), never "#ad" in the title.
  await import('./titles').then(({ polishTitles }) => polishTitles(out, { sourceTitle: job.sourceTitle })).catch(() => {});
  // Campaign footage: ad disclosure in the description, the campaign's hashtags, paid-promotion label.
  // Creative Commons: credit the creator (CC BY requires it).
  if (job.permit?.kind === 'campaign') {
    const camp = (await readDb()).novaAi.campaigns.find((x) => x.id === job.permit!.campaignId);
    if (camp) {
      const disc = camp.disclosure.trim();
      const tags = tagsIn(camp.hashtags);
      for (const c of out) {
        c.description = [disc ? `${disc} · Paid partnership: ${camp.name}` : `Paid partnership: ${camp.name}`, stripTags(camp.hashtags), c.description].filter(Boolean).join('\n');
        c.hashtags = Array.from(new Set([...tags, ...c.hashtags])).slice(0, 15);
        c.campaignId = camp.id;
        c.paidPromo = true;
        if (camp.overlayAt) c.overlay = 'pending'; // burned in by step 4b
      }
    }
  } else if (job.permit?.kind === 'cc' && job.source.kind === 'url') {
    for (const c of out) c.description = [c.description, `Source: “${job.sourceTitle || 'video'}” by ${job.permit.label} — ${job.source.url} (CC BY)`].filter(Boolean).join('\n');
  } else if (job.permit?.kind === 'approved' && job.source.kind === 'url') {
    for (const c of out) c.description = [c.description, `Credit: ${job.permit.label} — ${job.source.url}`].filter(Boolean).join('\n');
  }
  return out;
}

/** Next posting time for Studio clips: as soon as possible, 5 minutes after the previous one. */
export function quickSlot(db: Db): number {
  const now = Date.now();
  const soon = db.posts
    .filter((p) => p.mode === 'schedule' && p.publishAt && p.status !== 'failed' && p.status !== 'done')
    .map((p) => Date.parse(p.publishAt!))
    .filter((t) => t > now - 10 * 60_000 && t < now + 6 * 3600_000);
  const last = soon.length ? Math.max(...soon) : 0;
  return Math.max(now + 60_000, last ? last + POST_GAP_MIN * 60_000 : 0);
}

/** Put a library clip into the posting queue (YouTube / Instagram). Returns the time. */
export function scheduleClip(db: Db, lib: LibraryClip, platforms: Platform[], at?: number | null): string | null {
  // lyric clips go only where you chose (the clip's own choice, else the Songs page's; Instagram by default)
  if (lib.song) platforms = songPlatforms(db, lib);
  if (lib.episode) platforms = ['instagram']; // Clean Cuts episodes: Instagram only
  const usable = platforms.filter((p) => publishers[p].isConnected(db));
  if (!usable.length || !lib.file || !postable(lib).ok) return null;
  const when = at ?? quickSlot(db);
  const now = new Date().toISOString();
  const project = db.projects.find((p) => p.id === lib.projectId);
  const batch: Batch = {
    id: newId(),
    name: `${project?.name || 'Studio'} · ${lib.title}`.slice(0, 80),
    caption: '',
    mode: 'schedule',
    platforms: usable,
    startAt: new Date(when).toISOString(),
    gapHours: db.studio.gapHours,
    useAi: false,
    createdAt: now,
  };
  const clip: Clip = {
    id: newId(),
    batchId: batch.id,
    index: 0,
    fileName: path.basename(lib.file),
    size: lib.size,
    title: lib.title,
    titleEdited: true,
    storedAs: null,
    filePath: lib.file,
    libraryId: lib.id,
    paidPromo: !!lib.paidPromo,
    ai: { ...emptyAi('done'), title: lib.title, description: lib.description || null, hashtags: lib.hashtags, viralScore: lib.viralScore, updatedAt: now },
    createdAt: now,
  };
  const posts: Post[] = usable.map((platform) => ({
    id: newId(),
    batchId: batch.id,
    clipId: clip.id,
    platform,
    mode: 'schedule',
    publishAt: new Date(when).toISOString(),
    status: startStatus(platform, 'schedule'),
    error: null,
    externalId: null,
    attempts: 0,
    updatedAt: now,
  }));
  db.batches.unshift(batch);
  db.clips.push(clip);
  db.posts.push(...posts);
  lib.status = 'scheduled';
  lib.statusAt = now;
  lib.scheduledFor = batch.startAt;
  lib.postClipId = clip.id;
  lib.line = null; // out of the posting plan's line
  return batch.startAt;
}

// ---------- previews -----------------------------------------------------------------

function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('nice', ['-n', '10', 'ffmpeg', ...args], { stdio: 'ignore' });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
  });
}

async function makeOnePreview() {
  const db = await readDb();
  const since = (await getSettings()).since;
  // a preview whose file is gone (replaced by the layout) is made again
  for (const x of db.library) if (x.preview && x.preview !== x.file && !(await fs.stat(x.preview).catch(() => null))) { const id = x.id; await updateDb((d) => { const y = d.library.find((z) => z.id === id); if (y) y.preview = null; }); x.preview = null; }
  const c = db.library.find((x) => x.file && !x.preview && x.status !== 'deleted' && x.overlay !== 'pending' && x.narration !== 'pending' && x.narration !== 'working' && !layoutWaiting(x, since));
  if (!c) return;
  await fs.mkdir(PREVIEW_DIR, { recursive: true });
  const out = path.join(PREVIEW_DIR, `${c.id}.mp4`);
  try {
    await ffmpeg(['-y', '-i', c.file!, '-vf', 'scale=-2:480', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '32',
      '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', out]);
  } catch {
    await fs.unlink(out).catch(() => {});
    // Fall back to the original so the card still plays.
    await updateDb((d) => { const x = d.library.find((y) => y.id === c.id); if (x) x.preview = x.file; });
    return;
  }
  await updateDb((d) => { const x = d.library.find((y) => y.id === c.id); if (x) x.preview = out; });
}

// ---------- storage --------------------------------------------------------------------

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const it of items) {
    const p = path.join(dir, it.name);
    if (it.isDirectory()) total += await dirSize(p);
    else total += (await fs.stat(p).catch(() => null))?.size || 0;
  }
  return total;
}

type G = { __novaStorage?: { at: number; usedBytes: number; diskFree: number; diskTotal: number } };
const g = globalThis as unknown as G;

/** Space used by Nova (clips, previews, uploads) and the disk, measured at most every 5 minutes. */
export async function storage(force = false) {
  if (!force && g.__novaStorage && Date.now() - g.__novaStorage.at < 300_000) return g.__novaStorage;
  const usedBytes = (await dirSize(STUDIO_OUTPUT)) + (await dirSize(path.join(process.cwd(), 'storage')));
  const st = await fs.statfs(STUDIO_OUTPUT).catch(() => null);
  g.__novaStorage = {
    at: Date.now(),
    usedBytes,
    diskFree: st ? st.bavail * st.bsize : 0,
    diskTotal: st ? st.blocks * st.bsize : 0,
  };
  return g.__novaStorage;
}

// ---------- the worker step ------------------------------------------------------------

async function mailSafe(subject: string, text: string) {
  try { await sendMail({ subject, text }); } catch (e) { console.error('[nova-mail]', e); }
}

export async function runStudio() {
  // 1) Storage limit
  const s = await storage();
  const pre = await readDb();
  const limit = pre.studio.storageLimitGb * 1024 ** 3;
  const full = s.usedBytes >= limit || (s.diskTotal > 0 && s.diskFree < 2 * 1024 ** 3);
  if (full !== pre.studio.storageFull) await updateDb((d) => { d.studio.storageFull = full; });
  if (full && (!pre.studio.lastStorageMailAt || Date.now() - Date.parse(pre.studio.lastStorageMailAt) > DAY)) {
    await updateDb((d) => { d.studio.lastStorageMailAt = new Date().toISOString(); });
    await mailSafe('Nova Clipping storage is full',
      `Nova Clipping is using ${(s.usedBytes / 1024 ** 3).toFixed(1)} GB of your ${pre.studio.storageLimitGb} GB limit.\n\n` +
      `New clipping projects wait until you free some space. Delete old clips here: ${APP_URL || ''}/studio\n`);
  }

  // 2) Start waiting jobs when there is room
  const db = await readDb();
  const running = db.jobs.filter((j) => j.status === 'sending' || j.status === 'clipping').length;
  const waiting = db.jobs.filter((j) => j.status === 'waiting' && !j.paused).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (!full && !db.pauses?.studio && running < db.studio.maxParallel && waiting.length) { // Settings → Clipping: Studio switch off = nothing new starts
    const job = waiting[0];
    await updateDb((d) => { const j = d.jobs.find((x) => x.id === job.id); if (j) { j.status = 'sending'; j.stage = 'Sending the video to the clipping engine'; j.progress = 3; j.startedAt = new Date().toISOString(); } });
    try {
      const id = await startJob(await readDb(), job);
      await updateDb((d) => { const j = d.jobs.find((x) => x.id === job.id); if (j) { j.studioJobId = id; j.status = 'clipping'; j.progress = 5; j.stage = 'Starting'; } });
      // The engine has its own copy now; free the uploaded file.
      const upId = job.source.kind === 'file' ? job.source.uploadId : job.helper?.uploadId || null;
      if (upId) {
        const file = await updateDb((d) => {
          const u = d.uploads.find((x) => x.id === upId);
          const f = u?.storedAs || null;
          d.uploads = d.uploads.filter((x) => x.id !== upId);
          return f;
        });
        if (file) await fs.unlink(path.join(STORAGE_DIR, file)).catch(() => {});
      }
    } catch (e) {
      await updateDb((d) => { const j = d.jobs.find((x) => x.id === job.id); if (j) { j.status = 'failed'; j.error = e instanceof Error ? e.message : String(e); j.finishedAt = new Date().toISOString(); } });
    }
  }

  // 3) Follow running jobs
  for (const job of (await readDb()).jobs.filter((j) => j.status === 'clipping' && j.studioJobId)) {
    let st: StudioStatus;
    try {
      st = (await (await studioFetch(`/api/status/${job.studioJobId}`)).json()) as StudioStatus;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/not found/i.test(msg)) await updateDb((d) => { const j = d.jobs.find((x) => x.id === job.id); if (j) { j.status = 'failed'; j.error = 'The clipping engine lost this job (it restarted). Start it again.'; j.finishedAt = new Date().toISOString(); } });
      continue;
    }
    if (st.status === 'failed') {
      const last = (st.logs || []).slice(-1)[0] || 'Clipping failed.';
      if ((st.logs || []).some((l) => /cookies are no longer valid/i.test(l))) await markCookiesInvalid();
      await updateDb((d) => { const j = d.jobs.find((x) => x.id === job.id); if (j) { j.status = 'failed'; j.error = friendlyError(st.logs || [], last); j.finishedAt = new Date().toISOString(); } });
      await mailJobFailed(job.id).catch((e) => console.error('[nova-mail]', e));
      continue;
    }
    if (st.status !== 'completed') {
      const p = progressFromLogs(st.logs || [], st.status, job.targetClips || 6, job.source.kind === 'file');
      if (p.progress !== job.progress || p.stage !== job.stage) {
        await updateDb((d) => { const j = d.jobs.find((x) => x.id === job.id); if (j) { j.progress = Math.max(j.progress, p.progress); j.stage = p.stage; } });
      }
      continue;
    }
    // Finished: burn the watermark into every clip first (one per tick, the
    // card shows "Adding your watermark 2 of 6"), then bring them in.
    const files = await renderedClips(job);
    const todo: string[] = [];
    for (const f of files) if (!(await isWatermarked(f)) && !(await gaveUp(f))) todo.push(f);
    if (todo.length) {
      const n = files.length - todo.length + 1;
      await updateDb((d) => { const j = d.jobs.find((x) => x.id === job.id); if (j) { j.stage = `Adding your watermark · ${n} of ${files.length}`; j.progress = 98; } });
      await burnWatermark(todo[0]);
      continue;
    }
    const clips = await importClips(job, st);
    await updateDb((d) => {
      const now = new Date().toISOString();
      for (const c of clips) {
        // Single clips are not posted any more: they are montage material (the montages made
        // from the same video are what goes out). They stay in the Library to watch or download.
        const lib: LibraryClip = { ...c, status: 'on_hold', statusAt: now, safety: emptySafety(), autoPending: false, narration: 'skipped' };
        d.library.push(lib);
      }
      const j = d.jobs.find((x) => x.id === job.id);
      if (j) {
        j.status = 'done'; j.progress = 100; j.stage = null; j.clipCount = clips.length; j.finishedAt = now;
        j.mailToken = randomBytes(4).toString('hex'); j.mailSent = false;
      }
    });
  }

  // 4) Watermark clips made before watermarking was automatic (one per tick)
  await watermarkOneOld().catch((e) => console.error('[nova-watermark]', e));

  // 4b) Campaign overlays (a required banner / logo), one clip per tick, before the safety check
  await overlayOne().catch((e) => console.error('[nova-overlay]', e));

  // 4c) AI narrator for silent gameplay: voice-over + captions (runs in the background), before the safety check
  await import('./narrate').then(({ runNarration }) => runNarration()).catch((e) => console.error('[nova-narrate]', e));
  // 4d) Gamer layout (Gallery picture on top, gameplay below), after the narrator and before the safety check
  await import('./layout').then(({ runLayout }) => runLayout()).catch((e) => console.error('[nova-layout]', e));

  // 4e) Once: take "#ad" out of the titles of clips still waiting to post (it stays in the description)
  // Once: montages and lyric clips that could not get the watermark (they live outside the engine's folder) try again.
  if (!(await readDb()).wmHereFixed) {
    const out = path.resolve(STUDIO_OUTPUT);
    const redo = (await readDb()).library.filter((c) => c.file && c.watermarked === false && !path.resolve(c.file).startsWith(out + path.sep));
    for (const c of redo) await fs.unlink(c.file + '.wmfail').catch(() => {});
    await updateDb((d) => {
      for (const c of d.library) if (redo.some((r) => r.id === c.id)) c.watermarked = undefined;
      d.wmHereFixed = true;
    });
  }

  if (!(await readDb()).adTitlesFixed) {
    const { stripAd } = await import('./titles');
    await updateDb((d) => {
      for (const c of d.library) if (!['posted', 'deleted'].includes(c.status) && stripAd(c.title) !== c.title) c.title = stripAd(c.title).slice(0, 100) || c.title;
      d.adTitlesFixed = true;
    });
  }

  // 4d) Highlight montages: finished videos with 6+ great moments get 2–5 montages (in the background)
  await import('./montage').then(({ runMontages }) => runMontages()).catch((e) => console.error('[nova-montage]', e));

  // 4f) Songs page: lyric clips from full video songs (one song at a time, in the background)
  await import('./songs').then(({ runSongs }) => runSongs()).catch((e) => console.error('[nova-songs]', e));
  void import('./song-ideas').then(({ runSongIdeasIfDue }) => runSongIdeasIfDue()).catch((e) => console.error('[nova-song-ideas]', e));

  // 4g) Clean Cuts was removed (Dec 2026): free its storage once
  await removeCleanCuts().catch((e) => console.error('[nova-clean-cuts]', e));

  // 4h) One story video a day (22 Dec 2026): stories may go out every day; set once, change it on the Schedule page
  if (!db.storyDaily) await updateDb((d) => { if (d.plan) d.plan.storyDays = [0, 1, 2, 3, 4, 5, 6]; d.storyDaily = true; });

  // 5) Safety check (copyright + guidelines), one clip per tick; then 85+ posts by itself
  await safetyOne().catch((e) => console.error('[nova-safety]', e));

  // 5b) Posting plan: one clip an hour 9 AM – 9 PM, backups every 2 hours when the line is empty
  await import('./planner').then(({ runPlan }) => runPlan()).catch((e) => console.error('[nova-plan]', e));
  // 5c) Google Drive: one Raw video per channel every night at 12 AM (download runs in the background)
  await import('./drive').then(({ runDrive }) => runDrive()).catch((e) => console.error('[nova-drive]', e));

  // 6) "Clips ready" email once every clip of a job has been checked
  await mailFinishedJobs().catch((e) => console.error('[nova-mail]', e));

  // 7) Replies to Nova's emails ("Confirm")
  try { const { checkReplies } = await import('./inbox'); await checkReplies(); } catch (e) { console.error('[nova-inbox]', e); }

  // 8) Scripts: one new story script a day (after 7 AM India time), and Nova AI's new content categories once a day.
  // In the background: the AI can take a minute and must not hold up posting. (The old Ideas emails were replaced by Scripts.)
  void import('./scripts').then(({ runScriptsIfDue }) => runScriptsIfDue()).catch((e) => console.error('[nova-scripts]', e));
  void import('./categories').then(({ runCategoriesIfDue }) => runCategoriesIfDue()).catch((e) => console.error('[nova-categories]', e));
  // Scripts → Shots: new scripts get their shot list; at 6 PM the day's story is finished with the clips it has.
  void import('./shots').then(({ runShotsIfDue }) => runShotsIfDue()).catch((e) => console.error('[nova-shots]', e));
  // The story video: one at a time, in the background. It waits for approval in Studio.
  void import('./story-build').then(({ runStoryBuilds }) => runStoryBuilds()).catch((e) => console.error('[nova-story]', e));
  // Nova AI: daily research + Auto-pilot picks (campaigns were removed in Dec 2026).
  void import('./nova-ai').then(({ runNovaAiIfDue }) => runNovaAiIfDue()).catch((e) => console.error('[nova-ai]', e));

  // 9) Previews (one per tick, so clipping keeps the CPU)
  await makeOnePreview().catch((e) => console.error('[nova-preview]', e));

  // 10) Time rules
  const removeFiles: string[] = [];
  await updateDb((d) => {
    const now = Date.now();
    const iso = new Date().toISOString();
    for (const c of d.library) {
      // Scheduled clips become "posted" once every post of them is done.
      if (c.status === 'scheduled' && c.postClipId) {
        const posts = d.posts.filter((p) => p.clipId === c.postClipId);
        if (posts.length && posts.every((p) => p.status === 'done')) {
          c.status = 'posted';
          c.statusAt = iso;
          c.postedAt = iso;
          c.postedTo = Array.from(new Set(posts.map((p) => p.platform)));
        } else if (posts.some((p) => p.status === 'done') && posts.every((p) => p.status === 'done' || (p.status === 'failed' && now - Date.parse(p.updatedAt) > DAY))) {
          // Out on one platform, given up on another for a day: it is posted, on the platforms that took it.
          const ok = posts.filter((p) => p.status === 'done');
          c.status = 'posted';
          c.statusAt = iso;
          c.postedAt = ok.map((p) => p.updatedAt).sort().pop() || iso;
          c.postedTo = Array.from(new Set(ok.map((p) => p.platform)));
        }
      }
      // A post that failed at first went out later: say so.
      if (c.status === 'posted' && c.postClipId) {
        for (const p of d.posts) if (p.clipId === c.postClipId && p.status === 'done' && !c.postedTo.includes(p.platform)) c.postedTo.push(p.platform);
      }
      // Not posted within 7 days: on hold (kept, never auto-deleted).
      // (Clips in the posting plan's line follow its own rules: backups are kept 30 days.)
      if ((c.status === 'confirm' || c.status === 'approval' || c.status === 'ready') && !c.line && !c.episode && now - Date.parse(c.createdAt) > 7 * DAY) {
        c.status = 'on_hold';
        c.statusAt = iso;
      }
      // Posted more than 7 days ago (lyric clips: right after posting): delete the files, keep the record.
      // Missing on one platform: keep the files 7 more days, so that post can still be tried again.
      const partly = c.status === 'posted' && !!c.postClipId && d.posts.some((p) => p.clipId === c.postClipId && p.status === 'failed');
      const since = partly ? c.statusAt || c.postedAt : c.postedAt;
      if (c.status === 'posted' && since && now - Date.parse(since) > (c.song && !partly ? 0 : 7 * DAY)) {
        if (c.file) removeFiles.push(c.file, c.file.replace(/(\.[^.]+)?$/, '.nonarr$1')); // + the narrator's untouched copy
        if (c.preview && c.preview !== c.file) removeFiles.push(c.preview);
        c.file = null;
        c.preview = null;
        c.status = 'deleted';
        c.statusAt = iso;
      }
    }
  });
  for (const f of removeFiles) await fs.unlink(f).catch(() => {});
}

/** Delete a clip's files now and keep its record. */
export async function deleteClipFiles(ids: string[]) {
  const files: string[] = [];
  await updateDb((d) => {
    const iso = new Date().toISOString();
    for (const c of d.library) {
      if (!ids.includes(c.id) || c.status === 'deleted') continue;
      if (c.status === 'scheduled') {
        // cancel its posts that haven't gone out; one being sent right now keeps the clip
        const posts = c.postClipId ? d.posts.filter((p) => p.clipId === c.postClipId) : [];
        if (posts.some((p) => p.status === 'working')) continue;
        if (c.postClipId) d.posts = d.posts.filter((p) => p.clipId !== c.postClipId || p.status === 'done' || p.status === 'failed');
        c.line = null;
      }
      if (c.file) files.push(c.file, ...sideFiles(c.file)); // the clean copy, the copy without face cam, the voice… (no leftovers filling the disk)
      if (c.preview && c.preview !== c.file) files.push(c.preview);
      c.file = null;
      c.preview = null;
      c.status = 'deleted';
      c.statusAt = iso;
    }
  });
  for (const f of files) await fs.unlink(f).catch(() => {});
  g.__novaStorage = undefined;
}

/**
 * Delete what the VM still keeps for these source videos: the engine's copy
 * (download, transcript, its own renders) and, if asked, the clips made from
 * them. Running jobs are skipped. The job stays in the list marked as removed.
 */
export async function purgeSources(ids: string[], withClips: boolean): Promise<{ done: number; skipped: number; freed: number; clipsDeleted: number; errors: string[] }> {
  const db = await readDb();
  const out = { done: 0, skipped: 0, freed: 0, clipsDeleted: 0, errors: [] as string[] };
  for (const id of ids) {
    const job = db.jobs.find((j) => j.id === id);
    if (!job) continue;
    if (job.status === 'sending' || job.status === 'clipping') { out.skipped++; continue; }
    if (withClips) {
      const clipIds = db.library.filter((c) => c.jobId === job.id && c.status !== 'deleted' && c.status !== 'scheduled').map((c) => c.id);
      if (clipIds.length) { await deleteClipFiles(clipIds); out.clipsDeleted += clipIds.length; }
    }
    // A video still waiting in line: its uploaded file is still on the website side.
    const upId = job.source.kind === 'file' ? job.source.uploadId : job.helper?.uploadId || null;
    if (upId) {
      const file = await updateDb((d) => {
        const u = d.uploads.find((x) => x.id === upId);
        const f = u?.storedAs || null;
        d.uploads = d.uploads.filter((x) => x.id !== upId);
        return f;
      });
      if (file) await fs.unlink(path.join(STORAGE_DIR, file)).catch(() => {});
    }
    if (job.studioJobId || job.source.kind === 'url') {
      try {
        const r = (await (await studioFetch('/api/nova/purge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ job_id: job.studioJobId || '', url: job.source.kind === 'url' ? job.source.url : '' }),
        })).json()) as { freed?: number };
        out.freed += r.freed || 0;
      } catch (e) {
        out.errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    await updateDb((d) => {
      const j = d.jobs.find((x) => x.id === id);
      if (!j) return;
      if (j.status === 'waiting') { j.status = 'failed'; j.error = 'Removed before clipping'; j.finishedAt = new Date().toISOString(); }
      j.purgedAt = new Date().toISOString();
    });
    out.done++;
  }
  g.__novaStorage = undefined;
  return out;
}

// Turn the engine's last log lines into a message the Studio can show.
function friendlyError(logs: string[], last: string): string {
  const text = logs.slice(-60).join('\n');
  if (/cookies are no longer valid|cookies.*rotated/i.test(text))
    return 'Your saved YouTube cookies stopped working (YouTube rotated them). Export fresh ones in Settings → YouTube links, then press Retry.';
  if (/confirm you.?re not a bot|LOGIN_REQUIRED|cookies/i.test(text) && /youtube/i.test(text))
    return 'YouTube blocked the VM (“confirm you’re not a bot”). Your PC helper (Settings → PC helper) will download it and send it here, or upload the video file yourself.';
  if (/No AI service is set up|no AI key/i.test(text)) return 'No AI key on the VM. Add a Gemini or Groq key in Settings, then press Retry.';
  if (/stayed busy for/i.test(text))
    return 'Every AI service (Gemini and Groq) stayed busy for an hour. Press Retry later — the video and transcript are kept.';
  if (/Clip detection failed|did not return usable clips/i.test(text) && /503|UNAVAILABLE|high demand|429|RESOURCE_EXHAUSTED/i.test(text))
    return 'Gemini was too busy to pick the clips. Press Retry — the video and its transcript are kept, so it goes straight to finding moments.';
  if (/Private video|Video unavailable|This video is unavailable/i.test(text)) return 'That video is private or unavailable.';
  if (/too short|no usable clips/i.test(text)) return 'The video is too short or had no usable moments for clips.';
  return last.replace(/^[^\w]+/, '').slice(0, 300);
}

// Remember that YouTube rejected the saved cookies, so Settings can say so.
async function markCookiesInvalid() {
  try {
    const dir = path.join(process.cwd(), 'data', 'youtube');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'status.json'), JSON.stringify({ invalidAt: new Date().toISOString() }));
  } catch {}
}

// ---------- campaign overlay ---------------------------------------------------------

async function overlayOne() {
  const db = await readDb();
  const camps = new Map(db.novaAi.campaigns.filter((c) => c.overlayAt).map((c) => [c.id, c]));
  if (!camps.size) return;
  const needs = (x: LibraryClip) =>
    !!x.campaignId && camps.has(x.campaignId) && !!x.file && x.watermarked === true &&
    !['posted', 'deleted', 'scheduled'].includes(x.status) && (x.overlay === 'pending' || x.overlay === undefined);
  // Mark them first, so nothing checks or posts them without the overlay.
  if (db.library.some((x) => needs(x) && x.overlay === undefined)) {
    await updateDb((d) => { for (const x of d.library) if (needs(x) && x.overlay === undefined) x.overlay = 'pending'; });
  }
  const c = db.library.find(needs);
  if (!c?.file || !c.campaignId) return;
  const { burnOverlay } = await import('./overlay');
  const r = await burnOverlay(c.file, camps.get(c.campaignId)!);
  if (r === 'failed') return; // tries again next tick
  const st = r === 'done' ? await fs.stat(c.file).catch(() => null) : null;
  const oldPreview = c.preview && c.preview !== c.file ? c.preview : null;
  await updateDb((d) => {
    const x = d.library.find((y) => y.id === c.id);
    if (!x) return;
    if (r === 'done') {
      x.overlay = 'done';
      x.size = st?.size || x.size;
      x.preview = null; // made again, with the overlay
    } else {
      x.overlay = 'failed';
      x.autoPending = false;
      if (x.status !== 'on_hold') { x.status = 'approval'; x.statusAt = new Date().toISOString(); }
    }
  });
  if (r === 'done' && oldPreview) await fs.unlink(oldPreview).catch(() => {});
}

// ---------- watermark ----------------------------------------------------------------

/** The rendered clip files of a finished engine job (not the clean copies). */
async function renderedClips(job: StudioJob): Promise<string[]> {
  const dir = path.join(STUDIO_OUTPUT, job.studioJobId!);
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  return names.filter((n) => /_clip_\d+\.mp4$/i.test(n)).sort().map((n) => path.join(dir, n));
}

/** Library clips from before automatic watermarking get it now, unless already posted. */
async function watermarkOneOld() {
  const db = await readDb();
  if (db.jobs.some((j) => j.status === 'sending')) return;
  const c = db.library.find((x) => x.file && x.watermarked !== true && !['posted', 'deleted'].includes(x.status) && x.watermarked !== false);
  if (!c?.file) return;
  const r = await burnWatermark(c.file);
  if (r === 'failed') return; // tried again next tick
  const st = await fs.stat(c.file).catch(() => null);
  const oldPreview = c.preview && c.preview !== c.file && c.preview !== cleanCopy(c.file) ? c.preview : null;
  await updateDb((d) => {
    const x = d.library.find((y) => y.id === c.id);
    if (!x) return;
    x.watermarked = r === 'done';
    if (r === 'done') x.wmAt = 'bottom';
    if (r === 'done') { x.size = st?.size || x.size; x.preview = null; } // preview is made again, with the watermark
    else if (x.status === 'confirm' || x.status === 'ready') { x.status = 'approval'; x.statusAt = new Date().toISOString(); }
  });
  if (r === 'done' && oldPreview) await fs.unlink(oldPreview).catch(() => {});
}

// ---------- emails ---------------------------------------------------------------------

const IST: Intl.DateTimeFormatOptions = { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', IST) : '');
const esc = (t: string) => t.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] as string);

function nextStep(c: LibraryClip): string {
  if (c.status === 'scheduled') return `${c.autoPosted ? 'Auto-posting' : 'Posting'} · ${when(c.scheduledFor)}`;
  if (c.status === 'posted') return 'Posted';
  if (c.status === 'confirm') return `Reply “Confirm ${c.confirmCode || ''}” to post`;
  if (c.status === 'approval') return c.watermarked === false ? 'Check it — no watermark' : c.safety?.verdict === 'warn' ? 'Safety warning — check it' : 'Needs your approval';
  if (c.status === 'on_hold') return c.safety?.verdict === 'fail' ? 'On hold — failed the safety check' : 'On hold (low score)';
  if (c.status === 'ready' && (c.montage || c.song || c.story)) return 'Ready — goes out in the daily posting plan';
  if (c.status === 'ready') return 'Ready to post';
  return c.status;
}

const safetyText = (c: LibraryClip) => {
  const s = c.safety;
  if (!s || s.status !== 'done' || s.score === null) return 'not checked';
  return `${s.verdict === 'pass' ? '✓ Safe' : s.verdict === 'warn' ? '⚠ Warning' : '✕ Fail'} ${s.score}/100`;
};

/** Post a library clip as soon as possible (5-minute queue), after every check. Returns null or why not. */
export function postNow(d: Db, c: LibraryClip, opts: { force?: boolean; at?: number | null; platforms?: Platform[] } = {}): string | null {
  if (!['confirm', 'approval', 'ready', 'on_hold'].includes(c.status)) return 'This clip is already scheduled or posted.';
  if (!c.file) return 'The clip file is gone.';
  if (c.layout === 'pending' || c.layout === 'working') return 'The character is still being added to this clip — try again in a few minutes.';
  const ok = postable(c);
  if (!ok.ok) {
    if (!(opts.force && ok.canOverride)) return ok.reason;
    if (c.safety) c.safety.override = true;
  }
  if (c.song && !songPlatforms(d, c).length) return 'Pick Instagram or YouTube for this clip first.';
  return scheduleClip(d, c, opts.platforms?.length ? opts.platforms : d.studio.platforms, opts.at ?? null) ? null : 'Connect YouTube or Instagram in Settings first.';
}

/** Clean Cuts was removed: delete its episode parts (not yet posted) and its storage folder, once. */
async function removeCleanCuts() {
  const db = await readDb();
  if (db.cleanCutsRemoved) return;
  const files: string[] = [];
  await updateDb((d) => {
    const iso = new Date().toISOString();
    for (const c of d.library) {
      if (!c.episode || c.status === 'deleted') continue;
      if (c.file) files.push(c.file, ...sideFiles(c.file));
      if (c.preview) files.push(c.preview);
      c.file = null; c.preview = null;
      if (c.status !== 'posted') { c.status = 'deleted'; c.statusAt = iso; }
    }
    if (d.series) { d.series.clipping = false; d.series.posting = false; }
    d.cleanCutsRemoved = true;
  });
  for (const f of files) await fs.unlink(f).catch(() => {});
  await fs.rm(path.join(STORAGE_DIR, 'series'), { recursive: true, force: true }).catch(() => {});
}

/** Copyright / guidelines check for one clip, then apply the rules. */
async function safetyOne() {
  const db = await readDb();
  const layoutSince = (await getSettings()).since;
  const now = Date.now();
  const c = db.library.find((x) => {
    if (!x.file || x.watermarked !== true || ['posted', 'deleted'].includes(x.status)) return false;
    // only what can be posted is checked: montages, lyric clips, stories (single clips are montage material)
    if (!x.montage && !x.song && !x.story) return false;
    if (x.overlay === 'pending') return false; // checked once the campaign overlay is on
    if (layoutWaiting(x, layoutSince)) return false; // checked once the gamer layout is on
    if (x.narration === 'pending' || x.narration === 'working') return false; // checked once the narrator is done
    const n = db.narration;
    if (x.narration === undefined && n.when !== 'off' && n.since && x.createdAt >= n.since) return false; // narrator not decided yet
    const st = x.safety;
    if (!st || st.status === 'pending') return true;
    if (st.status === 'checking') return now - Date.parse(x.statusAt) > 30 * 60_000; // stuck after a restart
    if (st.status === 'failed') return st.tries < 3 && (!st.checkedAt || now - Date.parse(st.checkedAt) > 10 * 60_000);
    return false;
  });
  if (!c) return;
  await updateDb((d) => { const x = d.library.find((y) => y.id === c.id); if (x) x.safety = { ...(x.safety || emptySafety()), status: 'checking' }; });
  let result: LibraryClip['safety'];
  try {
    result = await checkClip(db, c);
  } catch (e) {
    const tries = (c.safety?.tries || 0) + 1;
    result = { ...(c.safety || emptySafety()), status: 'failed', tries, checkedAt: new Date().toISOString(), reasons: [`Could not check: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`] };
  }
  await updateDb((d) => {
    const x = d.library.find((y) => y.id === c.id);
    if (!x) return;
    x.safety = result;
    const iso = new Date().toISOString();
    const gaveUpChecking = result!.status === 'failed' && result!.tries >= 3;
    if (result!.status !== 'done' && !gaveUpChecking) return; // tries again later
    const verdict = gaveUpChecking ? 'warn' : result!.verdict;
    if (x.status === 'scheduled' || x.status === 'posted') return;
    if (x.episode) {
      // Clean Cuts parts: only posted on the weekend days, and only when Instagram is low risk.
      if (x.status === 'confirm' || x.status === 'ready') { x.status = 'approval'; x.statusAt = iso; x.line = null; }
      const r = x.safety?.platforms?.instagram?.risk;
      const s = d.series;
      if ((verdict === 'fail' || (r && r !== 'low')) && s && !s.mailed.includes(x.id)) {
        s.mailed = [...s.mailed, x.id].slice(-500);
        const show = d.shows?.find((y) => y.id === x.episode!.showId)?.name || 'a show';
        void sendMail({
          subject: `Clean Cuts: copyright risk on ${show}`,
          text: `“${x.title}” may get a copyright claim on Instagram (${r || 'blocked'}): ${x.safety?.platforms?.instagram?.effect || x.safety?.reasons?.[0] || ''}\n\nIt won't be posted by itself. Check it on the Clean Cuts page:\n${APP_URL}/clean-cuts`,
        }).catch(() => {});
      }
      return;
    }
    if (x.song) {
      // Song clips: the check tells you what posting would do; they wait for your Post now,
      // or go out by themselves (Songs page switch) unless the check says they would be blocked.
      if (x.status === 'confirm' || x.status === 'ready') { x.status = 'approval'; x.statusAt = iso; x.line = null; }
      if (x.autoPending) {
        x.autoPending = false;
        // only when every chosen platform is at or under the risk you allowed (Songs page; low unless you chose more)
        const allow = d.songsAutoRisk === 'medium' ? ['low', 'medium'] : ['low'];
        const blocked = verdict === 'fail' || songPlatforms(d, x).some((p) => !allow.includes(x.safety?.platforms?.[p as 'youtube' | 'instagram']?.risk || 'high'));
        // not right now: ready for the daily posting plan (best time of day, lib/planner.ts)
        if (!blocked) { x.status = 'ready'; x.statusAt = iso; x.autoPosted = true; }
      }
      return;
    }
    if (verdict === 'fail') {
      x.status = 'on_hold'; x.statusAt = iso; x.autoPending = false;
    } else if (verdict === 'warn') {
      if (x.status === 'confirm' || x.status === 'ready') { x.status = 'approval'; x.statusAt = iso; }
      x.autoPending = false;
    } else if (d.plan.enabled) {
      // The daily posting plan picks it up at the next best time.
      x.autoPending = false;
    } else if (x.autoPending && d.studio.autoPost) {
      x.autoPending = false;
      if (scheduleClip(d, x, d.studio.platforms)) x.autoPosted = true;
      else { x.status = 'confirm'; x.statusAt = iso; }
    }
  });
}

/** Send the "clips ready" email once every clip of a finished job is checked. */
async function mailFinishedJobs() {
  const db = await readDb();
  for (const job of db.jobs.filter((j) => j.status === 'done' && j.mailSent === false)) {
    const clips = db.library.filter((c) => c.jobId === job.id);
    const waiting = clips.some((c) => c.watermarked && c.file && (!c.safety || c.safety.status === 'pending' || c.safety.status === 'checking' || (c.safety.status === 'failed' && c.safety.tries < 3)));
    // Wait for the checks, but never more than 2 hours.
    if (waiting && Date.now() - Date.parse(job.finishedAt || job.createdAt) < 2 * 3600_000) continue;
    await updateDb((d) => { const j = d.jobs.find((x) => x.id === job.id); if (j) j.mailSent = true; });
    await mailClipsReady(job.id);
  }
}

async function mailClipsReady(jobId: string) {
  const db = await readDb();
  const job = db.jobs.find((j) => j.id === jobId);
  if (!job) return;
  const clips = db.library.filter((c) => c.jobId === jobId).sort((a, b) => b.viralScore - a.viralScore);
  const project = db.projects.find((p) => p.id === job.projectId)?.name || 'Studio';
  const source = job.source.kind === 'url' ? job.source.url : job.source.fileName;
  const mins = job.startedAt && job.finishedAt ? Math.max(1, Math.round((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 60000)) : null;
  const best = clips[0]?.viralScore ?? 0;
  const count = (f: (c: LibraryClip) => boolean) => clips.filter(f).length;
  const autoN = count((c) => c.autoPosted), confirmN = count((c) => c.status === 'confirm'), approvalN = count((c) => c.status === 'approval'), holdN = count((c) => c.status === 'on_hold');
  const s = await storage(true);
  const usedGb = (s.usedBytes / 1024 ** 3).toFixed(1);
  const link = `${APP_URL || ''}/studio`;
  const tag = job.mailToken ? ` [Nova #${job.mailToken}]` : '';

  if (!clips.length) {
    await mailSafe(`No clips from ${project}${tag}`, `The clipping finished but no clips came out.\nSource: ${source}\n\n${link}\n`);
    return;
  }
  const subject = `${clips.length} clip${clips.length > 1 ? 's' : ''} ready · ${project} · best ${best}%${tag}`;
  const todo = [autoN && `${autoN} auto-posting`, confirmN && `${confirmN} to confirm`, approvalN && `${approvalN} need approval`, holdN && `${holdN} on hold`].filter(Boolean).join(' · ');
  const confirmable = clips.filter((c) => c.status === 'confirm');
  const howTo = confirmable.length
    ? `To post: reply to this email with “Confirm” (posts all ${confirmable.length} clip${confirmable.length > 1 ? 's' : ''} marked “Reply Confirm”), or “Confirm ${confirmable[0].confirmCode}” for one clip. They go out 5 minutes apart, after the checks.`
    : '';
  const text = [
    `${clips.length} new clips in ${project}${mins ? ` (took ${mins} min)` : ''}.`,
    `Source: ${source}`,
    todo,
    '',
    ...clips.map((c, i) => `${i + 1}. ${c.title}\n   Viral ${c.viralScore}% · Safety ${safetyText(c)} · ${c.duration ? Math.round(c.duration) + 's · ' : ''}${nextStep(c)}${c.watermarked ? ' · watermark ✓' : ''}${c.safety?.reasons?.length && c.safety.verdict !== 'pass' ? `\n   ⚠ ${c.safety.reasons.slice(0, 2).join(' · ')}` : ''}`),
    '',
    howTo,
    `Storage: ${usedGb} of ${db.studio.storageLimitGb} GB used.`,
    '',
    `Open the Studio: ${link}`,
  ].join('\n');
  const sColor = (c: LibraryClip) => (c.safety?.verdict === 'pass' ? '#1a9e5c' : c.safety?.verdict === 'warn' ? '#b7791f' : c.safety?.verdict === 'fail' ? '#c0392b' : '#888');
  const rows = clips.map((c, i) => `<tr style="border-top:1px solid #eee"><td style="padding:8px;color:#888;vertical-align:top">${i + 1}</td><td style="padding:8px"><b>${esc(c.title)}</b>${c.duration ? `<br><span style="color:#888;font-size:12px">${Math.round(c.duration)} s</span>` : ''}${c.safety?.reasons?.length && c.safety.verdict !== 'pass' ? `<br><span style="color:#b7791f;font-size:12px">⚠ ${esc(c.safety.reasons.slice(0, 2).join(' · '))}</span>` : ''}</td><td style="padding:8px;text-align:center;vertical-align:top"><b style="color:${c.viralScore >= 85 ? '#1a9e5c' : c.viralScore >= 70 ? '#5b45e8' : c.viralScore >= 50 ? '#b7791f' : '#c0392b'}">${c.viralScore}%</b><br><span style="font-size:11px;color:#888">viral</span></td><td style="padding:8px;text-align:center;vertical-align:top"><b style="color:${sColor(c)}">${c.safety?.score ?? '–'}</b><br><span style="font-size:11px;color:#888">safety</span></td><td style="padding:8px;font-size:13px;vertical-align:top">${esc(nextStep(c))}${c.watermarked ? '<br><span style="color:#1a9e5c;font-size:12px">watermark ✓</span>' : ''}</td></tr>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;max-width:680px;color:#111">
<h2 style="margin:0 0 4px">🎬 ${clips.length} clips ready · ${esc(project)}</h2>
<p style="margin:0 0 4px;color:#555">Best viral score <b>${best}%</b>${mins ? ` · took ${mins} min` : ''}${todo ? ` · ${esc(todo)}` : ''}</p>
<p style="margin:0 0 12px;color:#888;font-size:12px">Source: ${esc(source)}</p>
<table style="border-collapse:collapse;width:100%">${rows}</table>
${howTo ? `<p style="background:#eceaff;padding:10px 12px;border-radius:8px">✉️ ${esc(howTo)}</p>` : ''}
<p style="color:#888;font-size:12px">Safety = copyright &amp; guidelines check (80+ safe · 50–79 needs you · under 50 on hold). Storage: ${usedGb} of ${db.studio.storageLimitGb} GB used.</p>
<p><a href="${link}" style="background:#5b45e8;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Open the Studio</a></p></div>`;
  await sendMail({ subject, text, html });
}

async function mailJobFailed(jobId: string) {
  const db = await readDb();
  const job = db.jobs.find((j) => j.id === jobId);
  if (!job) return;
  const project = db.projects.find((p) => p.id === job.projectId)?.name || 'Studio';
  const source = job.source.kind === 'url' ? job.source.url : job.source.fileName;
  await mailSafe(`Clipping failed · ${project}`,
    `${job.error || 'The clipping engine stopped.'}\n\nSource: ${source}\n\nOpen the Studio and press Retry: ${APP_URL || ''}/studio\n`);
}
