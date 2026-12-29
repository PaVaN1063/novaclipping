import { istDayKey } from './format';
import type { Db, Post } from './store';

/** One video on one day: its posts on each platform grouped together. */
export type DayItem = { key: string; at: string; title: string; libraryId: string | null; href: string | null; duration: number | null; hasFile: boolean; posts: Post[] };

/** The posts that have a time on the given days ("2026-12-29", India time), grouped by day and video, in time order. */
export function itemsByDay(db: Db, days: string[]): Map<string, DayItem[]> {
  const clipById = new Map(db.clips.map((c) => [c.id, c]));
  const lib = new Map(db.library.filter((c) => c.postClipId).map((c) => [c.postClipId!, c]));
  const wanted = new Set(days);
  const byDay = new Map<string, DayItem[]>();
  for (const p of db.posts) {
    if (!p.publishAt) continue;
    const k = istDayKey(p.publishAt);
    if (!wanted.has(k)) continue;
    const list = byDay.get(k) || [];
    let item = list.find((x) => x.key === p.clipId);
    if (!item) {
      const c = lib.get(p.clipId);
      item = { key: p.clipId, at: p.publishAt, title: clipById.get(p.clipId)?.title ?? 'Clip', libraryId: c?.id ?? null, href: c ? `${c.song ? '/songs' : '/studio'}?clip=${c.id}` : null, duration: c?.duration ?? null, hasFile: !!c?.file, posts: [] };
      list.push(item);
    }
    item.posts.push(p);
    if (p.publishAt < item.at) item.at = p.publishAt;
    byDay.set(k, list);
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => a.at.localeCompare(b.at));
    for (const it of list) it.posts.sort((a, b) => a.platform.localeCompare(b.platform));
  }
  return byDay;
}

export const isOut = (it: DayItem) => it.posts.length > 0 && it.posts.every((p) => p.status === 'done');
export const isFailed = (it: DayItem) => it.posts.some((p) => p.status === 'failed');
