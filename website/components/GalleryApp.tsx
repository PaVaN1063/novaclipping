'use client';

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useAsk } from './Ask';
import FacelessCharacters from './FacelessCharacters';
import VoicesTab from './VoicesTab';

type Item = { id: string; kind: 'photos' | 'videos'; name: string; size: number; at: string };
type Mouth = { x: number; y: number; w: number };
type Settings = { enabled: boolean; next: number; since: string | null; mouths: Record<string, Mouth> };
type Data = { settings: Settings; photos: Item[]; videos: Item[] };

async function call<T>(url: string, body?: object): Promise<T> {
  const r = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const j = (await r.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!r.ok || j.ok === false) throw new Error(j.error || `Something went wrong (${r.status}).`);
  return j;
}

// Shrink in the browser (phones send big photos): JPEG, at most 1000 px on the long side. A see-through
// background is filled with a bright colour, because the clip shows the picture in a rectangle box.
async function shrinkPhoto(f: File): Promise<string> {
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(`${f.name} is not a picture.`)); i.src = url; });
    const k = Math.min(1, 1000 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, c.width, c.height);
    grad.addColorStop(0, '#ffd6e8'); grad.addColorStop(1, '#ffe9a8');
    g.fillStyle = grad; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9);
  } finally { URL.revokeObjectURL(url); }
}
const readBlob = (f: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(new Error('Could not read the file.')); r.readAsDataURL(f); });
const MIMES: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
/** A video goes up in 2 MB pieces (one big request is refused with 413). */
async function uploadVideo(f: File) {
  const mime = f.type || MIMES[f.name.split('.').pop()?.toLowerCase() || ''] || '';
  const uid = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  const PIECE = 2 * 1024 * 1024;
  const total = Math.max(1, Math.ceil(f.size / PIECE));
  for (let i = 0; i < total; i++) {
    const data = await readBlob(f.slice(i * PIECE, (i + 1) * PIECE));
    await call('/api/gallery', { action: 'chunk', uid, index: i, data, mime, name: f.name, last: i === total - 1 });
  }
}
const readFile = (f: File) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error('Could not read the file.')); r.readAsDataURL(f); });


