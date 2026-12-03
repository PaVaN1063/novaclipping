'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAsk } from './Ask';

type Settings = { clipping: boolean; posting: boolean; startFrom: string; days: number[]; perDay: number; startHour: number; endHour: number };
type Show = { id: string; name: string; channel: string; path: string };
type EpState = 'waiting' | 'downloading' | 'finding' | 'cutting' | 'done' | 'failed';
type Episode = {
  id: string; showId: string; name: string; folder: string; number: number | null; state: EpState; step: string | null; error: string | null; tries: number;
  duration: number | null; removed: { start: number; end: number; what: string }[]; parts: number; createdAt: string; startedAt: string | null; doneAt: string | null;
};
type Part = {
  id: string; title: string; description: string; hashtags: string[]; duration: number | null; size: number; status: string; createdAt: string;
  scheduledFor: string | null; postedAt: string | null; postedTo: string[]; episode: { showId: string; episodeId: string; part: number; of: number }; ready: boolean;
  safety: { status: string; score: number | null; verdict: string | null; reasons: string[]; instagram: { risk: 'low' | 'medium' | 'high'; effect: string } | null; owner: string | null } | null;
  preview: string | null;
};
type Thumb = { showId: string; state: 'none' | 'pending' | 'approved' | 'rejected'; hasBase: boolean; decidedBy: 'you' | 'auto' | null; base: string | null; sample: string | null; autoAt: string | null };
type State = { why: string | null; settings: Settings; drive: { connected: boolean; lastScanAt: string | null; lastError: string | null; channels: string[] }; shows: Show[]; episodes: Episode[]; parts: Part[] };

async function api<T = { ok: boolean; error?: string }>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }))) as T & { ok?: boolean; error?: string };
  if (!r.ok || j.ok === false) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// Shrink the picked picture in the browser (phones send big photos): JPEG, at most 1600 px on the long side.
async function shrinkImage(f: File): Promise<string> {
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('That file is not a picture.')); i.src = url; });
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9);
  } finally { URL.revokeObjectURL(url); }
}

