import Link from 'next/link';
import { Fold, Folds } from '@/components/Accordion';
import ClipPic, { ClipPics } from '@/components/ClipPic';
import DeleteBatchButton from '@/components/DeleteBatchButton';
import DriveStatus from '@/components/DriveStatus';
import HomeAsks, { type AskClip } from '@/components/HomeAsks';
import InsightsPanel from '@/components/InsightsPanel';
import { isFailed, isOut, itemsByDay, type DayItem } from '@/lib/day-items';
import { fmtDate, fmtTime, istDayKey } from '@/lib/format';
import { batchSummary, platformName } from '@/lib/status';
import { readDb, type LibraryClip } from '@/lib/store';

export const dynamic = 'force-dynamic';

function greeting() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(new Date()));
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

/** Why Nova asks about this clip, in one line. */
function why(c: LibraryClip) {
  const s = c.safety;
  if (s?.verdict && s.verdict !== 'pass' && s.reasons.length) return s.reasons[0];
  if (c.status === 'confirm') return `Scored ${c.viralScore}. Good, but not sure enough to post alone.`;
  return `Scored ${c.viralScore}. It needs your OK before it can go out.`;
}

/** Where each of today's posts sits on the line (in %), kept apart, and where "now" is between them. */
function layoutDay(items: DayItem[], now: number) {
  const hour = (t: number) => { const [h, m] = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(new Date(t)).split(':').map(Number); return h + m / 60; };
  const at = (h: number) => 3 + (Math.min(23.5, Math.max(7, h)) - 7) / 16.5 * 88;
  const gap = Math.min(13, 88 / Math.max(1, items.length - 1));
  const x = items.map((it) => at(hour(Date.parse(it.at))));
  for (let i = 1; i < x.length; i++) x[i] = Math.max(x[i], x[i - 1] + gap);
  for (let i = x.length - 1; i >= 0; i--) x[i] = Math.min(x[i], i === x.length - 1 ? 91 : x[i + 1] - gap);
  const next = items.findIndex((it) => Date.parse(it.at) > now);
  const mid = (i: number) => x[i] + 3;
  const free = at(hour(now)) + 3;
  const nowX = !items.length ? free : next === 0 ? Math.min(free, x[0] - 2) : next < 0 ? Math.max(free, mid(x.length - 1) + 5) : Math.min(Math.max(free, mid(next - 1) + 4.5), x[next] - 1.5);
  return { x, nowX: Math.min(98, Math.max(1, nowX)) };
}

