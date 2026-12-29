import Link from 'next/link';
import { IconChevron } from '@/components/Icons';
import { Fold, Folds } from '@/components/Accordion';
import { RetryButton } from '@/components/BatchActions';
import ClipPic, { ClipPics } from '@/components/ClipPic';
import PlatformIcon from '@/components/PlatformIcon';
import PostingPlan from '@/components/PostingPlan';
import { isFailed, isOut, itemsByDay, type DayItem } from '@/lib/day-items';
import { fmtTime, fmtWhen, istDayKey } from '@/lib/format';
import { platformName, postLabel } from '@/lib/status';
import { readDb } from '@/lib/store';

export const dynamic = 'force-dynamic';

type View = 'day' | 'week' | 'month';
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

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
  const byDay = itemsByDay(db, days);
  const inView = days.filter((d) => view !== 'month' || d.slice(0, 7) === at.slice(0, 7)).flatMap((d) => byDay.get(d) || []);
  const failed = inView.filter(isFailed);
  const toGo = inView.filter((it) => !isOut(it) && !isFailed(it)).length;
  const draftIds = Array.from(new Set(db.posts.filter((p) => p.mode === 'draft').map((p) => p.clipId)));
  const drafts = draftIds.map((id) => ({ id, title: db.clips.find((c) => c.id === id)?.title ?? 'Clip', lib: db.library.find((c) => c.postClipId === id)?.id ?? null, batch: db.clips.find((c) => c.id === id)?.batchId }));
  const span = view === 'day' ? (at === today ? 'today' : 'on this day') : view === 'week' ? (days.includes(today) ? 'this week' : 'in this week') : 'this month';
  const href = (v: View, a: string) => `/schedule?view=${v}&at=${a}`;
  const pics = [...inView.map((it) => it.libraryId), ...(view === 'month' ? [] : drafts.map((d) => d.lib))].filter((v): v is string => !!v);

  return (
    <ClipPics ids={pics}>
      <header className="page-head">
        <div>
          <p className="muted">{heading}, India time</p>
          <h1>{toGo ? `${toGo} ${toGo === 1 ? 'post' : 'posts'} to go ${span}` : inView.length ? `All posts are out ${span}`.replace('All posts are out', failed.length ? 'Nothing left to post' : 'All posts are out') : `Nothing planned ${span}`}</h1>
        </div>
        <div className="row wrap">
          <nav className="tabs" aria-label="View">
            {(['day', 'week', 'month'] as View[]).map((v) => <Link key={v} href={href(v, at)} aria-current={view === v ? 'page' : undefined}>{v[0].toUpperCase() + v.slice(1)}</Link>)}
          </nav>
          <span className="row" style={{ gap: 8 }}>
            <Link href={href(view, prev)} className="icon-btn" aria-label="Previous"><IconChevron dir="left" /></Link>
            <Link href={href(view, today)} className="btn btn-ghost">Today</Link>
            <Link href={href(view, next)} className="icon-btn" aria-label="Next"><IconChevron /></Link>
          </span>
        </div>
      </header>

      {view === 'day' ? (
        <section className="card">
          {(byDay.get(at) || []).length ? <div>{(byDay.get(at) || []).map((it) => <DayRow key={it.key} it={it} />)}</div> : <div className="empty"><p>Nothing is planned for this day. Pick a time for a clip on its card in Clips.</p><Link href="/studio" className="btn btn-ghost">Open Clips</Link></div>}
        </section>
      ) : view === 'week' ? (
        <section className="card week">
          <div className="week-grid">
            {days.map((d, i) => (
              <div className={`day${d === today ? ' today' : ''}${byDay.get(d)?.length ? '' : ' none'}`} key={d}>
                <Link href={href('day', d)} className="day-head"><span>{DOW[i]}</span><b>{Number(d.slice(8))}</b></Link>
                {(byDay.get(d) || []).map((it) => <Tile key={it.key} it={it} />)}
                {!byDay.get(d)?.length ? <span className="hint day-none">No posts</span> : null}
              </div>
            ))}
          </div>
        </section>
      ) : (
        <section className="card week">
          <div className="sch-month">
            {DOW.map((d) => <div key={d} className="sch-dow">{d}</div>)}
            {days.map((d) => {
              const list = byDay.get(d) || [];
              return (
                <Link key={d} href={href('day', d)} className={`sch-cell${d.slice(0, 7) !== at.slice(0, 7) ? ' other' : ''}${d === today ? ' today' : ''}`} aria-label={`${label(d, { day: 'numeric', month: 'long' })}, ${list.length} posts`}>
                  <b>{Number(d.slice(8))}</b>
                  {list.slice(0, 3).map((it) => <span key={it.key} className={`sch-line${isFailed(it) ? ' bad' : isOut(it) ? ' out' : ''}`}><span className="num">{fmtTime(it.at)}</span> {it.title}</span>)}
                  {list.length > 3 ? <span className="hint">{list.length - 3} more</span> : null}
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <Folds label="More about posting">
        <PostingPlan />
        <Fold id="sch-drafts" title="Without a time" meta={drafts.length ? `${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'}` : 'No drafts'}>
          {drafts.length ? (
            <div>
              {drafts.slice(0, 12).map((d) => (
                <div key={d.id} className="line">
                  <ClipPic id={d.lib} className="tiny" />
                  <span className="grow">{d.title}</span>
                  <Link href={d.batch ? `/batches/${d.batch}` : '/library'} className="btn btn-ghost">Open</Link>
                </div>
              ))}
            </div>
          ) : <p className="muted">Posts saved as drafts have no time, so they are listed here.</p>}
        </Fold>
        <Fold id="sch-failed" title="Did not go out" meta={failed.length ? <span style={{ color: 'var(--warn)' }}>{failed.length} failed {span}</span> : `Nothing failed ${span}`}>
          {failed.length ? <div>{failed.map((it) => <DayRow key={it.key} it={it} />)}</div> : <p className="muted">If a post fails, it shows here with the reason.</p>}
        </Fold>
      </Folds>
    </ClipPics>
  );
}

/** The small platform marks on a post: green tick look when it is out, red ring when it failed. */
function Marks({ it }: { it: DayItem }) {
  return (
    <span className="sch-icons">
      {it.posts.map((p) => (
        <span key={p.id} className={`sch-ico ${p.platform === 'youtube' ? 'yt' : p.platform === 'instagram' ? 'ig' : ''}${p.status === 'failed' ? ' bad' : p.status === 'done' ? ' done' : ''}`} title={`${platformName[p.platform]}: ${postLabel(p).text}${p.error ? `, ${p.error}` : ''}`}>
          <PlatformIcon id={p.platform} size={14} />
        </span>
      ))}
    </span>
  );
}

function Tile({ it }: { it: DayItem }) {
  const cls = `sch-tile${isFailed(it) ? ' failed' : isOut(it) ? ' out' : ''}`;
  const body = (
    <>
      <ClipPic id={it.libraryId} />
      <span className="sch-top"><b className="num">{fmtTime(it.at)}</b><Marks it={it} /></span>
      <span className="sch-title">{it.title}</span>
    </>
  );
  return it.href ? <Link href={it.href} className={cls}>{body}</Link> : <div className={cls}>{body}</div>;
}

function DayRow({ it }: { it: DayItem }) {
  const err = it.posts.find((p) => p.error);
  const batch = it.posts[0]?.batchId;
  return (
    <div className="line">
      <ClipPic id={it.libraryId} className="small" />
      <div className="grow col" style={{ gap: 6 }}>
        <span className="hint num">{fmtWhen(it.at)}</span>
        <span style={{ fontWeight: 550 }}>{it.title}</span>
        <span className="row wrap" style={{ gap: 6 }}>{it.posts.map((p) => <span key={p.id} className={`chip ${p.status === 'failed' ? 'chip-danger' : p.status === 'done' ? 'chip-ok' : ''}`}>{platformName[p.platform]}: {postLabel(p).text}</span>)}</span>
        {err ? <span className="hint" style={{ color: 'var(--warn)' }}>{err.error}{isFailed(it) && !it.hasFile ? ' Its video is no longer on the server.' : ''}</span> : null}
      </div>
      {isFailed(it) && it.hasFile && batch ? <RetryButton id={batch} clip={it.key} label="Try again" /> : null}
      <Link href={isFailed(it) && batch ? `/batches/${batch}` : it.href || `/batches/${batch}`} className="btn btn-ghost">{isFailed(it) ? 'Details' : 'Open'}</Link>
    </div>
  );
}
