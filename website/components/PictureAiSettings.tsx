'use client';

import { useEffect, useState } from 'react';

type Status = { set: boolean; valid?: boolean | null; reason?: string; savedAt?: string };

// Cloudflare Workers AI: free pictures for characters and backgrounds.
export default function PictureAiSettings() {
  const [st, setSt] = useState<Status | null>(null);
  const [account, setAccount] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function load() {
    const r = await fetch('/api/settings/pictures', { cache: 'no-store' });
    setSt((await r.json().catch(() => ({ set: false }))) as Status);
  }
  useEffect(() => { void load(); }, []);

  async function send(body: object, done: string) {
    setBusy(true); setMsg(null);
    const r = await fetch('/api/settings/pictures', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    setBusy(false);
    setToken('');
    setMsg(j.ok ? { ok: true, text: done } : { ok: false, text: j.error || 'Could not save.' });
    void load();
  }

  const chip = st === null ? ['chip-warn', 'Checking…'] : !st.set ? ['chip-warn', 'Not set'] : st.valid ? ['chip-ok', 'Working'] : st.valid === false ? ['chip-danger', 'Not accepted'] : ['chip-warn', 'Saved · not checked'];
  return (
    <section className="card" style={{ gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2 style={{ fontSize: 18 }}>Cloudflare (free AI pictures)</h2>
          <span className="muted" style={{ fontSize: 14 }}>Makes and changes the pictures of your characters and backgrounds. Free every day up to a limit.</span>
        </div>
        <span className={`chip ${chip[0]}`}>{chip[1]}</span>
      </div>
      {st?.set && st.reason ? <span className="hint">{st.reason}</span> : null}
      <label className="field"><span>Account ID</span><input className="input" autoComplete="off" value={account} placeholder={st?.set ? '(saved — type to replace)' : '32 letters and numbers'} onChange={(e) => setAccount(e.target.value)} /></label>
      <label className="field"><span>API token</span><input className="input" type="password" autoComplete="off" value={token} placeholder={st?.set ? '(saved — type to replace)' : ''} onChange={(e) => setToken(e.target.value)} /></label>
      <span className="hint">In the <a href="https://dash.cloudflare.com/?to=/:account/ai/workers-ai" target="_blank" rel="noreferrer">Cloudflare dashboard</a> open Workers AI → Use REST API → Create a Workers AI API Token. Copy the token and the Account ID. Kept on your VM only.</span>
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={busy || !account.trim() || !token.trim()} onClick={() => send({ account, token }, 'Saved and checked with Cloudflare.')}>Save</button>
        <button type="button" className="btn btn-ghost" disabled={busy || !st?.set} onClick={() => send({ remove: true }, 'Removed.')}>Remove</button>
      </div>
    </section>
  );
}
