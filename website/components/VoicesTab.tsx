'use client';

import { useCallback, useEffect, useState } from 'react';
import { Fold, Folds } from './Accordion';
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

// Library → Voices: the recordings to clone. They go to the server in 2 MB pieces and stay there.
export default function VoicesTab() {
  const ask = useAsk();
  const [list, setList] = useState<Clip[] | null>(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => { try { setList((await call()).voices); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } }, []);
  useEffect(() => { void load(); }, [load]);

  async function upload(f: File | undefined, voice: 'female' | 'male') {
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
      setMsg('The recording is added.');
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy('');  }
  }

  async function act(body: object) {
    setBusy('…'); setErr('');
    try { setList((await call(body)).voices); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(''); }
  }

  return (
    <>
      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner banner-ok" role="status">{msg}</div> : null}
      <Folds label="Voices">
        {([['female', 'Women', 'The voice of every girl in the stories, and the narrator.', 'Your friend reading for about 2 minutes in a quiet room works best.'], ['male', 'Men', 'The voice of every boy in the stories.', 'Optional. The boys use a free AI voice.']] as const).map(([g, title, what, tip]) => {
          const mine = (list || []).filter((v) => v.voice === g);
          return (
            <Fold key={g} id={`voice-${g}`} title={title} defaultOpen meta={!list ? 'Loading…' : mine.length ? `${mine.length} ${mine.length === 1 ? 'recording' : 'recordings'}` : 'No recording, an AI voice is used'}>
              <p>{what} <span className="muted">{tip}</span></p>
              {mine.length ? (
                <div>
                  {mine.map((v) => (
                    <div key={v.id} className="line wrap-sm">
                      <div className="grow col" style={{ gap: 8, minWidth: 220 }}>
                        <span className="row wrap" style={{ gap: 8 }}><span style={{ fontWeight: 550 }}>{v.name}</span>{v.use ? <span className="chip chip-ok">Used for cloning</span> : null}<span className="hint">{mb(v.size)}</span></span>
                        <audio src={`/api/voices/file?id=${encodeURIComponent(v.id)}`} controls preload="none" style={{ width: '100%' }} />
                      </div>
                      {!v.use ? <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={() => act({ action: 'use', id: v.id })}>Use this one</button> : null}
                      <button type="button" className="btn btn-text" disabled={!!busy} onClick={async () => { if (await ask({ title: 'Delete this recording?', text: v.name, ok: 'Delete' })) await act({ action: 'delete', id: v.id }); }}>Delete</button>
                    </div>
                  ))}
                </div>
              ) : null}
              <label className="btn btn-ghost" style={{ alignSelf: 'flex-start', opacity: busy ? 0.6 : 1 }}>{busy || 'Upload a recording'}<input type="file" className="sr-only" disabled={!!busy} accept="audio/*,video/mp4,video/quicktime" onChange={(e) => { const f = e.target.files?.[0]; void upload(f, g); e.target.value = ''; }} /></label>
              <p className="hint">MP3, WAV, M4A, AAC, OGG or a phone video, up to 60 MB. Recordings stay on your server.</p>
            </Fold>
          );
        })}
        <Fold id="voice-clone" title="Voice cloning" meta="Not switched on yet"><p className="muted">Recordings are saved now. Speaking with them comes later; until then the stories use Nova’s AI voices.</p></Fold>
      </Folds>
    </>
  );
}
