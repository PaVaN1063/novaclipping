'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAsk } from './Ask';

type Clip = { id: string; name: string; voice: 'female' | 'male'; file: string; size: number; at: string; use: boolean };

async function call(body?: object): Promise<{ voices: Clip[] }> {
  const r = await fetch('/api/voices', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const j = (await r.json().catch(() => ({}))) as { voices: Clip[]; ok?: boolean; error?: string };
  if (!r.ok || j.ok === false) throw new Error(j.error || `Something went wrong (${r.status}).`);
  return j;
}
const readBlob = (f: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(new Error('Could not read the file.')); r.readAsDataURL(f); });
const MIMES: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/opus', flac: 'audio/flac', webm: 'audio/webm', mp4: 'video/mp4', mov: 'video/quicktime' };
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

// Gallery → Voices: the recordings to clone. They go to the VM in 2 MB pieces and stay there.
export default function VoicesTab() {
  const ask = useAsk();
  const [list, setList] = useState<Clip[] | null>(null);
  const [voice, setVoice] = useState<'female' | 'male'>('female');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => { try { setList((await call()).voices); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } }, []);
  useEffect(() => { void load(); }, [load]);

  async function upload(f: File | undefined) {
    if (!f) return;
    setErr(''); setMsg('');
    const mime = f.type || MIMES[f.name.split('.').pop()?.toLowerCase() || ''] || '';
    const uid = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
    const PIECE = 2 * 1024 * 1024;
    const total = Math.max(1, Math.ceil(f.size / PIECE));
    try {
      for (let i = 0; i < total; i++) {
        setBusy(`Uploading… ${Math.round((i / total) * 100)}%`);
        const j = await call({ action: 'chunk', uid, index: i, data: await readBlob(f.slice(i * PIECE, (i + 1) * PIECE)), mime, name: f.name, voice, last: i === total - 1 });
        if (i === total - 1) setList(j.voices);
      }
      setMsg(`Added to the ${voice} voice.`);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(''); if (input.current) input.current.value = ''; }
  }

  async function act(body: object) {
    setBusy('…'); setErr('');
    try { setList((await call(body)).voices); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(''); }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <p className="hint">Upload the voice recordings to clone. <b>Female</b>: your friend reading the paragraph (about 2 minutes, quiet room) — it becomes the voice of every girl in the stories and the Nova narrator. <b>Male</b> is optional: the boys use a free AI voice. Recordings stay on your server only.</p>
      {err ? <p className="error">{err}</p> : null}
      {msg ? <p className="hint">{msg}</p> : null}
      <div className="sg-actions" style={{ flexWrap: 'wrap' }}>
        <select className="select" style={{ width: 'auto', minHeight: 40 }} value={voice} aria-label="Which voice" onChange={(e) => setVoice(e.target.value as 'female' | 'male')}>
          <option value="female">👩 Female voice</option>
          <option value="male">👨 Male voice</option>
        </select>
        <label className="btn btn-primary" style={{ cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}>
          {busy || '🎙️ Upload a recording'}
          <input ref={input} type="file" hidden disabled={!!busy} accept="audio/*,video/mp4,video/quicktime" onChange={(e) => void upload(e.target.files?.[0])} />
        </label>
        <span className="hint">MP3, WAV, M4A, AAC, OGG or a phone video, up to 60 MB.</span>
      </div>
      {!list ? <p className="muted">Loading…</p> : !list.length ? <p className="muted">No recordings yet.</p> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {list.map((v) => (
            <article key={v.id} className="card" style={{ gap: 8, background: 'var(--surface-2)', padding: 12 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <strong>{v.voice === 'female' ? '👩' : '👨'} {v.name}</strong>
                <span className="muted" style={{ fontSize: 13 }}>{mb(v.size)} · {new Date(v.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
                {v.use ? <span className="chip chip-ok">Used for cloning</span> : null}
              </div>
              <audio src={`/api/voices/file?id=${encodeURIComponent(v.id)}`} controls preload="none" style={{ width: '100%' }} />
              <div className="sg-actions">
                {!v.use ? <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={() => act({ action: 'use', id: v.id })}>Use this one for cloning</button> : null}
                <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={async () => { if (await ask({ title: 'Delete this recording?', text: v.name, ok: 'Delete' })) await act({ action: 'delete', id: v.id }); }}>Delete</button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