const fmt = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
const mmss = (s: number | null) => (s == null ? '' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const EP_LABEL: Record<EpState, string> = { waiting: 'Waiting', downloading: 'Downloading', finding: 'Finding intro & credits', cutting: 'Making parts', done: 'Parts ready', failed: 'Failed' };
const RISK = { low: 'Low risk', medium: 'Claim likely', high: 'Likely blocked' } as const;
const WHAT: Record<string, string> = { intro: 'Intro', recap: 'Recap', credits: 'Credits', other: 'Advert / preview' };

export default function CleanCutsApp() {
  const ask = useAsk();
  const [s, setS] = useState<State | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [thumbs, setThumbs] = useState<Thumb[]>([]);
  const [autoHours, setAutoHours] = useState(6);
  const [pick, setPick] = useState<{ showId: string; image: string } | null>(null); // a chosen picture, not saved yet
  const [editing, setEditing] = useState<{ id: string; title: string; description: string; hashtags: string } | null>(null);

  const load = useCallback(async () => {
    try { setS(await api<State & { ok: boolean }>('/api/series')); setErr(''); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);
  const loadThumbs = useCallback(async () => {
    try { const j = await api<{ ok: boolean; thumbs: Thumb[]; autoHours: number }>('/api/series/thumbs'); setThumbs(j.thumbs); setAutoHours(j.autoHours); } catch { /* the page still works without thumbnails */ }
  }, []);
  useEffect(() => { void load(); void loadThumbs(); }, [load, loadThumbs]);

  async function choosePicture(showId: string, f: File | undefined) {
    if (!f) return;
    try { setPick({ showId, image: await shrinkImage(f) }); setErr(''); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }
  async function thumbAct(body: { action: 'upload' | 'approve' | 'retry' | 'reject'; showId: string; image?: string }, ok: string) {
    setBusy(true);
    try { await api('/api/series/thumbs', body); setMsg(ok); setPick(null); await loadThumbs(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }
  async function rejectThumb(show: Show) {
    if (!(await ask({ title: 'Reject this thumbnail?', text: 'Only the thumbnail Nova made is deleted. Your base picture stays. Parts of this show are posted without a cover until you try again.', ok: 'Reject' }))) return;
    await thumbAct({ action: 'reject', showId: show.id }, 'Thumbnail rejected and deleted. Your base picture is kept.');
  }
  const working = !!s?.episodes.some((e) => ['downloading', 'finding', 'cutting'].includes(e.state));
  useEffect(() => { const t = setInterval(load, working ? 5000 : 20000); return () => clearInterval(t); }, [load, working]);

  async function act(body: object, ok?: string) {
    setBusy(true);
    try { await api('/api/series', body); if (ok) setMsg(ok); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function toggleClipping() {
    if (!s) return;
    const on = !s.settings.clipping;
    if (!on && !(await ask({ title: 'Pause clipping?', text: 'Nova stops taking new episodes, even when the VM is free. The parts already made stay and can still be posted. An episode being made right now finishes first.', ok: 'Pause clipping' }))) return;
    await act({ action: 'clipping', on }, on ? 'Clipping is running again — new episodes are taken while the VM is free.' : 'Clipping paused. No new episodes are taken until you resume.');
  }

  async function togglePosting() {
    if (!s) return;
    const on = !s.settings.posting;
    if (!on && !(await ask({ title: 'Pause weekend posting?', text: 'Nothing from Clean Cuts is posted until you turn it back on. Parts already scheduled for later go back to waiting.', ok: 'Pause posting', danger: true }))) return;
    await act({ action: 'posting', on }, on ? 'Weekend posting is on again.' : 'Weekend posting paused.');
  }

  const cur = draft || s?.settings || null;
  const dirty = !!draft && !!s && JSON.stringify(draft) !== JSON.stringify(s.settings);
  async function saveSettings() {
    if (!draft) return;
    await act({ action: 'settings', startFrom: draft.startFrom, days: draft.days, perDay: draft.perDay, startHour: draft.startHour, endHour: draft.endHour }, 'Posting settings saved.');
    setDraft(null);
  }

  async function postNow(p: Part) {
    const r = p.safety?.instagram;
    if (!(await ask({ title: 'Post this part to Instagram now?', text: `“${p.title}” goes out within about 5 minutes.\n\nInstagram: ${r ? `${RISK[r.risk]} — ${r.effect}` : 'not checked yet'}`, ok: 'Post now', danger: r?.risk === 'high' }))) return;
    setBusy(true);
    try { await api(`/api/library/${p.id}`, { action: 'post', force: true }); setMsg('Queued — it goes out within minutes.'); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function remove(p: Part) {
    if (!(await ask({ title: 'Delete this part?', text: `“${p.title}” is deleted from the VM.`, ok: 'Delete', danger: true }))) return;
    setBusy(true);
    try { await api('/api/library/bulk', { action: 'delete', ids: [p.id] }); setMsg('Deleted.'); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function saveEdit() {
    if (!editing) return;
    if (!editing.title.trim()) { setErr('The title can’t be empty.'); return; }
    setBusy(true);
    try {
      await api(`/api/library/${editing.id}`, { action: 'edit', title: editing.title, description: editing.description, hashtags: editing.hashtags });
      setEditing(null); setMsg('Saved.'); await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  const stats = useMemo(() => {
    const p = s?.parts || [];
    return {
      waiting: (s?.episodes || []).filter((e) => e.state === 'waiting').length,
      making: (s?.episodes || []).filter((e) => ['downloading', 'finding', 'cutting'].includes(e.state)).length,
      ready: p.filter((x) => x.ready).length,
      held: p.filter((x) => x.safety?.status === 'done' && !['posted', 'scheduled'].includes(x.status) && (x.safety.verdict === 'fail' || (x.safety.instagram && x.safety.instagram.risk !== 'low'))).length,
      scheduled: p.filter((x) => x.status === 'scheduled').length,
      posted: p.filter((x) => x.status === 'posted').length,
    };
  }, [s]);

  const epName = (e: Episode) => (e.number ? `Episode ${e.number}` : e.name);
  const episodesOf = (showId: string) => (s?.episodes || []).filter((e) => e.showId === showId)
    .sort((a, b) => a.folder.localeCompare(b.folder, undefined, { numeric: true }) || (a.number ?? 99999) - (b.number ?? 99999) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const partsOf = (epId: string) => (s?.parts || []).filter((p) => p.episode.episodeId === epId).sort((a, b) => a.episode.part - b.episode.part);

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display">Clean Cuts</h1>
          <p className="muted">Whole episodes, cut into parts of up to 15 minutes: intro, recaps and credits removed, the full picture with black bars, only your watermark. Posted on Instagram on the weekend days.</p>
        </div>
      </div>

      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner" role="status">{msg}</div> : null}

      {s && cur ? (
        <section className="card">
          <div className="sg-settings">
            <div className="sg-setting">
              <span className="sg-label">Clipping</span>
              <button type="button" role="switch" className="sg-switch" aria-checked={s.settings.clipping} disabled={busy} onClick={toggleClipping}>
                {s.settings.clipping ? 'Running — takes episodes when the VM is free' : 'Paused — no new episodes are taken'}
                <span className="knob" aria-hidden />
              </button>
              <span className="hint">Works only when the Studio and Songs are idle. Pausing keeps everything already made.</span>
            </div>
            <div className="sg-setting">
              <span className="sg-label">Weekend posting</span>
              <button type="button" role="switch" className="sg-switch" aria-checked={s.settings.posting} disabled={busy} onClick={togglePosting}>
                {s.settings.posting ? `On — from ${new Date(`${s.settings.startFrom}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}` : 'Paused — nothing posts'}
                <span className="knob" aria-hidden />
              </button>
              <span className="hint">Instagram only. Only parts with a Low risk copyright check post by themselves.</span>
            </div>
          </div>

          <div className="sg-section cc-plan">
            <div className="cc-field">
              <span className="sg-label">Start posting on</span>
              <input className="input" type="date" value={cur.startFrom} onChange={(e) => setDraft({ ...cur, startFrom: e.target.value })} />
            </div>
            <div className="cc-field">
              <span className="sg-label">Posting days</span>
              <div className="sg-row">
                {[5, 6, 0, 1, 2, 3, 4].map((d) => (
                  <button key={d} type="button" className="day-pill" aria-pressed={cur.days.includes(d)}
                    onClick={() => setDraft({ ...cur, days: cur.days.includes(d) ? cur.days.filter((x) => x !== d) : [...cur.days, d] })}>{DAYS[d]}</button>
                ))}
              </div>
            </div>
            <div className="cc-field">
              <span className="sg-label">Posts per day</span>
              <input className="input" type="number" min={1} max={40} value={cur.perDay} onChange={(e) => setDraft({ ...cur, perDay: Number(e.target.value) })} />
            </div>
            <div className="cc-field">
              <span className="sg-label">Between</span>
              <div className="sg-row" style={{ flexWrap: 'nowrap' }}>
                <select className="input" value={cur.startHour} onChange={(e) => setDraft({ ...cur, startHour: Number(e.target.value) })} aria-label="First post">
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                </select>
                <span className="hint">to</span>
                <select className="input" value={cur.endHour} onChange={(e) => setDraft({ ...cur, endHour: Number(e.target.value) })} aria-label="Last post">
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                </select>
              </div>
            </div>
          </div>
          {dirty ? (
            <div className="sg-save">
              <span className="hint">You have unsaved changes.</span>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={saveSettings}>Save</button>
            </div>
          ) : null}
        </section>
      ) : null}

      {s ? (
        <section className="card" style={{ gap: 12 }}>
          <div className="cc-stats">
            <span><b>{stats.waiting}</b> episodes waiting</span>
            <span><b>{stats.making}</b> being made</span>
            <span><b>{stats.ready}</b> parts ready to post</span>
            <span className={stats.held ? 'warn' : ''}><b>{stats.held}</b> held (copyright)</span>
            <span><b>{stats.scheduled}</b> scheduled</span>
            <span><b>{stats.posted}</b> posted</span>
          </div>
          <div className="sg-row" style={{ justifyContent: 'space-between' }}>
            <span className="hint">
              Drive: <b>Nova Clipping › {s.drive.channels[0] || '<channel>'} › Series › &lt;show&gt; › Raw</b> (folders inside Raw are gone through one by one).
              {s.drive.lastScanAt ? ` Checked ${fmt(s.drive.lastScanAt)}.` : ''}
            </span>
            <button type="button" className="btn btn-ghost" disabled={busy || !s.drive.connected} onClick={() => act({ action: 'scan' }, 'Drive checked — new episodes show up below.')}>Check Drive now</button>
          </div>
          {s.why ? <div className="banner" role="status">⏳ {s.why}</div> : null}
          {!s.drive.connected ? <div className="banner banner-warn">Connect Google Drive in <Link href="/settings">Settings</Link> first.</div> : null}
          {s.drive.lastError ? <div className="banner banner-warn">Drive: {s.drive.lastError}</div> : null}
        </section>
      ) : null}

      {s && !s.shows.length ? (
        <section className="card"><div className="empty"><p>No shows yet. Make a folder per show inside <b>Series</b>, put the episodes in its <b>Raw</b> folder, then press “Check Drive now”.</p></div></section>
      ) : null}

      {s?.shows.map((show) => {
        const eps = episodesOf(show.id);
        const done = eps.filter((e) => e.state === 'done').length;
        const th = thumbs.find((x) => x.showId === show.id);
        const picked = pick?.showId === show.id ? pick.image : null;
        return (
          <details key={show.id} className="cc-acc cc-show" open={s.shows.length === 1}>
            <summary>
              <span className="cc-title">{show.name}</span>
              <span className="hint">{eps.length} episodes · {done} done</span>
            </summary>
            <div className="cc-inner">
              <span className="hint">Drive: {show.path}</span>
              <div className="cc-thumb">
                <b>Thumbnail</b>
                <span className="hint">One base picture for the whole show (make it in Canva or anywhere). Nova writes “Episode N Part M” on it and uses it as the Instagram Reel cover.</span>
                {th?.state === 'pending' ? (
                  <>
                    <div className="cc-thumb-pair">
                      {th.base ? <figure><img src={th.base} alt="Base picture" /><figcaption className="hint">Your base picture</figcaption></figure> : null}
                      {th.sample ? <figure><img src={th.sample} alt="Sample thumbnail" /><figcaption className="hint">Sample: Episode 1 Part 1</figcaption></figure> : null}
                    </div>
                    <span className="hint">Do you like this design? Every part of {show.name} will use it, only the numbers change. {th.autoAt ? `No answer by ${fmt(th.autoAt)} (${autoHours} hours) = approved automatically.` : ''} Parts of this show wait until it is decided.</span>
                    <div className="sg-actions">
                      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => thumbAct({ action: 'approve', showId: show.id }, 'Thumbnail approved. It is used for every part of this show.')}>Approve</button>
                      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => thumbAct({ action: 'retry', showId: show.id }, 'Made another look. Check it below.')}>Try again</button>
                      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => rejectThumb(show)}>Reject</button>
                    </div>
                  </>
                ) : th?.state === 'approved' ? (
                  <div className="cc-thumb-pair">
                    {th.sample ? <figure><img src={th.sample} alt="Approved thumbnail" /><figcaption className="hint">Approved{th.decidedBy === 'auto' ? ' automatically' : ''} · used for every part</figcaption></figure> : null}
                  </div>
                ) : th?.state === 'rejected' ? (
                  <div className="sg-row">
                    <span className="hint">Rejected: parts post without a cover. Your base picture is kept.</span>
                    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => thumbAct({ action: 'retry', showId: show.id }, 'Made a new thumbnail. Check it below.')}>Make a new one</button>
                  </div>
                ) : <span className="hint">No thumbnail yet: parts post with Instagram’s own cover.</span>}
                {picked ? <img className="cc-thumb-pick" src={picked} alt="Chosen picture" /> : null}
                <div className="sg-actions">
                  <label className="btn btn-ghost" style={{ cursor: 'pointer' }}>
                    {th?.hasBase ? 'Choose a different base picture' : 'Choose base picture'}
                    <input type="file" accept="image/*" hidden onChange={(ev) => { void choosePicture(show.id, ev.target.files?.[0]); ev.target.value = ''; }} />
                  </label>
                  {picked ? (
                    <>
                      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => thumbAct({ action: 'upload', showId: show.id, image: picked }, 'Saved. Check the sample and Approve it.')}>Save picture</button>
                      <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setPick(null)}>Cancel</button>
                    </>
                  ) : null}
                </div>
              </div>
              {eps.length ? Array.from(new Set(eps.map((e) => e.folder))).map((folder) => {
                const inFolder = eps.filter((e) => e.folder === folder);
                const folderDone = inFolder.filter((e) => e.state === 'done').length;
                return (
                  <details key={folder || '-'} className="cc-acc cc-folder" open={new Set(eps.map((e) => e.folder)).size === 1}>
                    <summary>
                      <span className="cc-title">📁 {folder ? folder.split('/').join(' › ') : 'Raw'}</span>
                      <span className="hint">{inFolder.length} episodes · {folderDone} done</span>
                    </summary>
                    <div className="cc-inner">
              {inFolder.map((e) => {
                const parts = partsOf(e.id);
                const going = ['downloading', 'finding', 'cutting'].includes(e.state);
                return (
                  <details key={e.id} className="cc-acc cc-ep">
                    <summary>
                      <span className="cc-title">{epName(e)}{e.number ? <span className="hint"> · {e.name}</span> : null}</span>
                      <span className={`chip ${e.state === 'done' ? 'chip-ok' : e.state === 'failed' ? 'chip-danger' : going ? 'chip-accent' : ''}`}>{EP_LABEL[e.state]}{e.parts ? ` · ${e.parts} parts` : ''}</span>
                    </summary>
                    <div className="cc-inner">
                      {going ? <span className="hint">⏳ {e.step}</span> : null}
                      {e.error ? (
                        <div className="sg-row">
                          <span className="hint" style={{ color: 'var(--danger)' }}>{e.error}</span>
                          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => act({ action: 'retry', episodeId: e.id }, 'It will be made again.')}>Try again</button>
                        </div>
                      ) : null}
                      {e.removed.length ? (
                        <span className="hint">Cut out: {e.removed.map((r) => `${WHAT[r.what] || r.what} ${mmss(r.start)}–${mmss(r.end)}`).join(' · ')}</span>
                      ) : e.state === 'done' ? <span className="hint">Nothing needed cutting out.</span> : null}
                      {parts.length ? (
                        <div className="st-grid">
                          {parts.map((p) => (
                            <article key={p.id} className="st-clip">
                              <div className="st-video cc-video">
                                {p.preview ? <video src={p.preview} controls preload="metadata" playsInline /> : <span>Making preview…</span>}
                                <span className="song-badge">Part {p.episode.part}/{p.episode.of}</span>
                              </div>
                              <div className="st-body">
                                {editing?.id === p.id ? (
                                  <div className="clip-edit">
                                    <label className="hint" htmlFor={`t-${p.id}`}>Title</label>
                                    <input id={`t-${p.id}`} className="input" value={editing.title} maxLength={100} onChange={(ev) => setEditing({ ...editing, title: ev.target.value })} />
                                    <label className="hint" htmlFor={`d-${p.id}`}>Description</label>
                                    <textarea id={`d-${p.id}`} className="input" rows={3} value={editing.description} onChange={(ev) => setEditing({ ...editing, description: ev.target.value })} />
                                    <label className="hint" htmlFor={`h-${p.id}`}>Hashtags</label>
                                    <input id={`h-${p.id}`} className="input" value={editing.hashtags} onChange={(ev) => setEditing({ ...editing, hashtags: ev.target.value })} />
                                    <div className="sg-actions">
                                      <button type="button" className="btn btn-primary" disabled={busy} onClick={saveEdit}>Save</button>
                                      <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
                                    </div>
                                  </div>
                                ) : <span className="st-title">{p.title}</span>}
                                <span className="hint">{mmss(p.duration)} · {(p.size / 1024 ** 2).toFixed(0)} MB · {
                                  p.status === 'posted' ? `Posted ${fmt(p.postedAt)}` : p.status === 'scheduled' ? `Goes out ${fmt(p.scheduledFor)}` : p.ready ? 'Ready for the weekend' : 'Waiting'}</span>
                                <PartCheck p={p} />
                                {!['posted', 'scheduled'].includes(p.status) && editing?.id !== p.id ? (
                                  <div className="sg-actions">
                                    <button type="button" className="btn btn-primary" disabled={busy || p.safety?.status !== 'done'} onClick={() => postNow(p)}>{p.safety?.status === 'done' ? 'Post now' : 'Checking…'}</button>
                                    <button type="button" className="btn btn-ghost" title="Edit" onClick={() => setEditing({ id: p.id, title: p.title, description: p.description, hashtags: p.hashtags.join(' ') })}>✎ Edit</button>
                                    <button type="button" className="btn btn-ghost" title="Delete" aria-label="Delete part" onClick={() => remove(p)}>🗑</button>
                                  </div>
                                ) : null}
                              </div>
                            </article>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </details>
                );
              })}
                    </div>
                  </details>
                );
              }) : <span className="hint">No episodes found in its Raw folder yet.</span>}
            </div>
          </details>
        );
      })}
    </>
  );
}

/** The Instagram copyright check of a part. */
function PartCheck({ p }: { p: Part }) {
  const k = p.safety;
  if (!k || k.status === 'pending' || k.status === 'checking') return <span className="chip chip-warn" style={{ alignSelf: 'flex-start' }}>Checking copyright…</span>;
  if (k.status === 'failed') return <span className="chip chip-warn" style={{ alignSelf: 'flex-start' }}>Check failed — trying again</span>;
  return (
    <div className="sg-risk">
      {k.owner ? <span className="why">{k.owner}</span> : null}
      {k.instagram ? (
        <div className="r">
          <b>Instagram</b>
          <span><span className={`lvl ${k.instagram.risk}`}>{RISK[k.instagram.risk]}</span> {k.instagram.effect}</span>
        </div>
      ) : null}
      {k.instagram?.risk !== 'low' || k.verdict === 'fail' ? <span className="why">Held — it won’t post by itself. Post now only if you accept the risk.</span> : null}
    </div>
  );
}
