'use client';

import { useCallback, useEffect, useState } from 'react';

type Ref = { title: string; url: string; channel: string; views: number | null; publishedAt: string | null };
type Idea = { title: string; hook: string; why: string; format: string; findFootage: string; score: number; refs: Ref[]; keyword?: string | null };
type Run = { id: string; createdAt: string; slot: 'morning' | 'afternoon' | 'evening' | 'night' | 'manual'; at?: string | null; ideas: Idea[]; trending: Ref[]; by: string | null; mailed: boolean };
type Agent = { niche: string; region: string; times: string[] };
type State = { runs: Run[]; agent: Agent; youtube: boolean; running: boolean; error: string | null };

const views = (n: number | null) => (n === null ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M views` : n >= 1e3 ? `${Math.round(n / 1e3)}K views` : `${n} views`);
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const tone = (n: number) => (n >= 80 ? 'chip-ok' : n >= 60 ? 'chip-accent' : 'chip-warn');

// Content ideas from what's trending on YouTube, with reference videos.
export default function IdeasApp() {
  const [s, setS] = useState<State | null>(null);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const r = await fetch('/api/ideas', { cache: 'no-store' });
    const j = (await r.json().catch(() => null)) as State | null;
    if (j) { setS(j); setAgent((a) => a ?? j.agent); setOpen((o) => o ?? j.runs[0]?.id ?? null); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!s?.running) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [s?.running, load]);

  async function post(body: Record<string, unknown>, done: string) {
    setMsg(null);
    const r = await fetch('/api/ideas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    setMsg(j.ok ? { ok: true, text: done } : { ok: false, text: j.error || 'Something went wrong.' });
    await load();
  }

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display">Ideas</h1>
          <p className="muted">What to make next, from what’s trending on YouTube right now — with reference videos. Emailed at the times you pick below. Suggestions only; nothing is posted.</p>
        </div>
        <button type="button" className="btn btn-primary" disabled={!s || s.running} onClick={() => post({ action: 'run' }, 'Finding ideas… this takes about a minute.')}>
          {s?.running ? 'Finding ideas…' : 'Get ideas now'}
        </button>
      </div>

      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      {s?.error && !s.running ? <p className="error">Last try failed: {s.error}</p> : null}
      {s && !s.youtube ? <p className="error">Connect YouTube in Settings — the ideas use YouTube’s trending data.</p> : null}

      {agent ? (
        <section className="card" style={{ gap: 12 }}>
          <h2 style={{ fontSize: 18 }}>What the agent looks for</h2>
          <label className="field"><span>Your channel’s niche</span>
            <input className="input" value={agent.niche} onChange={(e) => setAgent({ ...agent, niche: e.target.value })} />
          </label>
          <span className="hint">Which games, movies and topics it researches (2 per run, taking turns): <a href="/nova-ai">Nova AI → Topics</a>.</span>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
            <label className="field" style={{ minWidth: 140 }}><span>Trending in</span>
              <select className="select" value={agent.region} onChange={(e) => setAgent({ ...agent, region: e.target.value })}>
                {[['IN', 'India'], ['US', 'United States'], ['GB', 'United Kingdom'], ['CA', 'Canada'], ['AU', 'Australia']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <div className="field">
              <span>Email me ideas at (India time)</span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {agent.times.map((t, i) => (
                  <span key={i} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                    <input className="input" type="time" style={{ minHeight: 36, width: 120 }} value={t}
                      onChange={(e) => setAgent({ ...agent, times: agent.times.map((x, j) => (j === i ? e.target.value : x)) })} />
                    <button type="button" className="btn btn-ghost" style={{ minHeight: 36, padding: '0 10px' }} aria-label={`Remove ${t}`} onClick={() => setAgent({ ...agent, times: agent.times.filter((_, j) => j !== i) })}>×</button>
                  </span>
                ))}
                {agent.times.length < 6 ? <button type="button" className="btn btn-ghost" style={{ minHeight: 36 }} onClick={() => setAgent({ ...agent, times: [...agent.times, '12:00'] })}>+ Add a time</button> : null}
                {!agent.times.length ? <span className="hint">No times — idea emails are off.</span> : null}
              </div>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => post({ action: 'settings', niche: agent.niche, region: agent.region, times: agent.times }, 'Saved.')}>Save</button>
          </div>
        </section>
      ) : null}

      {!s ? <p className="muted">Loading…</p> : !s.runs.length ? (
        <section className="card"><p className="muted">No ideas yet. Press “Get ideas now”, or wait for your next email time.</p></section>
      ) : s.runs.map((run) => (
        <section key={run.id} className="card" style={{ gap: 12 }}>
          <button type="button" onClick={() => setOpen(open === run.id ? null : run.id)} style={{ all: 'unset', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
            <span><strong>{run.slot === 'manual' ? 'On demand' : `${run.slot[0].toUpperCase()}${run.slot.slice(1)}${run.at ? ` · ${run.at}` : ''}`}</strong> · <span className="muted">{when(run.createdAt)} · {run.ideas.length} ideas{run.by ? ` · ${run.by}` : ''}</span></span>
            <span className="muted">{open === run.id ? '▲' : '▼'}</span>
          </button>
          {open === run.id ? (
            <>
              <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
                {run.ideas.map((x, i) => (
                  <article key={i} className="card" style={{ gap: 8, background: 'var(--surface-2)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                      <strong>{x.keyword ? <span className="kw-tag" style={{ marginRight: 6 }}>{x.keyword}</span> : null}{x.title}</strong>
                      <span className={`chip ${tone(x.score)}`} title="Chance it does well">{x.score}%</span>
                    </div>
                    <span style={{ fontSize: 14 }}><b>Hook:</b> {x.hook}</span>
                    <span style={{ fontSize: 14 }}><b>Why now:</b> {x.why}</span>
                    <span style={{ fontSize: 14 }}><b>Format:</b> {x.format}</span>
                    <span style={{ fontSize: 14 }}><b>Make it:</b> {x.findFootage}</span>
                    {x.refs.length ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span className="hint">References</span>
                        {x.refs.map((r) => (
                          <a key={r.url} href={r.url} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>▶ {r.title} <span className="muted">· {r.channel} · {views(r.views)}</span></a>
                        ))}
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
              {run.trending.length ? (
                <details>
                  <summary className="hint" style={{ cursor: 'pointer' }}>What was trending ({run.trending.length})</summary>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
                    {run.trending.map((r) => <a key={r.url} href={r.url} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>{r.title} <span className="muted">· {r.channel} · {views(r.views)}</span></a>)}
                  </div>
                </details>
              ) : null}
              <div><button type="button" className="btn btn-ghost" onClick={() => post({ action: 'mail', id: run.id }, 'Sent to your email.')}>Email me these</button></div>
            </>
          ) : null}
        </section>
      ))}
    </>
  );
}
