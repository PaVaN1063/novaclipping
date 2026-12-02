'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAsk } from './Ask';

type Source = { key: string; channel: string; category: string | null; owner: 'own' | 'others'; raw: number; clipped: number; failed: number };
type FileRow = { name: string; sourceKey: string; state: string; tries: number; error: string | null; at: string; size: number };
type Status = {
  set: boolean; email: string | null; savedAt: string | null; enabled: boolean; channels: string[]; found: boolean;
  lastScanAt: string | null; lastError: string | null; lastRunDay: string | null; pickHour: number; sources: Source[]; files: FileRow[];
};

const STATE: Record<string, [string, string]> = {
  downloading: ['chip-accent', 'Downloading'],
  clipping: ['chip-accent', 'Clipping'],
  clipped: ['chip-ok', 'Clipped'],
  retry: ['chip-warn', 'Will retry'],
  failed: ['chip-danger', 'Failed'],
};
const hourName = (h: number) => (h === 0 ? '12 AM (midnight)' : h === 12 ? '12 PM (noon)' : `${h % 12} ${h < 12 ? 'AM' : 'PM'}`);
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// Google Drive: the robot account's key, the folder tree it found, and what it clipped.
export default function DriveSettings() {
  const ask = useAsk();
  const [st, setSt] = useState<Status | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch('/api/settings/drive', { cache: 'no-store' });
    const j = (await r.json().catch(() => null)) as (Status & { ok: boolean }) | null;
    if (j?.ok) setSt(j);
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    setMsg(null);
    const r = await fetch('/api/settings/drive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; message?: string };
    setBusy(false);
    setMsg(j.ok ? { ok: true, text: j.message || 'Done.' } : { ok: false, text: j.error || 'Something went wrong.' });
    if (body.action === 'save' && j.ok) setKey('');
    load();
  }

  async function remove() {
    if (await ask({ title: 'Disconnect Google Drive?', text: 'Nova stops picking videos from Drive. Your videos in Drive stay as they are.', ok: 'Disconnect', danger: true })) act({ action: 'remove' });
  }

  const chip = !st ? ['chip-warn', 'Checking…'] : !st.set ? ['chip-warn', 'Not connected'] : st.lastError ? ['chip-danger', 'Problem'] : st.found ? ['chip-ok', 'Connected'] : ['chip-warn', 'Folder not shared yet'];

  return (
    <section className="card" style={{ gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2 style={{ fontSize: 18 }}>Google Drive (raw videos)</h2>
          <span className="muted" style={{ fontSize: 14 }}>
            Every day at {hourName(st?.pickHour ?? 0)} (India time) Nova takes one video from a <b>Raw</b> folder in <b>Nova Clipping → {st?.channels.join(', ') || 'Clipdose'}</b>, clips it (your “My …” folders first), then moves it to <b>Clipped</b>. Its clips fill your backups first.
          </span>
        </div>
        <span className={`chip ${chip[0]}`}>{chip[1]}</span>
      </div>

      {st?.set && st.email ? (
        <div className="drive-email">
          <span className="hint">Share the <b>Nova Clipping</b> folder with this email as <b>Editor</b>:</span>
          <code>{st.email}</code>
          <button type="button" className="link-btn" onClick={() => { navigator.clipboard?.writeText(st.email!); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
      ) : null}
      {st?.lastError ? <p className="error">{st.lastError}</p> : null}

      <label className="field">
        <span>{st?.set ? 'Replace the key (paste the new .json file)' : 'Service account key — open the .json file in Notepad, copy everything, paste here'}</span>
        <textarea className="textarea" rows={4} spellCheck={false} autoComplete="off" placeholder='{ "type": "service_account", … }' value={key} onChange={(e) => setKey(e.target.value)} />
      </label>
      <span className="hint">Kept on your VM only — it never comes back to the browser.</span>
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={busy || !key.trim()} onClick={() => act({ action: 'save', key })}>Save key</button>
        <button type="button" className="btn btn-ghost" disabled={busy || !st?.set} onClick={() => act({ action: 'scan' })}>Read folders now</button>
        <button type="button" className="btn btn-ghost" disabled={busy || !st?.found} onClick={() => act({ action: 'clip-now' })}>Clip one now</button>
        <button type="button" className="btn btn-ghost" disabled={busy || !st?.set} onClick={() => act({ action: 'settings', enabled: !st?.enabled })}>{st?.enabled === false ? 'Turn nightly on' : 'Pause nightly'}</button>
        <button type="button" className="btn btn-ghost" disabled={busy || !st?.set} onClick={remove}>Disconnect</button>
      </div>
      {st?.set ? (
        <label className="field" style={{ maxWidth: 320 }}>
          <span>Start clipping the day’s video at (India time)</span>
          <select className="select" value={st.pickHour ?? 0} disabled={busy} onChange={(e) => act({ action: 'settings', pickHour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourName(h)}</option>)}
          </select>
        </label>
      ) : null}

      {st?.sources.length ? (
        <div className="drive-table">
          <div className="drive-row drive-head"><span>Folder</span><span>Whose</span><span>Raw</span><span>Clipped</span><span>Failed</span></div>
          {st.sources.map((s) => (
            <div className="drive-row" key={s.key}>
              <span>{s.key.split('/').join(' → ')}</span>
              <span>{s.owner === 'own' ? <span className="chip chip-ok">Yours · posts itself</span> : <span className="chip chip-warn">Others · needs your OK</span>}</span>
              <span><b>{s.raw}</b></span><span>{s.clipped}</span><span>{s.failed}</span>
            </div>
          ))}
          <span className="hint">Folders read {st.lastScanAt ? when(st.lastScanAt) : '—'}{st.lastRunDay ? ` · last nightly pick ${st.lastRunDay}` : ''}. Add a folder in Drive and it shows up here by itself.</span>
        </div>
      ) : st?.found ? <p className="hint">No folders yet — make e.g. Nova Clipping → Clipdose → Gaming → My game. Nova adds Raw / Clipped / Failed inside.</p> : null}

      {st?.files.length ? (
        <div className="drive-table">
          <h3 className="plan-h">Recent videos</h3>
          {st.files.map((f) => (
            <div className="drive-row drive-files" key={f.name + f.at} title={f.error || ''}>
              <span className="plan-title">{f.name}</span>
              <span className="hint">{f.sourceKey.split('/').slice(1).join(' → ')}</span>
              <span className={`chip ${STATE[f.state]?.[0] || ''}`}>{STATE[f.state]?.[1] || f.state}{f.tries ? ` · try ${f.tries + (f.state === 'failed' ? 0 : 1)}` : ''}</span>
              <span className="hint">{when(f.at)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
