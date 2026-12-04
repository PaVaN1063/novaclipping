'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type Props = { studio: boolean; songs: boolean; clean: boolean };

// One switch per section. Off = no new clipping starts there (what is running now finishes).
export default function ClippingSwitches(p: Props) {
  const router = useRouter();
  const [v, setV] = useState(p);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = v.studio !== p.studio || v.songs !== p.songs || v.clean !== p.clean;

  async function save() {
    setBusy(true);
    const r = await fetch('/api/settings/clipping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    setBusy(false);
    setMsg(j.ok ? { ok: true, text: 'Saved.' } : { ok: false, text: j.error || 'Could not save.' });
    router.refresh();
  }

  const rows: { key: keyof Props; name: string; about: string }[] = [
    { key: 'studio', name: 'Studio', about: 'Videos from Google Drive, links and uploads, and their montages.' },
    { key: 'songs', name: 'Songs', about: 'Lyric clips from your songs.' },
    { key: 'clean', name: 'Clean Cuts', about: 'Series episodes cut into parts.' },
  ];

  return (
    <section className="card" style={{ gap: 14 }}>
      <div>
        <h2 style={{ fontSize: 18 }}>Clipping on / off</h2>
        <span className="muted" style={{ fontSize: 14 }}>Turn a section off and nothing new is clipped there until you turn it on again. What is already running finishes.</span>
      </div>
      {rows.map((r) => (
        <label key={r.key} style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize: 15, flexWrap: 'wrap' }}>
          <input type="checkbox" checked={v[r.key]} onChange={(e) => setV({ ...v, [r.key]: e.target.checked })} />
          <span><strong>{r.name}</strong> — {v[r.key] ? 'clipping is ON' : 'clipping is OFF'}<br /><span className="muted" style={{ fontSize: 13 }}>{r.about}</span></span>
        </label>
      ))}
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      <div><button type="button" className="btn btn-primary" disabled={busy || !dirty} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></div>
    </section>
  );
}
