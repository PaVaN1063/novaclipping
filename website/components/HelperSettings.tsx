'use client';

import { useEffect, useState } from 'react';
import { useAsk } from './Ask';

type Status = { set: boolean; online: boolean; lastSeenAt: string | null; lastError: string | null; done: number; waiting: number; downloading: string[] };

// The PC helper: downloads the YouTube videos YouTube blocks on the VM.
export default function HelperSettings() {
  const ask = useAsk();
  const [st, setSt] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function load() {
    const r = await fetch('/api/settings/helper', { cache: 'no-store' });
    setSt((await r.json().catch(() => null)) as Status | null);
  }
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, []);

  async function download() {
    if (st?.set && !(await ask({ title: 'Make a new helper?', text: 'The helper you downloaded before stops working. Close its window and use the new file.', ok: 'Make new' }))) return;
    setBusy(true);
    setMsg(null);
    const r = await fetch('/api/settings/helper', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'new' }) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; script?: string; fileName?: string };
    setBusy(false);
    if (!j.ok || !j.script) { setMsg({ ok: false, text: j.error || 'Could not make the helper.' }); return; }
    // Straight to a file on your PC; the key isn't kept in the page.
    const url = URL.createObjectURL(new Blob([j.script.replace(/\n/g, '\r\n')], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = j.fileName || 'NovaHelper.ps1';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    setMsg({ ok: true, text: 'Saved NovaHelper.ps1 to your Downloads. Right-click it → “Run with PowerShell”, and leave the window open.' });
    load();
  }

  async function revoke() {
    if (!(await ask({ title: 'Turn the helper off?', text: 'The helper on your PC stops working until you download a new one.', ok: 'Turn off', danger: true }))) return;
    await fetch('/api/settings/helper', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'revoke' }) });
    setMsg({ ok: true, text: 'Turned off.' });
    load();
  }

  const chip = !st ? ['chip-warn', 'Checking…'] : !st.set ? ['chip-warn', 'Not set up'] : st.online ? ['chip-ok', 'Running on your PC'] : ['chip-warn', 'PC helper not running'];

  return (
    <section className="card" style={{ gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2 style={{ fontSize: 18 }}>PC helper (YouTube “not a bot” fix)</h2>
          <span className="muted" style={{ fontSize: 14 }}>
            When YouTube blocks the VM, a small script on your PC downloads the video with your home internet and sends it to the VM to clip. Needs your PC on with the window open.
          </span>
        </div>
        <span className={`chip ${chip[0]}`}>{chip[1]}</span>
      </div>
      {st ? (
        <span className="hint">
          {st.waiting} blocked video{st.waiting === 1 ? '' : 's'} waiting for it · {st.done} rescued so far
          {st.downloading.length ? ` · downloading: ${st.downloading.join(', ')}` : ''}
          {st.lastSeenAt ? ` · last seen ${new Date(st.lastSeenAt).toLocaleString()}` : ''}
        </span>
      ) : null}
      {st?.lastError ? <span className="hint">Last problem: {st.lastError}</span> : null}
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={download}>{st?.set ? 'Download a new helper' : 'Download the helper'}</button>
        <button type="button" className="btn btn-ghost" disabled={busy || !st?.set} onClick={revoke}>Turn off</button>
      </div>
      <span className="hint">The file holds a key only for this helper — keep it to yourself. First run downloads yt-dlp, ffmpeg and deno into your AppData (about 150 MB).</span>
    </section>
  );
}
