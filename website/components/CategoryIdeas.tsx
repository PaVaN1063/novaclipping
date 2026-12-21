'use client';

import { useCallback, useEffect, useState } from 'react';

type Category = { id: string; emoji: string; name: string; why: string; formats: string[]; make: string; examples: string[]; score: number; added: boolean };
type Run = { id: string; createdAt: string; day: string; by: string | null; ideas: Category[] };
type Data = { runs: Run[]; running: boolean; error: string | null };

const tone = (n: number) => (n >= 80 ? 'chip-ok' : n >= 60 ? 'chip-accent' : 'chip-warn');
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

async function call(body?: object): Promise<Data> {
  const r = await fetch('/api/categories', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const j = (await r.json().catch(() => ({}))) as Data & { ok?: boolean; error?: string };
  if (!r.ok || j.ok === false) throw new Error(j.error || `Something went wrong (${r.status}).`);
  return j;
}

// Nova AI → New categories: new kinds of videos to make, beyond gaming clips.
export default function CategoryIdeas() {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => { try { setD(await call()); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!d?.running) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [d?.running, load]);

  async function act(body: object, key: string) {
    setBusy(key); setErr('');
    try { setD(await call(body)); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(''); }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <p className="hint" style={{ margin: 0 }}>New kinds of videos to start — not only gaming and not only YouTube. Fresh ideas every morning from what’s trending everywhere.</p>
        <button type="button" className="btn btn-primary" disabled={!d || d.running} onClick={() => act({ action: 'run' }, 'run')}>{d?.running ? 'Thinking…' : '✨ Suggest new categories'}</button>
      </div>
      {err ? <p className="error">{err}</p> : null}
      {d?.error && !d.running ? <p className="error">Last try failed: {d.error}</p> : null}
      {!d ? <p className="muted">Loading…</p> : !d.runs.length ? <p className="muted">No suggestions yet — they come after 9 AM, or press “Suggest new categories”.</p> : d.runs.slice(0, 5).map((run, ri) => (
        <details key={run.id} open={ri === 0} className="card" style={{ gap: 10 }}>
          <summary style={{ cursor: 'pointer' }}><strong>{when(run.createdAt)}</strong> <span className="muted">· {run.ideas.length} categories{run.by ? ` · ${run.by}` : ''}</span></summary>
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', marginTop: 10 }}>
            {run.ideas.map((c) => (
              <article key={c.id} className="card" style={{ gap: 8, background: 'var(--surface-2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                  <strong style={{ fontSize: 16 }}>{c.emoji} {c.name}</strong>
                  <span className={`chip ${tone(c.score)}`} title="Chance it grows">{c.score}%</span>
                </div>
                <span style={{ fontSize: 14 }}>{c.why}</span>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{c.formats.map((f) => <span key={f} className="chip">{f}</span>)}</div>
                <span style={{ fontSize: 14 }}><b>Make it:</b> {c.make}</span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="hint">Example videos</span>
                  {c.examples.map((x) => <span key={x} style={{ fontSize: 13 }}>▶ {x}</span>)}
                </div>
                <div className="sg-actions">
                  <button type="button" className="btn btn-ghost" disabled={c.added || !!busy} onClick={() => act({ action: 'add', id: c.id }, c.id)}>{c.added ? '✓ In Topics' : busy === c.id ? 'Adding…' : '+ Add to Topics'}</button>
                  <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={() => act({ action: 'dismiss', id: c.id }, c.id + 'x')}>Not for me</button>
                </div>
              </article>
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}
