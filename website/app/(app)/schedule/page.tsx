import Link from 'next/link';
import { IconChevron } from '@/components/Icons';
import PlatformIcon from '@/components/PlatformIcon';
import PostingPlan from '@/components/PostingPlan';
import { fmtTime, istDayKey } from '@/lib/format';
import { platformName, postLabel } from '@/lib/status';
import { readDb, type Post } from '@/lib/store';

export const dynamic = 'force-dynamic';

type View = 'day' | 'week' | 'month';
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** One video on one day: its posts on each platform grouped together. */
type Item = { key: string; at: string; title: string; libraryId: string | null; posts: Post[] };

const dayMs = (key: string) => Date.parse(`${key}T00:00:00Z`);
const keyOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const todayKey = () => istDayKey(Date.now());
function mondayOf(key: string) {
  const d = new Date(dayMs(key));
  return keyOf(dayMs(key) - ((d.getUTCDay() + 6) % 7) * 86400_000);
}
const label = (key: string, o: Intl.DateTimeFormatOptions) => new Date(dayMs(key)).toLocaleString('en-IN', { timeZone: 'UTC', ...o });

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ view?: string; at?: string }> }) {
  const sp = await searchParams;
  const view: View = sp.view === 'day' || sp.view === 'month' ? sp.view : 'week';
  const today = todayKey();
  const at = /^\d{4}-\d{2}-\d{2}$/.test(sp.at || '') ? sp.at! : today;

  // the days this view shows, and where the arrows go
  let days: string[];
  let prev: string, next: string, heading: string;
  if (view === 'day') {
    days = [at];
    prev = keyOf(dayMs(at) - 86400_000); next = keyOf(dayMs(at) + 86400_000);
    heading = label(at, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  } else if (view === 'week') {
    const mon = mondayOf(at);
    days = Array.from({ length: 7 }, (_, i) => keyOf(dayMs(mon) + i * 86400_000));
    prev = keyOf(dayMs(mon) - 7 * 86400_000); next = keyOf(dayMs(mon) + 7 * 86400_000);
    heading = `${label(days[0], { day: 'numeric', month: 'short' })} – ${label(days[6], { day: 'numeric', month: 'short', year: 'numeric' })}`;
  } else {
    const first = `${at.slice(0, 7)}-01`;
    const start = mondayOf(first);
    days = Array.from({ length: 42 }, (_, i) => keyOf(dayMs(start) + i * 86400_000));
    const d = new Date(dayMs(first));
    prev = keyOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)); next = keyOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
    heading = label(first, { month: 'long', year: 'numeric' });
  }

  const db = await readDb();
  const clipById = new Map(db.clips.map((c) => [c.id, c]));
  const libByPostClip = new Map(db.library.filter((c) => c.postClipId).map((c) => [c.postClipId!, c.id]));
  const wanted = new Set(days);
  const byDay = new Map<string, Item[]>();
  for (const p of db.posts) {
    if (!p.publishAt) continue;
    const k = istDayKey(p.publishAt);
    if (!wanted.has(k)) continue;
    const list = byDay.get(k) || [];
    let item = list.find((x) => x.key === p.clipId);
    if (!item) {
      item = { key: p.clipId, at: p.publishAt, title: clipById.get(p.clipId)?.title ?? 'Clip', libraryId: libByPostClip.get(p.clipId) || null, posts: [] };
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
  const total = days.reduce((n, d) => n + (byDay.get(d)?.length || 0), 0);
  const drafts = db.posts.filter((p) => p.mode === 'draft').length;
  const href = (v: View, a: string) => `/schedule?view=${v}&at=${a}`;

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display">Schedule</h1>
          <p className="muted">{heading} · times in IST · {total} {total === 1 ? 'video' : 'videos'}</p>
        </div>
        <div className="sch-controls">
          <div className="sg-when" role="tablist" aria-label="View">
            {(['day', 'week', 'month'] as View[]).map((v) => (
              <Link key={v} href={href(v, at)} role="tab" aria-selected={view === v} className={`sch-tab${view === v ? ' on' : ''}`}>{v[0].toUpperCase() + v.slice(1)}</Link>
            ))}
          </div>
          <div className="sch-nav">
            <Link href={href(view, prev)} className="icon-btn" aria-label="Previous"><IconChevron dir="left" /></Link>
            <Link href={href(view, today)} className="btn btn-ghost" style={{ fontSize: 14, minHeight: 38 }}>Today</Link>
            <Link href={href(view, next)} className="icon-btn" aria-label="Next"><IconChevron /></Link>
          </div>
        </div>
      </div>

      <PostingPlan />

      {view === 'day' ? (
        <section className="card sch-day">
          {(byDay.get(at) || []).length ? (byDay.get(at) || []).map((it) => (
            <Tile key={it.key} it={it} detailed />
          )) : <div className="empty"><p>Nothing scheduled on this day.</p></div>}
        </section>
      ) : view === 'week' ? (
        <div className="week">
          <div className="week-grid">
            {days.map((d, i) => (
              <div className="day" key={d}>
                <Link href={href('day', d)} className={`day-head${d === today ? ' today' : ''}`}>
                  <span className="muted" style={{ fontSize: 13 }}>{DOW[i]}</span>
                  <span className="day-num">{Number(d.slice(8))}</span>
                  {byDay.get(d)?.length ? <span className="sch-count">{byDay.get(d)!.length}</span> : null}
                </Link>
                <div className="day-posts">
                  {(byDay.get(d) || []).map((it) => <Tile key={it.key} it={it} />)}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="week">
          <div className="sch-month">
            {DOW.map((d) => <div key={d} className="sch-dow">{d}</div>)}
            {days.map((d) => {
              const list = byDay.get(d) || [];
              const other = d.slice(0, 7) !== at.slice(0, 7);
              return (
                <div key={d} className={`sch-cell${other ? ' other' : ''}${d === today ? ' today' : ''}`}>
                  <Link href={href('day', d)} className="sch-cell-head">
                    <span>{Number(d.slice(8))}</span>
                    {list.length ? <span className="sch-count">{list.length}</span> : null}
                  </Link>
                  {list.slice(0, 3).map((it) => <Tile key={it.key} it={it} mini />)}
                  {list.length > 3 ? <Link href={href('day', d)} className="hint sch-more">+{list.length - 3} more</Link> : null}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, fontSize: 13 }} className="muted">
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span className="sch-ico yt"><PlatformIcon id="youtube" size={14} /></span>YouTube</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span className="sch-ico ig"><PlatformIcon id="instagram" size={14} /></span>Instagram</span>
        <span>Click a video to open it in the Library.</span>
        {drafts ? <span>{drafts} draft {drafts === 1 ? 'post has' : 'posts have'} no time, so they aren’t shown here.</span> : null}
      </div>
    </>
  );
}

/** A video in the schedule: time, one icon per platform it goes to, the title. Opens it in the Library. */
function Tile({ it, detailed, mini }: { it: Item; detailed?: boolean; mini?: boolean }) {
  const states = it.posts.map((p) => ({ p, l: postLabel(p) }));
  const failed = states.some((x) => x.p.status === 'failed');
  const tip = states.map((x) => `${platformName[x.p.platform]}: ${x.l.text}${x.p.error ? ` — ${x.p.error}` : ''}`).join('\n');
  const body = (
    <>
      <span className="sch-top">
        <span className="sch-time">{fmtTime(it.at)}</span>
        <span className="sch-icons">
          {it.posts.map((p) => (
            <span key={p.id} className={`sch-ico ${p.platform === 'youtube' ? 'yt' : p.platform === 'instagram' ? 'ig' : ''}${p.status === 'failed' ? ' bad' : p.status === 'done' ? ' done' : ''}`}>
              <PlatformIcon id={p.platform} size={mini ? 12 : 14} />
            </span>
          ))}
        </span>
      </span>
      <span className="sch-title">{it.title}</span>
      {detailed ? (
        <span className="sch-states">
          {states.map((x) => <span key={x.p.id} className={`chip ${x.p.status === 'failed' ? 'chip-danger' : x.p.status === 'done' ? 'chip-ok' : ''}`}>{platformName[x.p.platform]} · {x.l.text}</span>)}
          {states.find((x) => x.p.error) ? <span className="hint" style={{ color: 'var(--danger)' }}>{states.find((x) => x.p.error)!.p.error}</span> : null}
        </span>
      ) : null}
    </>
  );
  const cls = `sch-tile${detailed ? ' big' : ''}${mini ? ' mini' : ''}${failed ? ' failed' : ''}`;
  return it.libraryId
    ? <Link href={`/library?clip=${it.libraryId}`} className={cls} title={tip}>{body}</Link>
    : <div className={cls} title={tip}>{body}</div>;
}
