// Google Drive → clips, every night at 12 AM (India time).
//
//   Nova Clipping / <channel> / [category] / [My game | Others] / Raw | Clipped | Failed
//
//  - Nova only takes videos from folders named Raw.
//  - Each night, per channel: one video, "My …" folders first (your own
//    recordings, posted by themselves), otherwise the "Others" folders in turn
//    (their clips wait for your OK).
//  - Videos over 3 hours ask for 15 clips; shorter ones use the normal count.
//  - The clips fill the backup pool first, then the hourly line.
//  - Done: the original moves to Clipped. Failed 3 times: to Failed + email.
//  - Raw folders empty for 2 nights: an email (then every 2 days).
import { promises as fs } from 'fs';
import path from 'path';
import { children, download, findRoot, isFolder, isVideo, makeFolder, moveFile, type DriveItem } from './gdrive';
import { sendMail } from './mail';
import { APP_URL } from './role';
import { newId, readDb, STORAGE_DIR, updateDb, type DriveFile, type DriveSource, type StudioJob } from './store';

const SPECIAL = ['raw', 'clipped', 'failed'];
const SCAN_EVERY = 30 * 60_000;
const LONG_VIDEO = 3 * 3600; // seconds
const LONG_CLIPS = 15;
const MAX_TRIES = 3;
const RETRY_AFTER = 30 * 60_000;
const DAY = 86_400_000;

type G = { __driveBusy?: boolean; __driveScan?: boolean };
const g = globalThis as unknown as G;

const istDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
const istHour = (d = new Date()) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(d));
const mailSafe = (subject: string, text: string) => sendMail({ subject, text }).catch((e) => console.error('[nova-drive] mail', e));

// ---------- the folder tree ------------------------------------------------------------

/** Read the folder tree; add Raw / Clipped / Failed where they are missing. */
export async function scanDrive(): Promise<DriveSource[]> {
  if (g.__driveScan) return (await readDb()).drive.sources;
  g.__driveScan = true;
  try {
    const db = await readDb();
    const root = await findRoot();
    if (!root) throw new Error('Nova can’t see a folder named “Nova Clipping”. Share it with the robot email as Editor.');
    const wanted = db.drive.channels.map((c) => c.toLowerCase());
    const sources: DriveSource[] = [];
    for (const ch of (await children(root.id)).filter(isFolder)) {
      if (!wanted.includes(ch.name.trim().toLowerCase())) continue; // channel folders Nova is not working on
      await walk(ch, [ch.name.trim()], sources, 0);
    }
    await updateDb((d) => {
      d.drive.rootId = root.id;
      d.drive.sources = sources;
      d.drive.lastScanAt = new Date().toISOString();
      d.drive.lastError = null;
    });
    return sources;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await updateDb((d) => { d.drive.lastError = msg; d.drive.lastScanAt = new Date().toISOString(); });
    throw e;
  } finally {
    g.__driveScan = false;
  }
}

async function walk(folder: DriveItem, parts: string[], out: DriveSource[], depth: number) {
  const kids = await children(folder.id);
  // Songs (Clipdose / Songs) have their own page and maker: the normal nightly pick leaves them alone.
  const isSongs = (k: DriveItem) => depth === 0 && k.name.trim().toLowerCase() === 'songs';
  const subs = kids.filter((k) => isFolder(k) && !SPECIAL.includes(k.name.trim().toLowerCase()) && !isSongs(k));
  if (!subs.length && kids.some((k) => isFolder(k) && isSongs(k))) return;
  if (subs.length && depth < 4) {
    for (const s of subs) await walk(s, [...parts, s.name.trim()], out, depth + 1);
    return;
  }
  // A folder with no category folders inside: it holds videos.
  const find = async (name: string) => kids.find((k) => isFolder(k) && k.name.trim().toLowerCase() === name.toLowerCase()) || (await makeFolder(name, folder.id));
  const raw = await find('Raw');
  const clipped = await find('Clipped');
  const failed = await find('Failed');
  const count = async (id: string) => (await children(id)).filter(isVideo).length;
  out.push({
    key: parts.join('/'),
    channel: parts[0],
    category: parts[1] || null,
    owner: parts.slice(1).some((p) => /^my\b/i.test(p)) ? 'own' : 'others',
    folderId: folder.id,
    rawId: raw.id,
    clippedId: clipped.id,
    failedId: failed.id,
    raw: await count(raw.id),
    clipped: await count(clipped.id),
    failed: await count(failed.id),
  });
}

