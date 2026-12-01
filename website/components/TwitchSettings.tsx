'use client';

import { useEffect, useState } from 'react';

type Status = { set: boolean; valid?: boolean; reason?: string; savedAt?: string | null };

// Twitch: Nova AI finds the week's most-watched stream recordings for your games.
export default function TwitchSettings() {
  const [st, setSt] = useState<Status | null>(null);
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function load() {
    const r = await fetch('/api/settings/twitch', { cache: 'no-store' });
    setSt((await r.json().catch(() => ({ set: false }))) as Status);
  }
  useEffect(() => { load(); }, []);

  async function send(body: Record<string, unknown>, done: string) {
    setBusy(true);
    setMsg(null);
    const r = await fetch('/api/settings/twitch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    setBusy(false);
    setId('');
    setSecret('');
    setMsg(j.ok ? { ok: true, text: done } : { ok: false, text: j.error || 'Could not save.' });
    load();
  }

  const chip = st === null ? ['chip-warn', 'Checking…'] : !st.set ? ['chip-warn', 'Not connected'] : st.valid ? ['chip-ok', 'Connected'] : ['chip-danger', 'Keys not working'];

  return (
    <section className="card" style={{ gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2 style={{ fontSize: 18 }}>Twitch (Nova AI research)</h2>
          <span className="muted" style={{ fontSize: 14 }}>
            Nova AI looks up the week’s most-watched Twitch stream recordings for your games. Twitch doesn’t block the VM, so these download without cookies.
          </span>
        </div>
        <span className={`chip ${chip[0]}`}>{chip[1]}</span>
      </div>
      {st?.set && !st.valid && st.reason ? <span className="hint">{st.reason}</span> : null}
      {st?.set && st.valid && st.savedAt ? <span className="hint">Saved {new Date(st.savedAt).toLocaleString()}</span> : null}
      <label className="field"><span>Client ID {st?.set ? '(saved — type to replace)' : ''}</span>
        <input className="input" autoComplete="off" spellCheck={false} value={id} onChange={(e) => setId(e.target.value)} />
      </label>
      <label className="field"><span>Client Secret</span>
        <input className="input" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
      </label>
      <span className="hint">
        Free: <a href="https://dev.twitch.tv/console/apps/create" target="_blank" rel="noreferrer">dev.twitch.tv/console/apps/create</a> → name “Nova Clipping”, OAuth Redirect URL <code>http://localhost</code>, category “Application Integration”, client type “Confidential” → Create → Manage → copy the Client ID, then “New Secret”. Kept on your VM only.
      </span>
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={busy || !id.trim() || !secret.trim()} onClick={() => send({ clientId: id, clientSecret: secret }, 'Saved and checked with Twitch.')}>Save keys</button>
        <button type="button" className="btn btn-ghost" disabled={busy || !st?.set} onClick={() => send({ remove: true }, 'Removed.')}>Remove</button>
      </div>
    </section>
  );
}