export default async function Home() {
  const db = await readDb();
  const now = Date.now();
  const today = itemsByDay(db, [istDayKey(now)]).get(istDayKey(now)) || [];
  const line = today.slice(0, 8);
  const { x, nowX } = layoutDay(line, now);
  const out = today.filter(isOut).length;
  const failed = today.filter(isFailed).length;
  const toGo = today.length - out - failed;

  // Single clips are only material for montages, so they never wait for an answer.
  const needs = db.library
    .filter((c) => (c.status === 'confirm' || c.status === 'approval') && (c.montage || c.story || c.song))
    .sort((a, b) => (a.status === b.status ? b.viralScore - a.viralScore : a.status === 'confirm' ? -1 : 1));
  const asks: AskClip[] = needs.slice(0, 3).map((c) => ({ id: c.id, title: c.title, score: c.viralScore, duration: c.duration, status: c.status as AskClip['status'], why: why(c), song: !!c.song }));

  const running = db.jobs.filter((j) => j.status === 'sending' || j.status === 'clipping');
  const waiting = db.jobs.filter((j) => j.status === 'waiting');
  const bad = db.jobs.filter((j) => j.status === 'failed');
  const name = (j: (typeof db.jobs)[number]) => j.sourceTitle || (j.source.kind === 'url' ? j.source.url : j.source.fileName);
  const batches = [...db.batches].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 10);
  const { youtube, instagram } = db.connections;
  const off = [!youtube.connected && 'YouTube', !instagram.connected && 'Instagram'].filter(Boolean);

  return (
    <ClipPics ids={[...line.map((t) => t.libraryId), ...asks.map((a) => a.id)].filter((v): v is string => !!v)}>
      <header className="page-head">
        <div>
          <p className="muted">{greeting()}, Pavan</p>
          <h1>{needs.length ? `${needs.length} ${needs.length === 1 ? 'clip is' : 'clips are'} waiting for you` : 'Nothing is waiting for you'}</h1>
        </div>
        <Link href="/studio" className="btn btn-primary">Create something new</Link>
      </header>

      <section className="card today-card" aria-label="Today">
        <div className="row wrap" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ fontSize: 22 }}>Today</h2>
          <p className="hint">{today.length ? [out ? `${out} posted` : '', toGo ? `${toGo} to go` : '', failed ? `${failed} failed` : ''].filter(Boolean).join(', ') : ''}</p>
        </div>
        {line.length ? (
          <div className="today-line">
            <span className="today-track" /><span className="today-track past" style={{ width: `${nowX}%` }} />
            {line.map((t, i) => (
              <Link key={t.key} href={`/schedule?view=day&at=${istDayKey(now)}`} className={`today-post${isOut(t) ? ' out' : ''}${isFailed(t) ? ' bad' : ''}`} style={{ left: `${x[i]}%` }}
                aria-label={`${t.title}, ${isOut(t) ? 'posted' : isFailed(t) ? 'failed' : 'goes out'} at ${fmtTime(t.at)}`}>
                <ClipPic id={t.libraryId} />
                <span className="today-time">{fmtTime(t.at).replace(/\s?[ap]m$/i, '')}</span>
              </Link>
            ))}
            <span className="today-now" style={{ left: `${nowX}%` }}><b>Now {fmtTime(new Date(now).toISOString()).toUpperCase()}</b></span>
          </div>
        ) : (
          <div className="empty"><p>Nothing goes out today. Approve a clip, or pick a time for one in the schedule.</p><Link href="/schedule" className="btn btn-ghost">Open the schedule</Link></div>
        )}
      </section>

      <HomeAsks clips={asks} more={needs.length - asks.length} />

      <Folds label="More details">
        <Fold id="home-work" title="Working on now" meta={running.length ? `${running.length} ${running.length === 1 ? 'video' : 'videos'}, ${running[0].progress}% done` : bad.length ? `Nothing running, ${bad.length} failed` : 'Nothing running'}>
          {running.length || waiting.length || bad.length ? (
            <div>
              {running.map((j) => (
                <div key={j.id} className="line">
                  <div className="col grow" style={{ gap: 8 }}>
                    <span className="row" style={{ justifyContent: 'space-between' }}><span className="truncate">{name(j)}</span><span className="num">{j.progress}%</span></span>
                    <span className="progress" style={{ flex: 'none' }}><span style={{ width: `${j.progress}%` }} /></span>
                    <span className="hint">{j.stage || 'Working'}</span>
                  </div>
                </div>
              ))}
              {waiting.slice(0, 5).map((j) => <div key={j.id} className="line"><span className="truncate grow">{name(j)}</span><span className="hint">{j.paused ? 'Paused' : 'Waiting for its turn'}</span></div>)}
              {bad.slice(0, 3).map((j) => <div key={j.id} className="line"><div className="grow"><p className="truncate">{name(j)}</p><p className="hint" style={{ color: 'var(--warn)' }}>{j.error}</p></div></div>)}
            </div>
          ) : <p className="muted">Give Nova a video and its progress shows here.</p>}
          <Link href="/studio" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }}>Open Clips</Link>
        </Fold>
        <InsightsPanel />
        <DriveStatus compact />
        <Fold id="home-accounts" title="Accounts" meta={off.length ? `${off.join(' and ')} not connected` : 'All connected'}>
          <div className="kv">
            <div><p>YouTube</p><p>{youtube.connected ? youtube.account || 'Connected' : <Link href="/settings#youtube">Connect YouTube</Link>}</p></div>
            <div><p>Instagram</p><p>{instagram.connected ? instagram.account || 'Connected' : <Link href="/settings#instagram">Connect Instagram</Link>}</p></div>
            <div><p>Inbox folder on the server</p><p>{db.autopilot.enabled ? 'On, new videos are handled by themselves' : 'Off'} <Link href="/settings#autopilot">Change</Link></p></div>
          </div>
        </Fold>
        <Fold id="home-batches" title="Posting history" meta={batches.length ? `Last ${batches.length} ${batches.length === 1 ? 'batch' : 'batches'}` : 'No batches yet'}>
          {batches.length ? (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Batch</th><th>Clips</th><th>How</th><th>Where</th><th>Made</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {batches.map((b) => {
                    const s = batchSummary(db.posts.filter((p) => p.batchId === b.id), now);
                    return (
                      <tr key={b.id}>
                        <td><Link href={`/batches/${b.id}`}>{b.name}</Link></td>
                        <td>{db.clips.filter((c) => c.batchId === b.id).length}</td>
                        <td>{b.mode === 'draft' ? 'Draft' : `Every ${b.gapHours === 24 ? 'day' : `${b.gapHours} h`}`}</td>
                        <td>{b.platforms.map((p) => platformName[p]).join(', ')}</td>
                        <td>{fmtDate(b.createdAt)}</td>
                        <td><span className={`chip${s.tone ? ' chip-' + s.tone : ''}`}>{s.text}</span></td>
                        <td style={{ textAlign: 'right' }}><DeleteBatchButton id={b.id} name={b.name} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="muted">Everything Nova posts is grouped here.</p>}
        </Fold>
      </Folds>
    </ClipPics>
  );
}
