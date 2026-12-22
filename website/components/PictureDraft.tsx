'use client';

import { useState } from 'react';

export type Draft = { id: string; label: string; state: 'making' | 'ready' | 'failed'; file: string | null; notes: string[]; error: string | null };
type Props = { id: string; name: string; draft: Draft; onDone: () => void | Promise<void>; onError: (m: string) => void };

// One AI picture waiting for you: approve it, or type what to change and make it again.
export default function PictureDraft({ id, name, draft, onDone, onError }: Props) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const making = draft.state === 'making';

  async function act(body: object) {
    setBusy(true); onError('');
    try {
      const r = await fetch('/api/characters', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...body }) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || !j.ok) throw new Error(j.error || `Something went wrong (${r.status}).`);
      setNote('');
      await onDone();
    } catch (e) { onError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  return (
    <article className="card" style={{ gap: 8, padding: 12 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <strong style={{ flex: 1 }}>{name}</strong>
        <span className={`chip ${making ? 'chip-accent' : draft.state === 'ready' ? 'chip-warn' : 'chip-danger'}`}>{making ? 'Making…' : draft.state === 'ready' ? 'Your approval' : 'Failed'}</span>
      </div>
      {draft.file
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={`/api/characters/file?id=${encodeURIComponent(id)}&file=${encodeURIComponent(draft.file)}`} alt={`${name}, new picture`} style={{ width: '100%', maxHeight: 420, objectFit: 'contain', borderRadius: 8, background: 'var(--surface-2)', opacity: making ? 0.45 : 1 }} />
        : <div style={{ height: 180, display: 'grid', placeItems: 'center', background: 'var(--surface-2)', borderRadius: 8 }} className="muted">{making ? '🎨 Drawing… about 20 seconds' : 'No picture'}</div>}
      {draft.label !== 'base' ? <span className="hint">Expression: {draft.label}</span> : null}
      {draft.error && !making ? <span className="error" style={{ fontSize: 14 }}>{draft.error}</span> : null}
      <label className="field"><span>What should change?</span>
        <textarea className="input" rows={2} value={note} maxLength={300} disabled={busy || making} placeholder="e.g. shorter hair, blue jacket" onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="sg-actions" style={{ flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={busy || making || draft.state !== 'ready'} onClick={() => act({ action: 'draft-approve' })}>✓ Approve</button>
        <button type="button" className="btn btn-ghost" disabled={busy || making} onClick={() => act({ action: 'draw', label: draft.label, note })}>↻ Regenerate</button>
        <button type="button" className="btn btn-ghost" disabled={busy || making} onClick={() => act({ action: 'draft-drop' })}>Discard</button>
      </div>
    </article>
  );
}
