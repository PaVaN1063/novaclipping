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
    { key: 'studio', name: 'Clips and montages', about: 'From links, uploads and Google Drive' },
    { key: 'songs', name: 'Song clips', about: 'Lyric clips from your songs' },
  ];

  return (
    <div className="col set-panel">
      <p className="hint">Switch one off and nothing new is made there. What is already running finishes.</p>
      <div>
        {rows.map((r) => (
          <label key={r.key} className="switch-row">
            <span className="grow">{r.name}<span className="hint">{r.about}</span></span>
            <span className="ai-switch"><input type="checkbox" role="switch" aria-label={r.name} checked={v[r.key]} onChange={(e) => setV({ ...v, [r.key]: e.target.checked })} /><span className="ai-switch-ui" aria-hidden="true" /></span>
          </label>
        ))}
      </div>
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      <div><button type="button" className="btn btn-primary" hidden={!dirty} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></div>
    </div>
  );
}
