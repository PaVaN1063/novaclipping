// The daily posting plan (India time).
//
//  - Every clip that passes the checks (safety pass, viral score >= minScore)
//    joins the posting line by itself. Risky clips still wait for your OK.
//  - One clip goes out every hour from startHour to endHour (9 AM – 9 PM),
//    on YouTube + Instagram.
//  - When there are plenty of clips, a few each day are kept as backups
//    (at most backupMax).
//  - When an hour has nothing to post (no new clips, a clipping error) or a
//    post fails, a backup goes out instead — every backupGapHours (2 h) until
//    normal clips are back. You get one email the day that happens.
import { sendMail } from './mail';
import { APP_URL } from './role';
import { postable } from './safety';
import { scheduleClip } from './studio-engine';
import { readDb, updateDb, type Db, type LibraryClip, type PlanSlot, type PostPlan } from './store';

const DAY = 86_400_000;

/** A Clean Cuts posting day (Fri–Sun by default, from its start date, while weekend posting is on). */
export function seriesDay(d: Db, at = new Date()) {
  const s = d.series;
  if (!s?.posting) return false;
  const t = ist(at);
  if (t.day < s.startFrom) return false;
  const dow = new Date(`${t.day}T12:00:00Z`).getUTCDay();
  return s.days.includes(dow);
}
const LINE_MAX_AGE = 7 * DAY; // normal clips: same 7-day rule as before
const BACKUP_MAX_AGE = 30 * DAY;

/** India date + hour + minute. */
export function ist(d = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) };
}
const istDayOf = (iso: string) => ist(new Date(iso)).day;
const hh = (h: number) => String(h).padStart(2, '0');
export const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;

/** Can this clip join the line by itself? */
function eligible(d: Db, c: LibraryClip, now: number) {
  const p = d.plan;
  if (c.line || !c.file) return false;
  if (c.episode) return false; // Clean Cuts parts have their own weekend schedule
  if (!['ready', 'confirm', 'approval'].includes(c.status)) return false;
  if (now - Date.parse(c.createdAt) > LINE_MAX_AGE) return false;
  // Someone else's video from your Drive (Movies, Others): only once you approved it.
  const job = d.jobs.find((j) => j.id === c.jobId);
  if (job?.drive?.owner === 'others' && !c.safety?.override) return false;
  if (c.song) {
    // Lyric clips: only once you approved them, and the two versions of a part (Telugu / Tinglish…) 2+ days apart.
    if (c.status !== 'ready') return false;
    const twin = d.library.some((x) => x.id !== c.id && x.song?.songId === c.song!.songId && x.song.part === c.song!.part &&
      (x.line || x.status === 'scheduled' || (x.postedAt && now - Date.parse(x.postedAt) < 2 * 86_400_000)));
    if (twin) return false;
  }
  // Clips you approved yourself join whatever their score; the rest need minScore.
  const approvedByYou = c.status === 'ready' && !c.autoPending && !c.autoPosted && c.viralScore < 85;
  if (!approvedByYou && c.viralScore < p.minScore) return false;
  return postable(c).ok; // watermark + overlay + safety pass (warnings wait for you)
}

/** Hours still to come today (including the one starting now), or a full day once today's are over. */
function slotsAhead(p: PostPlan, nowIst: ReturnType<typeof ist>) {
  const from = Math.max(p.startHour, nowIst.minute < 50 ? nowIst.hour : nowIst.hour + 1);
  const left = Math.max(0, p.endHour - from + 1);
  return left || p.endHour - p.startHour + 1;
}

const lineOf = (d: Db, kind: 'normal' | 'backup') => d.library.filter((c) => c.line === kind && c.status === 'ready' && c.file);
const byLineOrder = (a: LibraryClip, b: LibraryClip) => (a.lineAt || '').localeCompare(b.lineAt || '') || b.viralScore - a.viralScore;

/** New clips into the line; spare ones (when the line already covers today) into the backups. */
function assign(d: Db, now: number) {
  const p = d.plan;
  const today = ist(new Date(now));
  const fresh = d.library.filter((c) => eligible(d, c, now)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || b.viralScore - a.viralScore);
  if (!fresh.length) return;
  const need = slotsAhead(p, today);
  const iso = new Date(now).toISOString();
  for (const c of fresh) {
    // the other version of a song part may have joined the line a moment ago in this same pass
    if (c.song && !eligible(d, c, now)) continue;
    const normal = lineOf(d, 'normal').length;
    const backups = lineOf(d, 'backup');
    const backupToday = backups.filter((b) => b.lineAt && istDayOf(b.lineAt) === today.day).length;
    // Night-time Google Drive videos fill the backups first; otherwise only spare clips go there.
    const backupFirst = !!d.jobs.find((j) => j.id === c.jobId)?.backupFirst;
    const spare = backups.length < p.backupMax && (backupFirst || (normal >= need && backupToday < p.backupPerDay));
    c.line = spare ? 'backup' : 'normal';
    c.lineAt = iso;
    c.status = 'ready';
    c.statusAt = iso;
    c.autoPending = false;
  }
}