// ---------- picking and starting -----------------------------------------------------------

async function driveProject(): Promise<string> {
  return updateDb((d) => {
    let p = d.projects.find((x) => x.name.toLowerCase() === 'google drive');
    if (!p) { p = { id: newId(), name: 'Google Drive', createdAt: new Date().toISOString() }; d.projects.push(p); }
    return p.id;
  });
}

/** The next video for a channel: "My …" folders first, then the Others folders in turn. */
async function pickFor(channel: string): Promise<{ file: DriveItem; source: DriveSource } | null> {
  const db = await readDb();
  const known = new Set(db.drive.files.filter((f) => f.state !== 'retry').map((f) => f.fileId));
  const srcs = db.drive.sources.filter((s) => s.channel === channel);
  const firstIn = async (s: DriveSource) => (await children(s.rawId)).filter((f) => isVideo(f) && !known.has(f.id)).sort((a, b) => (a.createdTime || '').localeCompare(b.createdTime || ''))[0] || null;
  for (const s of srcs.filter((x) => x.owner === 'own')) {
    const f = await firstIn(s);
    if (f) return { file: f, source: s };
  }
  const others = srcs.filter((x) => x.owner === 'others');
  for (let i = 0; i < others.length; i++) {
    const s = others[(db.drive.othersCursor + i) % others.length];
    const f = await firstIn(s);
    if (f) {
      await updateDb((d) => { d.drive.othersCursor = (db.drive.othersCursor + i + 1) % Math.max(1, others.length); });
      return { file: f, source: s };
    }
  }
  return null;
}

/** Download one Drive video and start clipping it (runs in the background). */
async function start(file: DriveItem, source: DriveSource, tries = 0) {
  const rec: DriveFile = { fileId: file.id, name: file.name, size: Number(file.size || 0), sourceKey: source.key, state: 'downloading', jobId: null, tries, error: null, at: new Date().toISOString() };
  await updateDb((d) => { d.drive.files = [rec, ...d.drive.files.filter((f) => f.fileId !== file.id)].slice(0, 300); });
  const ext = (path.extname(file.name).toLowerCase().match(/^\.(mp4|mkv|mov|webm|m4v|avi)$/) || ['.mp4'])[0];
  const upId = newId();
  const storedAs = `${upId}${ext}`;
  const dest = path.join(STORAGE_DIR, storedAs);
  try {
    await fs.mkdir(STORAGE_DIR, { recursive: true });
    let last = 0;
    const size = await download(file.id, dest, (n) => {
      if (Date.now() - last < 5000) return; // the download % on the Studio page, every 5 s
      last = Date.now();
      void updateDb((d) => { const f = d.drive.files.find((x) => x.fileId === file.id); if (f) f.got = n; }).catch(() => {});
    });
    if (size < 100_000) throw new Error('The file is too small to be a video.');
    const seconds = file.videoMediaMetadata?.durationMillis ? Math.round(Number(file.videoMediaMetadata.durationMillis) / 1000) : null;
    const projectId = await driveProject();
    const title = file.name.replace(/\.[^.]+$/, '').slice(0, 120);
    const job: StudioJob = {
      id: newId(), projectId, source: { kind: 'file', uploadId: upId, fileName: file.name }, studioJobId: null, status: 'waiting', progress: 0,
      stage: 'Waiting to start (from Google Drive)', error: null, clipCount: 0, createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
      targetClips: seconds && seconds > LONG_VIDEO ? LONG_CLIPS : null, sourceSeconds: seconds, sourceTitle: title,
      permit: source.owner === 'own' ? { kind: 'own', label: 'your own recording (Google Drive)' } : null,
      drive: { fileId: file.id, owner: source.owner, channel: source.channel, category: source.category, path: source.key },
      backupFirst: true,
    };
    await updateDb((d) => {
      d.uploads.push({ id: upId, fileName: file.name, size, storedAs, ai: null, createdAt: new Date().toISOString() });
      d.jobs.push(job);
      const f = d.drive.files.find((x) => x.fileId === file.id);
      if (f) { f.state = 'clipping'; f.jobId = job.id; f.size = size; f.at = new Date().toISOString(); }
    });
  } catch (e) {
    await fs.unlink(dest).catch(() => {});
    await failed(file.id, e instanceof Error ? e.message : String(e));
  }
}

