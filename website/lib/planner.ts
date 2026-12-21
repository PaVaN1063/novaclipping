// The daily posting plan (India time).
//
// One post a day per platform by default (postsPerDay, up to 4), at the best times for
// Indian viewers (lib/song-times.ts: 7:30 PM first, then 9 PM, 1 PM, 10:30 PM). Each post
// is the best ready video of the day's kind:
//   • story days (Mon / Wed / Fri by default): an animated story episode,
//   • the other days: montages and lyric clips taking turns,
// and when the day's kind has nothing ready, whatever else is ready goes out instead.
// "Ready" = you approved it, or it passed the auto-post rules and the safety check.
// Single Studio clips are not posted any more (they are montage material).
import { postable } from './safety';
import { scheduleClip } from './studio-engine';
import { PLAN_TIMES } from './song-times';
import { readDb, updateDb, type Db, type LibraryClip, type PlanSlot, type PostPlan } from './store';

const DAY = 86_400_000;
const MAX_AGE = 30 * DAY; // ready videos older than this leave the plan
const IST = 5.5 * 3_600_000;

/** India date + hour + minute. */
export function ist(d = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) };
}
export const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;

export type Kind = 'story' | 'montage' | 'song';
export const kindOf = (c: LibraryClip): Kind | null => (c.story ? 'story' : c.montage ? 'montage' : c.song ? 'song' : null);
const KIND_LABEL: Record<Kind, string> = { story: 'Story', montage: 'Montage', song: 'Song' };

const perDay = (p: PostPlan) => Math.max(1, Math.min(4, p.postsPerDay || 1));
const storyDays = (p: PostPlan) => (p.storyDays?.length ? p.storyDays : [1, 3, 5]);

/** Today's post times (ms), earliest first: the best postsPerDay of PLAN_TIMES. */
export function dayTimes(p: PostPlan, day: string): { at: number; label: string }[] {
  const midnight = Date.parse(`${day}T00:00:00Z`) - IST;
  return PLAN_TIMES.slice(0, perDay(p))
    .map((t) => ({ at: midnight + (t.h * 60 + t.m) * 60_000, label: t.label }))
    .sort((a, b) => a.at - b.at);
}
const slotKey = (day: string, label: string) => `${day} ${label}`;

/** Which kinds go first on this day. */
export function kindsFor(p: PostPlan, day: string): Kind[] {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  if (storyDays(p).includes(dow)) return ['story', 'montage', 'song'];
  const n = Math.floor(Date.parse(`${day}T12:00:00Z`) / DAY);
  return n % 2 ? ['song', 'montage', 'story'] : ['montage', 'song', 'story'];
}

/** The other version of the same song part was posted (or is going out) less than 2 days ago. */
function twinTooClose(d: Db, c: LibraryClip, now: number) {
  if (!c.song) return false;
  return d.library.some((x) => x.id !== c.id && x.song?.songId === c.song!.songId && x.song.part === c.song!.part &&
    ((x.status === 'scheduled' && x.scheduledFor && Math.abs(Date.parse(x.scheduledFor) - now) < 2 * DAY) ||
     (x.status === 'posted' && x.postedAt && now - Date.parse(x.postedAt) < 2 * DAY)));
}

/** Videos ready to go out, best first. */
export function readyQueue(d: Db, now = Date.now()) {
  return d.library
    .filter((c) => !!kindOf(c) && c.status === 'ready' && !!c.file && now - Date.parse(c.createdAt) < MAX_AGE && postable(c).ok && !twinTooClose(d, c, now))
    .sort((a, b) => b.viralScore - a.viralScore || a.createdAt.localeCompare(b.createdAt));
}

function pick(d: Db, day: string, now: number): LibraryClip | null {
  const q = readyQueue(d, now);
  for (const k of kindsFor(d.plan, day)) {
    const c = q.find((x) => kindOf(x) === k);
    if (c) return c;
  }
  return null;
}

function push(p: PostPlan, s: Omit<PlanSlot, 'at'>) {
  p.slots.unshift({ ...s, at: new Date().toISOString() });
  if (p.slots.length > 80) p.slots.length = 80;
}