/** Old clips leave the line (normal after 7 days, backups after 30). */
function expire(d: Db, now: number) {
  const iso = new Date(now).toISOString();
  for (const c of d.library) {
    if (!c.line || c.status !== 'ready') continue;
    const age = now - Date.parse(c.createdAt);
    if ((c.line === 'normal' && age > LINE_MAX_AGE) || (c.line === 'backup' && age > BACKUP_MAX_AGE)) {
      c.line = null; c.status = 'on_hold'; c.statusAt = iso;
    }
  }
}

function push(p: PostPlan, s: Omit<PlanSlot, 'at'>) {
  p.slots.unshift({ ...s, at: new Date().toISOString() });
  if (p.slots.length > 80) p.slots.length = 80;
}

/** Send one clip now. Returns null, or why it could not go. */
function send(d: Db, c: LibraryClip, kind: 'normal' | 'backup', key: string): string | null {
  const platforms = d.plan.platforms.length ? d.plan.platforms : d.studio.platforms;
  const at = scheduleClip(d, c, platforms, Date.now() + 30_000);
  if (!at) return c.song ? 'Pick Instagram or YouTube for this clip, and connect it in Settings.' : 'Connect YouTube or Instagram in Settings.';
  c.autoPosted = true;
  push(d.plan, { key, kind, libraryId: c.id, postClipId: c.postClipId, title: c.title, result: 'pending', note: null });
  return null;
}

/** Did the posts of earlier slots go out? A failed one asks for a backup. */
function follow(d: Db) {
  const p = d.plan;
  const iso = new Date().toISOString();
  for (const s of p.slots) {
    if (s.result !== 'pending' || !s.postClipId) continue;
    const posts = d.posts.filter((x) => x.clipId === s.postClipId);
    if (!posts.length) { s.result = 'failed'; s.note = 'The post was removed.'; continue; }
    const open = posts.some((x) => ['queued', 'working', 'waiting_file'].includes(x.status));
    if (open) continue;
    const done = posts.filter((x) => x.status === 'done');
    const bad = posts.filter((x) => x.status !== 'done');
    if (done.length) {
      s.result = 'posted';
      s.note = bad.length ? `Not on ${bad.map((x) => x.platform).join(', ')}: ${(bad[0].error || bad[0].status).slice(0, 120)}` : null;
      continue;
    }
    s.result = 'failed';
    s.note = (bad[0]?.error || bad[0]?.status || 'Failed').slice(0, 160);
    if (s.kind === 'normal' || s.kind === 'backup') p.needBackup = true;
    // Nothing went out: put the clip back once, so it is not lost.
    const c = s.libraryId ? d.library.find((x) => x.id === s.libraryId) : null;
    const tries = p.slots.filter((x) => x.libraryId === s.libraryId && x.result === 'failed').length;
    if (c && c.status === 'scheduled' && c.postClipId === s.postClipId && c.file) {
      c.postClipId = null; c.scheduledFor = null; c.statusAt = iso;
      if (tries < 2 && s.kind) { c.status = 'ready'; c.line = s.kind === 'backup' ? 'backup' : 'normal'; }
      else { c.status = 'approval'; c.line = null; }
    }
  }
}

type Mail = { subject: string; text: string } | null;