/** A try failed: try again later, or after 3 tries move it to Failed and email. */
async function failed(fileId: string, error: string) {
  const db = await readDb();
  const f = db.drive.files.find((x) => x.fileId === fileId);
  if (!f) return;
  const tries = f.tries + 1;
  const src = db.drive.sources.find((s) => s.key === f.sourceKey);
  if (tries < MAX_TRIES) {
    await updateDb((d) => { const x = d.drive.files.find((y) => y.fileId === fileId); if (x) { x.state = 'retry'; x.tries = tries; x.error = error.slice(0, 300); x.at = new Date().toISOString(); } });
    return;
  }
  let moved = false;
  if (src) { try { await moveFile(fileId, src.rawId, src.failedId); moved = true; } catch {} }
  await updateDb((d) => { const x = d.drive.files.find((y) => y.fileId === fileId); if (x) { x.state = 'failed'; x.tries = tries; x.error = error.slice(0, 300); x.at = new Date().toISOString(); } });
  await mailSafe(
    `Nova Clipping: couldn’t clip “${f.name}”`,
    `The video “${f.name}” from your Google Drive (${f.sourceKey}) failed ${tries} times.\nLast error: ${error}\n\n${moved ? 'It was moved to the Failed folder. Drag it back to Raw to try again.' : 'It is still in Raw.'}\n${APP_URL || ''}/settings#drive\n`,
  );
}

// ---------- the worker step ---------------------------------------------------------------

/** Runs every worker tick (20 s). */
export async function runDrive() {
  const db = await readDb();
  const s = db.secrets.drive;
  if (!db.drive.enabled || !s.clientEmail || !s.privateKey) return;

  // 1) Follow the videos being clipped.
  for (const f of db.drive.files) {
    if (f.state === 'clipping' && f.jobId) {
      const job = db.jobs.find((j) => j.id === f.jobId);
      if (!job) { await failed(f.fileId, 'The clipping job was removed.'); continue; }
      if (job.status === 'done') {
        const src = db.drive.sources.find((x) => x.key === f.sourceKey);
        let note: string | null = null;
        if (src) { try { await moveFile(f.fileId, src.rawId, src.clippedId); } catch (e) { note = `Clipped, but could not move it to Clipped: ${e instanceof Error ? e.message : e}`; } }
        await updateDb((d) => { const x = d.drive.files.find((y) => y.fileId === f.fileId); if (x) { x.state = 'clipped'; x.error = note; x.at = new Date().toISOString(); } });
      } else if (job.status === 'failed') {
        await failed(f.fileId, job.error || 'Clipping failed.');
      }
    }
    // A download that never finished (the VM restarted).
    if (f.state === 'downloading' && !g.__driveBusy && Date.now() - Date.parse(f.at) > 3 * 3600_000) await failed(f.fileId, 'The download did not finish.');
  }

  // 2) Read the folder tree every 30 minutes.
  const stale = !db.drive.lastScanAt || Date.now() - Date.parse(db.drive.lastScanAt) > SCAN_EVERY;
  if (stale) { await scanDrive().catch((e) => console.error('[nova-drive] scan', e)); }
  if (g.__driveBusy) return;

  // 3) Retries (any time, 30 minutes after a failed try).
  const fresh = await readDb();
  const retry = fresh.drive.files.find((f) => f.state === 'retry' && Date.now() - Date.parse(f.at) > RETRY_AFTER);
  if (retry) {
    const src = fresh.drive.sources.find((x) => x.key === retry.sourceKey);
    const item = src ? (await children(src.rawId).catch(() => [])).find((x) => x.id === retry.fileId) : null;
    if (!src || !item) {
      await updateDb((d) => { const x = d.drive.files.find((y) => y.fileId === retry.fileId); if (x) { x.state = 'failed'; x.error = 'It is no longer in Raw.'; } });
      return;
    }
    background(() => start(item, src, retry.tries));
    return;
  }

  // 4) Every night at the pick time (default 12 AM): one video per channel.
  const day = istDay();
  if (fresh.pauses?.studio) return; // Studio clipping is switched off: no new Raw video is picked
  if (istHour() !== (fresh.drive.pickHour ?? 0) || fresh.drive.lastRunDay === day) return;
  await updateDb((d) => { d.drive.lastRunDay = day; });
  await nightly(day);
}