export default function GalleryApp() {
  const ask = useAsk();
  const [d, setD] = useState<Data | null>(null);
  const [tab, setTab] = useState<'photos' | 'videos' | 'faceless' | 'voices'>('videos');
  const [enabled, setEnabled] = useState<boolean | null>(null); // the switch, until you press Save
  const [mouth, setMouth] = useState<{ id: string; x: number; y: number; w: number } | null>(null); // mouth being marked
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { const j = await call<Data>('/api/gallery'); setD(j); setEnabled((x) => (x === null ? j.settings.enabled : x)); setErr(''); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true); setErr(''); setMsg('');
    let n = 0;
    try {
      for (const f of Array.from(files)) {
        if (tab === 'photos') await call('/api/gallery', { action: 'upload', data: await shrinkPhoto(f), name: f.name });
        else await uploadVideo(f);
        n++;
      }
      setMsg(`${n} ${tab === 'photos' ? (n === 1 ? 'photo' : 'photos') : (n === 1 ? 'video' : 'videos')} added.`);
    } catch (e) { setErr(`${e instanceof Error ? e.message : String(e)}${n ? ` (${n} added before it)` : ''}`); }
    finally { setBusy(false); if (input.current) input.current.value = ''; await load(); }
  }

  async function del(it: Item) {
    if (!(await ask({ title: 'Delete this file?', text: 'It is removed from the Gallery. Clips already made keep it.', ok: 'Delete' }))) return;
    setBusy(true);
    try { await call('/api/gallery', { action: 'delete', kind: it.kind, id: it.id }); setMsg('Deleted.'); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function save() {
    if (enabled === null) return;
    setBusy(true);
    try { await call('/api/gallery', { action: 'settings', enabled }); setMsg('Saved.'); setErr(''); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function saveMouth(clear = false) {
    if (!mouth) return;
    setBusy(true);
    try { await call('/api/gallery', { action: 'mouth', id: mouth.id, mouth: clear ? null : { x: mouth.x, y: mouth.y, w: mouth.w } }); setMsg(clear ? 'Mouth removed.' : 'Mouth saved. The gamer talks with the narrator on clips that have one.'); setMouth(null); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  function tapPicture(ev: ReactMouseEvent<HTMLDivElement>) {
    const r = ev.currentTarget.getBoundingClientRect();
    setMouth((m) => (m ? { ...m, x: Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) } : m));
  }

  const dirty = !!d && enabled !== null && enabled !== d.settings.enabled;
  const items = d && (tab === 'photos' || tab === 'videos') ? (tab === 'photos' ? d.photos : d.videos) : [];

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display">Gallery</h1>
          <p className="muted">Nova Videos: your face cam video for montages. Faceless: the characters of your animated story series. Voices: the recordings for voice cloning.</p>
        </div>
      </div>

      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner" role="status">{msg}</div> : null}

      {enabled !== null && (tab === 'photos' || tab === 'videos') ? (
        <section className="card">
          <div className="sg-settings">
            <div className="sg-setting">
              <span className="sg-label">Nova face cam on montages</span>
              <button type="button" role="switch" className="sg-switch" aria-checked={enabled} disabled={busy} onClick={() => setEnabled(!enabled)}>
                {enabled ? 'On — the Nova face cam covers the top, gameplay below' : 'Off — montages only get the watermark'}
                <span className="knob" aria-hidden />
              </button>
              <span className="hint">Each new montage from your Drive “My game” folder gets your Nova video on top (several videos take turns). Photos are only used when there is no video. Older montages stay as they are.</span>
            </div>
          </div>
          <div className="sg-actions">
            <button type="button" className="btn btn-primary" disabled={busy || !dirty} onClick={save}>Save</button>
            {dirty ? <span className="hint">You have changes that are not saved yet.</span> : null}
          </div>
        </section>
      ) : null}

      <section className="card">
        <div className="gal-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'videos'} className={`btn ${tab === 'videos' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('videos')}>📁 Nova Videos{d ? ` (${d.videos.length})` : ''}</button>
          <button type="button" role="tab" aria-selected={tab === 'photos'} className={`btn ${tab === 'photos' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('photos')}>📁 Nova Images{d ? ` (${d.photos.length})` : ''}</button>
          <button type="button" role="tab" aria-selected={tab === 'faceless'} className={`btn ${tab === 'faceless' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('faceless')}>🎭 Faceless</button>
          <button type="button" role="tab" aria-selected={tab === 'voices'} className={`btn ${tab === 'voices' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('voices')}>🎙️ Voices</button>
        </div>
        {tab === 'faceless' ? <FacelessCharacters /> : tab === 'voices' ? <VoicesTab /> : <>
        <p className="hint">
          {tab === 'photos'
            ? 'Backup pictures: only used when there is no Nova video. They show still (the moving-mouth lip-sync is off for now).'
            : 'Your face cam video, up to 60 MB (MP4, WebM or MOV). It plays looped (muted) on top of every montage while the narrator talks. Several videos take turns.'}
        </p>
        <div className="sg-actions">
          <label className="btn btn-primary" style={{ cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}>
            {busy ? 'Uploading…' : tab === 'photos' ? 'Add photos' : 'Add videos'}
            <input ref={input} type="file" hidden multiple disabled={busy} accept={tab === 'photos' ? 'image/*' : 'video/mp4,video/webm,video/quicktime'} onChange={(e) => void upload(e.target.files)} />
          </label>
        </div>
        {mouth ? (
          <div className="gal-mouth">
            <b>Tap her mouth</b>
            <span className="hint">Tap the middle of her mouth, then make the box a little bigger than her lips with the slider.</span>
            <div className="gal-mouth-pic" onClick={tapPicture}>
              <img src={`/api/gallery/file?kind=photos&id=${encodeURIComponent(mouth.id)}`} alt="Tap her mouth" />
              <span className="gal-mouth-box" style={{ left: `${(mouth.x - mouth.w / 2) * 100}%`, top: `${mouth.y * 100}%`, width: `${mouth.w * 100}%`, aspectRatio: '5 / 3', transform: 'translateY(-50%)' }} />
            </div>
            <input type="range" min={4} max={30} step={1} value={Math.round(mouth.w * 100)} onChange={(e) => setMouth({ ...mouth, w: Number(e.target.value) / 100 })} style={{ width: '100%' }} />
            <div className="sg-actions">
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => saveMouth()}>Save mouth</button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => saveMouth(true)}>Remove mouth</button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setMouth(null)}>Cancel</button>
            </div>
          </div>
        ) : null}
        {d && !items.length ? <p className="muted">Nothing here yet.</p> : null}
        <div className="gal-grid">
          {items.map((it) => (
            <figure key={it.id} className="gal-item">
              {it.kind === 'photos'
                ? <img src={`/api/gallery/file?kind=photos&id=${encodeURIComponent(it.id)}`} alt={it.name} loading="lazy" />
                : <video src={`/api/gallery/file?kind=videos&id=${encodeURIComponent(it.id)}`} controls preload="metadata" playsInline />}
              <figcaption className="hint">{it.name}</figcaption>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => del(it)}>Delete</button>
            </figure>
          ))}
        </div>
        </>}
      </section>
    </>
  );
}