/** Did the earlier posts go out? A post that failed on every platform puts the video back once. */
function follow(d: Db) {
  const iso = new Date().toISOString();
  for (const s of d.plan.slots) {
    if (s.result !== 'pending' || !s.postClipId) continue;
    const posts = d.posts.filter((x) => x.clipId === s.postClipId);
    if (!posts.length) { s.result = 'failed'; s.note = 'The post was removed.'; continue; }
    if (posts.some((x) => ['queued', 'working', 'waiting_file'].includes(x.status))) continue;
    const done = posts.filter((x) => x.status === 'done');
    const bad = posts.filter((x) => x.status !== 'done');
    if (done.length) {
      s.result = 'posted';
      s.note = bad.length ? `Not on ${bad.map((x) => x.platform).join(', ')}: ${(bad[0].error || bad[0].status).slice(0, 120)}` : null;
      continue;
    }
    s.result = 'failed';
    s.note = (bad[0]?.error || bad[0]?.status || 'Failed').slice(0, 160);
    const c = s.libraryId ? d.library.find((x) => x.id === s.libraryId) : null;
    const tries = d.plan.slots.filter((x) => x.libraryId === s.libraryId && x.result === 'failed').length;
    if (c && c.status === 'scheduled' && c.postClipId === s.postClipId && c.file) {
      c.postClipId = null; c.scheduledFor = null; c.statusAt = iso;
      c.status = tries < 2 ? 'ready' : 'approval';
    }
  }
}

/** One step: runs every worker tick (20 s). */
export async function runPlan() {
  const db = await readDb();
  if (!db.plan.enabled) return;
  await updateDb((d) => {
    const p = d.plan;
    const now = Date.now();
    follow(d);
    // old leftovers of the hourly plan
    for (const c of d.library) if (c.line) c.line = null;
    const today = ist(new Date(now)).day;
    for (const t of dayTimes(p, today)) {
      if (now < t.at - 60_000 || now > t.at + 3 * 3_600_000) continue; // its time came (missed by >3 h: skip it)
      const key = slotKey(today, t.label);
      if (p.slots.some((s) => s.key === key)) continue;
      const c = pick(d, today, now);
      if (!c) {
        push(p, { key, kind: 'empty', libraryId: null, postClipId: null, title: null, result: 'none', note: 'Nothing ready — approve a story, montage or song clip.' });
        continue;
      }
      const platforms = p.platforms.length ? p.platforms : d.studio.platforms;
      const at = scheduleClip(d, c, platforms, now + 30_000);
      if (!at) {
        push(p, { key, kind: kindOf(c)!, libraryId: c.id, postClipId: null, title: c.title, result: 'none', note: 'Connect YouTube or Instagram in Settings.' });
        continue;
      }
      c.autoPosted = true;
      push(p, { key, kind: kindOf(c)!, libraryId: c.id, postClipId: c.postClipId, title: c.title, result: 'pending', note: null });
    }
  });
}

/** When the next plan post goes out, and what it will be (Songs / Schedule pages). */
export function nextPost(d: Db, now = Date.now()) {
  for (let i = 0; i < 3; i++) {
    const day = ist(new Date(now + i * DAY)).day;
    for (const t of dayTimes(d.plan, day)) {
      if (t.at < now - 60_000) continue;
      if (d.plan.slots.some((s) => s.key === slotKey(day, t.label))) continue;
      return { at: new Date(t.at).toISOString(), label: t.label, kinds: kindsFor(d.plan, day) };
    }
  }
  return null;
}

/** What the Schedule page shows. */
export function planView(d: Db) {
  const p = d.plan;
  const now = Date.now();
  const today = ist(new Date(now)).day;
  const card = (c: LibraryClip) => ({ id: c.id, title: c.title, score: c.viralScore, kind: kindOf(c), createdAt: c.createdAt, preview: !!c.preview });
  const week = Array.from({ length: 7 }, (_, i) => {
    const day = ist(new Date(now + i * DAY)).day;
    return {
      day,
      label: new Date(`${day}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }),
      first: KIND_LABEL[kindsFor(p, day)[0]],
      times: dayTimes(p, day).map((t) => {
        const slot = p.slots.find((s) => s.key === slotKey(day, t.label)) || null;
        return { label: t.label, at: new Date(t.at).toISOString(), slot };
      }),
    };
  });
  const q = readyQueue(d, now);
  return {
    settings: { enabled: p.enabled, platforms: p.platforms, postsPerDay: perDay(p), storyDays: storyDays(p) },
    times: PLAN_TIMES.map((t) => t.label),
    today,
    next: nextPost(d, now),
    week,
    ready: { story: q.filter((c) => c.story).map(card), montage: q.filter((c) => c.montage).map(card), song: q.filter((c) => c.song).map(card) },
    waiting: d.library.filter((c) => !!kindOf(c) && ['confirm', 'approval'].includes(c.status) && c.file).length,
    recent: p.slots.slice(0, 20),
    connected: { youtube: d.connections.youtube?.connected ?? false, instagram: d.connections.instagram?.connected ?? false },
  };
}