function background(fn: () => Promise<void>) {
  g.__driveBusy = true;
  void fn().catch((e) => console.error('[nova-drive]', e)).finally(() => { g.__driveBusy = false; });
}

async function nightly(day: string) {
  await scanDrive().catch(() => null);
  const db = await readDb();
  const picks: { file: DriveItem; source: DriveSource }[] = [];
  for (const ch of db.drive.channels) {
    const busy = db.drive.files.some((f) => ['downloading', 'clipping'].includes(f.state) && f.sourceKey.split('/')[0].toLowerCase() === ch.toLowerCase());
    if (busy) continue;
    const p = await pickFor(db.drive.sources.find((s) => s.channel.toLowerCase() === ch.toLowerCase())?.channel || ch).catch(() => null);
    if (p) picks.push(p);
  }
  if (picks.length) {
    await updateDb((d) => { d.drive.emptySince = null; });
    background(async () => { for (const p of picks) await start(p.file, p.source); });
    return;
  }
  // Nothing in any Raw folder tonight.
  const emptySince = db.drive.emptySince || day;
  const days = Math.round((Date.parse(day) - Date.parse(emptySince)) / DAY) + 1;
  const lastMail = db.drive.lastEmptyMailAt ? Date.parse(db.drive.lastEmptyMailAt) : 0;
  const mail = days >= 2 && Date.now() - lastMail > 2 * DAY - 3600_000;
  await updateDb((d) => { d.drive.emptySince = emptySince; if (mail) d.drive.lastEmptyMailAt = new Date().toISOString(); });
  if (mail) {
    await mailSafe(
      'Nova Clipping: no raw videos in Google Drive',
      `For ${days} nights there was no new video in any Raw folder (${db.drive.channels.join(', ')}).\n\nUpload original videos to Nova Clipping → Clipdose → … → Raw in Google Drive. Until then, backup clips are posted.\n${APP_URL || ''}/settings#drive\n`,
    );
  }
}

/** "Clip one now" from Settings: the same pick as at night, right away. */
export async function clipOneNow(): Promise<string> {
  if (g.__driveBusy) throw new Error('A Drive video is already downloading.');
  await scanDrive();
  const db = await readDb();
  for (const ch of db.drive.channels) {
    const p = await pickFor(db.drive.sources.find((s) => s.channel.toLowerCase() === ch.toLowerCase())?.channel || ch);
    if (p) { background(() => start(p.file, p.source)); return `Downloading “${p.file.name}” from ${p.source.key} — it starts clipping when the download finishes.`; }
  }
  throw new Error('No new videos in any Raw folder.');
}
