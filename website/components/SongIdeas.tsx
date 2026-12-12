'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

type Idea = {
  id: string; videoId: string; url: string; title: string; song: string; artist: string; channel: string;
  language: string; languageName: string; licence: 'cc-by' | 'ncs'; licenceLabel: string; credit: string; why: string;
  views: number | null; duration: number | null; day: string; createdAt: string; status: 'new' | 'got' | 'dismissed';
};
type Lang = { code: string; name: string };
type View = { ideas: Idea[]; cfg: { languages: Lang[]; perDay: number; lastRunAt: string | null; lastError: string | null; lastDay: string | null }; youtube: boolean };

const fmt = (iso: string | null) => iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'not yet';
const mins = (s: number | null) => s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '';
/** Suggestions grouped by the day they were made (newest first). */
const days = (list: Idea[]): [string, Idea[]][] => {
  const m = new Map<string, Idea[]>();
  for (const i of [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) m.set(i.day, [...(m.get(i.day) || []), i]);
  return Array.from(m.entries());
};
const dayLabel = (day: string) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const y = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - 86_400_000));
  if (day === today) return 'Today';
  if (day === y) return 'Yesterday';
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
};
const views = (n: number | null) => n ? (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n)) + ' views' : '';

/** Songs page: songs Nova suggests (free to reuse) + which languages it searches. */
export default function SongIdeas() {
  const [v, setV] = useState<View | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState('');
  const [copied, setCopied] = useState<string | null>(null);
  const [showGot, setShowGot] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch('/api/songs/ideas', { cache: 'no-store' });
    if (r.ok) setV(await r.json());
  }, []);
  useEffect(() => { void load(); }, [load]);

  const post = async (body: object) => {
    setErr(''); setMsg('');
    const r = await fetch('/api/songs/ideas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(j.error || 'Something went wrong.'); return null; }
    return j;
  };
  const find = async () => {
    setBusy(true);
    const j = await post({ action: 'find' });
    if (j) setMsg(`Nova found ${j.added} new song${j.added === 1 ? '' : 's'}.`);
    setBusy(false);
    void load();
  };
  const mark = async (id: string, status: Idea['status']) => { if (await post({ action: 'status', id, status })) void load(); };
  const saveLangs = async (languages: Lang[]) => { if (await post({ action: 'settings', languages })) { setLang(''); void load(); } };
  const setPerDay = async (perDay: number) => { if (await post({ action: 'settings', perDay })) void load(); };
  const copy = async (i: Idea) => {
    try { await navigator.clipboard.writeText(i.credit); setCopied(i.id); setTimeout(() => setCopied(null), 1500); } catch { setErr('Copy failed — select the credit text by hand.'); }
  };

  if (!v) return null;
  const fresh = v.ideas.filter((i) => i.status === 'new');
  const got = v.ideas.filter((i) => i.status === 'got');
  const list = showGot ? got : fresh;

  return (
    <section className="card" style={{ gap: 14 }} id="song-ideas">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <h2 style={{ fontSize: 18 }}>🎵 Song ideas — free to clip</h2>
          <span className="hint">
            Every morning Nova suggests songs whose uploader allows reuse: <b>Creative Commons (CC BY)</b> or <b>NoCopyrightSounds</b>. Big labels (T-Series, Aditya Music, Saregama, Sony…), re-uploads of film songs, jukeboxes and instrumentals are skipped.
            Download the song yourself, then add it below (upload or Drive Songs / Raw). Nova puts the song’s credit line in every clip’s description.
          </span>
        </div>
        <button type="button" className="btn btn-primary" disabled={busy || !v.youtube} onClick={find}>{busy ? 'Searching…' : 'Find more now'}</button>
      </div>

      {!v.youtube ? <div className="banner banner-warn">Connect YouTube in <Link href="/settings">Settings</Link> — Nova searches YouTube for songs you may reuse.</div> : null}
      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner" role="status">{msg}</div> : null}
      {v.cfg.lastError && !err ? <span className="hint" style={{ color: 'var(--warn)' }}>Last search: {v.cfg.lastError}</span> : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <span className="sg-label" style={{ marginRight: 4 }}>Languages</span>
        {v.cfg.languages.map((l) => (
          <span key={l.code} className="chip chip-accent">
            {l.name}
            {v.cfg.languages.length > 1 ? (
              <button type="button" aria-label={`Remove ${l.name}`} onClick={() => saveLangs(v.cfg.languages.filter((x) => x.code !== l.code))}
                style={{ background: 'none', border: 0, color: 'inherit', cursor: 'pointer', padding: 0, fontSize: 14, lineHeight: 1 }}>×</button>
            ) : null}
          </span>
        ))}
        <form onSubmit={(e) => { e.preventDefault(); if (lang.trim()) void saveLangs([...v.cfg.languages, { code: '', name: lang.trim() }]); }} style={{ display: 'flex', gap: 6 }}>
          <input className="input" placeholder="Add a language (e.g. Tamil)" value={lang} onChange={(e) => setLang(e.target.value)} style={{ width: 200, height: 34 }} />
          <button type="submit" className="btn btn-ghost" disabled={!lang.trim()}>Add</button>
        </form>
        <span className="sg-label" style={{ marginLeft: 8 }}>Songs a day</span>
        <select className="input" value={v.cfg.perDay} onChange={(e) => setPerDay(Number(e.target.value))} style={{ width: 80, height: 34 }}>
          {[2, 3, 4, 5, 6, 8, 10, 12, 15, 20].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>

      <div className="seg" role="radiogroup" style={{ alignSelf: 'flex-start' }}>
        <button type="button" role="radio" aria-checked={!showGot} onClick={() => setShowGot(false)} style={{ padding: '0 14px' }}>New ({fresh.length})</button>
        <button type="button" role="radio" aria-checked={showGot} onClick={() => setShowGot(true)} style={{ padding: '0 14px' }}>I got these ({got.length})</button>
      </div>

      {list.length ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {days(list).map(([day, items], di) => (
            <details key={day} open={di === 0} className="si-day">
              <summary className="si-sum">
                <b>{dayLabel(day)}</b>
                <span className="hint">{items.length} song{items.length === 1 ? '' : 's'} · {Array.from(new Set(items.map((i) => i.languageName))).join(', ')}</span>
              </summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 0 4px' }}>
                {items.map((i) => (
                  <details key={i.id} className="si-item">
                    <summary className="si-sum">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`https://i.ytimg.com/vi/${i.videoId}/default.jpg`} alt="" loading="lazy" style={{ width: 64, height: 48, objectFit: 'cover', borderRadius: 8, flex: 'none' }} />
                      <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
                        <b style={{ fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.song}</b>
                        <span className="hint" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.artist}{i.duration ? ` · ${mins(i.duration)}` : ''}{i.views ? ` · ${views(i.views)}` : ''}</span>
                      </span>
                      <span className="chip chip-accent">{i.languageName}</span>
                      <span className="chip chip-ok">{i.licence === 'ncs' ? 'NCS' : 'CC BY'}</span>
                    </summary>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 4px 6px' }}>
                      <span className="hint">{i.licenceLabel}{i.channel && i.channel !== i.artist ? ` · uploaded by ${i.channel}` : ''}</span>
                      {i.why ? <span className="hint">{i.why}</span> : null}
                      <code style={{ fontSize: 11.5, background: 'var(--surface)', padding: 8, borderRadius: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{i.credit}</code>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <a className="btn btn-ghost" href={i.url} target="_blank" rel="noreferrer">Open on YouTube</a>
                        <button type="button" className="btn btn-ghost" onClick={() => copy(i)}>{copied === i.id ? 'Copied ✓' : 'Copy credit'}</button>
                        {i.status === 'new'
                          ? <button type="button" className="btn btn-primary" onClick={() => mark(i.id, 'got')}>I got it ✓</button>
                          : <button type="button" className="btn btn-ghost" onClick={() => mark(i.id, 'new')}>Move back</button>}
                        <button type="button" className="btn btn-ghost" onClick={() => mark(i.id, 'dismissed')}>Dismiss</button>
                      </div>
                    </div>
                  </details>
                ))}
              </div>
            </details>
          ))}
        </div>
      ) : (
        <div className="empty"><p>{showGot ? 'Mark songs with “I got it” after you download them.' : `No new suggestions${v.cfg.lastDay ? '' : ' yet'} — Nova looks every morning at 7 AM, or press Find more now.`}</p></div>
      )}
      <style>{`
        .si-day, .si-item { border: 1px solid var(--border); border-radius: 12px; background: var(--surface-2); padding: 0 12px; }
        .si-item { background: var(--surface); }
        .si-sum { display: flex; align-items: center; gap: 10px; padding: 10px 0; cursor: pointer; list-style: none; }
        .si-sum::-webkit-details-marker { display: none; }
        .si-sum::after { content: '▸'; margin-left: auto; color: var(--soft); transition: transform .15s; }
        details[open] > .si-sum::after { transform: rotate(90deg); }
      `}</style>
      <span className="hint">Last search: {fmt(v.cfg.lastRunAt)}. A licence on YouTube is what the uploader says — Nova filters the obvious fakes, but always keep the credit line and skip anything that looks like a film song.</span>
    </section>
  );
}
