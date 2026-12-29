'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useAsk } from './Ask';
import ClipPic from './ClipPic';

export type AskClip = { id: string; title: string; score: number; duration: number | null; status: 'confirm' | 'approval'; why: string; song: boolean };

// The clips waiting for a yes or no, right on Home.
export default function HomeAsks({ clips, more }: { clips: AskClip[]; more: number }) {
  const ask = useAsk();
  const router = useRouter();
  const [done, setDone] = useState<Record<string, { ok: boolean; text: string; undo?: boolean }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  // answered clips stay on screen with their answer; the next ones in line join after them
  const [answered, setAnswered] = useState<AskClip[]>([]);
  const list = [...answered, ...clips.filter((c) => !answered.some((a) => a.id === c.id))];

  async function act(c: AskClip, action: 'post' | 'approve' | 'hold', force = false): Promise<void> {
    setBusy(c.id);
    try {
      const r = await fetch(`/api/library/${c.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...(force ? { force: true } : {}) }) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (r.ok && j.ok !== false) {
        setDone((d) => ({ ...d, [c.id]: { undo: true, ok: action !== 'hold', text: action === 'post' ? 'Goes out in a few minutes' : action === 'approve' ? 'Approved, Nova picks the time' : 'Skipped, it is on hold' } }));
        setAnswered((a) => (a.some((x) => x.id === c.id) ? a : [...a, c]));
        router.refresh();
        return;
      }
      const msg = j.error || 'That did not work. Try again.';
      if (action === 'post' && !force && /Safety warning|Safety check failed|could not run yet/.test(msg)) {
        if (await ask({ title: 'Post it anyway?', text: `${msg}\n\nYou take the copyright / guidelines risk.`, ok: 'Post anyway', danger: true })) return act(c, action, true);
        return;
      }
      setDone((d) => ({ ...d, [c.id]: { ok: false, text: msg } }));
    } catch {
      setDone((d) => ({ ...d, [c.id]: { ok: false, text: 'No connection. Try again.' } }));
    } finally { setBusy(null); }
  }

  async function undo(c: AskClip) {
    setBusy(c.id);
    try {
      const r = await fetch(`/api/library/${c.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'undo', to: c.status }) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (r.ok && j.ok !== false) { setDone((d) => { const n = { ...d }; delete n[c.id]; return n; }); router.refresh(); }
      else setDone((d) => ({ ...d, [c.id]: { ok: false, text: j.error || 'Could not undo.' } }));
    } catch {
      setDone((d) => ({ ...d, [c.id]: { ...d[c.id], text: 'No connection. Try Undo again.' } }));
    } finally { setBusy(null); }
  }

  if (!list.length) return null;
  return (
    <section className="col" style={{ gap: 16 }}>
      <div className="row wrap" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ fontSize: 22 }}>Say yes or no</h2>
        <Link href="/studio" className="muted">{more ? `See ${more} more` : 'See all clips'}</Link>
      </div>
      <div className="asks">
        {list.map((c) => {
          const d = done[c.id];
          const yes = c.status === 'confirm' ? 'post' : 'approve';
          return (
            <article key={c.id} className="ask-card">
              <Link href={`${c.song ? '/songs' : '/studio'}?clip=${c.id}`} className="ask-pic" aria-label={`Open ${c.title}`}><ClipPic id={c.id} len={c.duration} /></Link>
              <div className="col grow" style={{ gap: 8, padding: '6px 4px 2px 0' }}>
                <h3 style={{ fontSize: 17, letterSpacing: '-.01em', lineHeight: 1.25 }}>{c.title}</h3>
                <p className="hint">{c.why}</p>
                <div className="row wrap" style={{ marginTop: 'auto', gap: 8 }}>
                  {d ? (
                    <>
                      <span className={`chip ${d.ok ? 'chip-ok' : ''}`} style={{ whiteSpace: 'normal' }} role="status">{d.text}</span>
                      {d.undo ? <button type="button" className="btn btn-text" disabled={busy !== null} onClick={() => undo(c)}>Undo</button> : null}
                    </>
                  ) : (
                    <>
                      <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => act(c, yes)}>{busy === c.id ? 'Working…' : yes === 'post' ? 'Post it' : 'Approve'}</button>
                      <button type="button" className="btn btn-text" disabled={busy !== null} onClick={() => act(c, 'hold')}>Skip</button>
                    </>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
