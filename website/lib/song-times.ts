// Songs page: lyric clips post themselves at the best times for an Indian audience.
//
// From 2026 posting-time research for Reels and Shorts in India: evenings (about 7–10 PM IST)
// get the most reach, early afternoon (1–4 PM) is the next best. So lyric clips go out at:
//   1:00 PM · 7:30 PM · 9:00 PM · 10:30 PM (India time), one song clip per time, every day.
// A clip you approved (or one auto-post lets through) takes the next free time.
import type { Db } from './store';

export const SONG_TIMES = [
  { h: 13, m: 0, label: '1:00 PM' },
  { h: 19, m: 30, label: '7:30 PM' },
  { h: 21, m: 0, label: '9:00 PM' },
  { h: 22, m: 30, label: '10:30 PM' },
];
const IST = 5.5 * 3_600_000;
const NEAR = 25 * 60_000; // another song post this close takes the time
const LEAD = 10 * 60_000; // at least 10 minutes from now

/** Times already taken by song clips (scheduled or posting). */
function taken(d: Db): number[] {
  const out: number[] = [];
  for (const c of d.library) if (c.song && c.status === 'scheduled' && c.scheduledFor) out.push(Date.parse(c.scheduledFor));
  return out;
}

/** The next free best time for a lyric clip (ms). `skip` = times picked earlier in the same pass. */
export function nextSongTime(d: Db, skip: number[] = [], from = Date.now()): number {
  const busy = [...taken(d), ...skip];
  const istNow = new Date(from + IST);
  const day0 = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()); // IST midnight, as if UTC
  for (let day = 0; day < 60; day++) {
    for (const t of SONG_TIMES) {
      const at = day0 + day * 86_400_000 + (t.h * 60 + t.m) * 60_000 - IST;
      if (at < from + LEAD) continue;
      if (busy.some((b) => Math.abs(b - at) < NEAR)) continue;
      return at;
    }
  }
  return from + LEAD;
}