/** One step: runs every worker tick (20 s). */
export async function runPlan() {
  const db = await readDb();
  if (!db.plan.enabled) return;
  const mail = await updateDb((d): Mail => {
    const p = d.plan;
    const now = Date.now();
    const t = ist(new Date(now));
    expire(d, now);
    follow(d);
    assign(d, now);
    if (t.hour < p.startHour || t.hour > p.endHour) return null;
    // Clean Cuts weekend days: only episodes go out (gaming clips and songs wait for the weekdays)
    if (seriesDay(d, new Date(now))) return null;

    const key = `${t.day} ${hh(t.hour)}`;
    const newHour = p.lastSlot !== key && t.minute < 50;
    if (!newHour && !p.needBackup) return null;
    let why: string | null = null;

    if (newHour) {
      p.lastSlot = key;
      // Montages are kept for the evening (7–9 PM, when most people watch); clips go first in the day.
      const ready = lineOf(d, 'normal').filter((c) => postable(c).ok).sort(byLineOrder);
      const evening = t.hour >= 19;
      const next = ready.find((c) => (evening ? !!c.montage : !c.montage)) || ready[0];
      if (next) {
        const err = send(d, next, 'normal', key);
        if (!err) {
          if (p.mode !== 'normal') { p.mode = 'normal'; p.modeSince = new Date().toISOString(); }
          p.needBackup = false;
          return null;
        }
        why = err;
      } else {
        why = 'No new clips in the line (nothing uploaded, or the clipping failed).';
      }
    } else {
      why = 'A post failed.';
    }

    // Backup time: one every backupGapHours.
    const gapOk = !p.lastBackupAt || now - Date.parse(p.lastBackupAt) >= p.backupGapHours * 3600_000 - 5 * 60_000;
    if (!gapOk) {
      if (newHour) {
        const nextAt = new Date(Date.parse(p.lastBackupAt!) + p.backupGapHours * 3600_000);
        push(p, { key, kind: 'empty', libraryId: null, postClipId: null, title: null, result: 'none', note: `${why} Next backup ~${nextAt.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}.` });
      }
      return null;
    }
    const backup = lineOf(d, 'backup').filter((c) => postable(c).ok).sort((a, b) => b.viralScore - a.viralScore)[0];
    const entering = p.mode !== 'backup';
    if (!backup) {
      push(p, { key, kind: 'empty', libraryId: null, postClipId: null, title: null, result: 'none', note: `${why} No backups left.` });
      p.needBackup = false;
      if (p.mailedDay === t.day) return null;
      p.mailedDay = t.day;
      return {
        subject: 'Nova Clipping: nothing left to post today',
        text: `${why}\nThere are no backup clips left either, so nothing is going out.\n\nUpload a few links in the Studio to fill the line again.\n${APP_URL || ''}/studio\n`,
      };
    }
    const err = send(d, backup, 'backup', key);
    if (err) {
      push(p, { key, kind: 'empty', libraryId: null, postClipId: null, title: null, result: 'none', note: err });
      return null;
    }
    p.lastBackupAt = new Date().toISOString();
    p.needBackup = false;
    if (entering) { p.mode = 'backup'; p.modeSince = p.lastBackupAt; }
    if (!entering || p.mailedDay === t.day) return null;
    p.mailedDay = t.day;
    const left = lineOf(d, 'backup').length;
    return {
      subject: `Nova Clipping: posting backup clips (${left} left)`,
      text: [
        `${why}`,
        `So Nova is posting backup clips instead: one every ${p.backupGapHours} hours until new clips are ready.`,
        `Just posted: “${backup.title}”.`,
        `Backups left: ${left}.`,
        '',
        `Upload links in the Studio and the normal hourly posts start again by themselves.`,
        `${APP_URL || ''}/schedule`,
      ].join('\n'),
    };
  });
  if (mail) await sendMail(mail).catch((e) => console.error('[nova-plan] mail', e));
}

/** What the Schedule page shows. */
export function planView(d: Db) {
  const p = d.plan;
  const t = ist();
  const pick = (c: LibraryClip) => ({ id: c.id, title: c.title, score: c.viralScore, createdAt: c.createdAt, lineAt: c.lineAt || null, preview: !!c.preview, montage: !!c.montage });
  const normal = lineOf(d, 'normal').sort(byLineOrder);
  const hours: { hour: number; label: string; state: 'done' | 'now' | 'next'; slot: PlanSlot | null }[] = [];
  for (let h = p.startHour; h <= p.endHour; h++) {
    const key = `${t.day} ${hh(h)}`;
    const slot = p.slots.find((s) => s.key === key) || null;
    hours.push({ hour: h, label: hourLabel(h), state: h < t.hour ? 'done' : h === t.hour ? 'now' : 'next', slot });
  }
  return {
    settings: {
      enabled: p.enabled, platforms: p.platforms, startHour: p.startHour, endHour: p.endHour, backupMax: p.backupMax,
      backupPerDay: p.backupPerDay, backupGapHours: p.backupGapHours, minScore: p.minScore,
    },
    mode: p.mode,
    modeSince: p.modeSince,
    lastBackupAt: p.lastBackupAt,
    today: t.day,
    hours,
    extra: p.slots.filter((s) => s.key.startsWith(t.day) && !hours.some((h) => h.slot === s)).slice(0, 12),
    normal: normal.map(pick),
    backup: lineOf(d, 'backup').sort((a, b) => b.viralScore - a.viralScore).map(pick),
    waiting: d.library.filter((c) => !c.line && ['confirm', 'approval'].includes(c.status) && c.file).length,
    recent: p.slots.slice(0, 20),
    connected: { youtube: d.connections.youtube?.connected ?? false, instagram: d.connections.instagram?.connected ?? false },
  };
}
