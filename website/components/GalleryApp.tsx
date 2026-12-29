'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAsk } from './Ask';
import { Fold, Folds } from './Accordion';
import FacelessCharacters from './FacelessCharacters';
import { LibraryTabs } from './PageTabs';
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
  const [tab, setTab] = useState<'photos' | 'videos'>('videos');
  const [page, setPage] = useState<'characters' | 'pictures' | 'voices'>('characters');
  useEffect(() => { const t = new URLSearchParams(window.location.search).get('tab'); if (t === 'pictures' || t === 'voices') setPage(t); }, []);
  const [enabled, setEnabled] = useState<boolean | null>(null); // the switch, until you press Save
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
    if (!(await ask({ title: 'Delete this file?', text: 'Clips already made keep it.', ok: 'Delete' }))) return;
    setBusy(true);
    try { await call('/api/gallery', { action: 'delete', kind: it.kind, id: it.id }); setMsg('Deleted.'); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function save() {
    if (enabled === null) return;
    setBusy(true);
    try { await call('/api/gallery', { action: 'settings', enabled }); setMsg('Saved.'); setErr(''); await load(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  const dirty = !!d && enabled !== null && enabled !== d.settings.enabled;
  const items = d ? (tab === 'photos' ? d.photos : d.videos) : [];

  function go(p: 'characters' | 'pictures' | 'voices') {
    setPage(p); setErr(''); setMsg('');
    window.history.replaceState(null, '', p === 'characters' ? '/gallery' : `/gallery?tab=${p}`);
  }

  return (
    <>
      <header className="page-head"><h1>Library</h1></header>
      <LibraryTabs at={page} onPick={(t) => { if (t === 'clips' || t === 'sources') return false; go(t); return true; }} />

      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner banner-ok" role="status">{msg}</div> : null}

      {page === 'characters' ? <FacelessCharacters /> : page === 'voices' ? <VoicesTab /> : (
        <>
          <section className="card">
            <div className="row wrap" style={{ justifyContent: 'space-between' }}>
              <div className="st-tabs" role="tablist" aria-label="Face cam files">
                <button type="button" role="tab" aria-selected={tab === 'videos'} onClick={() => setTab('videos')}>Face cam videos <span className="count">{d?.videos.length ?? 0}</span></button>
                <button type="button" role="tab" aria-selected={tab === 'photos'} onClick={() => setTab('photos')}>Pictures <span className="count">{d?.photos.length ?? 0}</span></button>
              </div>
              <label className="btn btn-primary" style={busy ? { opacity: 0.6 } : undefined}>{busy ? 'Uploading…' : tab === 'photos' ? 'Add pictures' : 'Add a video'}
                <input ref={input} type="file" className="sr-only" multiple disabled={busy} accept={tab === 'photos' ? 'image/*' : 'video/mp4,video/webm,video/quicktime'} onChange={(e) => void upload(e.target.files)} />
              </label>
            </div>
            <p className="hint">{tab === 'photos' ? 'Backup pictures, used only when there is no face cam video.' : 'This plays on top of every montage while the narrator talks. Several videos take turns. MP4, WebM or MOV, up to 60 MB.'}</p>
            {d && !items.length ? <div className="empty"><p>Nothing here yet.</p></div> : null}
            <div className="gal-grid">
              {items.map((it) => (
                <figure key={it.id} className="gal-item">
                  {it.kind === 'photos' ? <img src={`/api/gallery/file?kind=photos&id=${encodeURIComponent(it.id)}`} alt={it.name} loading="lazy" /> : <video src={`/api/gallery/file?kind=videos&id=${encodeURIComponent(it.id)}`} controls preload="metadata" playsInline />}
                  <figcaption className="row" style={{ justifyContent: 'space-between' }}><span className="hint truncate">{it.name}</span><button type="button" className="btn btn-text" disabled={busy} onClick={() => del(it)}>Delete</button></figcaption>
                </figure>
              ))}
            </div>
          </section>
          <Folds>
            <Fold id="gal-face" title="Face cam on montages" meta={enabled === null ? 'Loading…' : enabled ? 'On' : 'Off'}>
              <label className="switch-row">
                <span className="grow">Show the face cam on top of new montages<span className="hint">For montages from your Drive “My game” folder. Older montages stay as they are.</span></span>
                <span className="ai-switch"><input type="checkbox" role="switch" aria-label="Face cam on montages" checked={!!enabled} disabled={busy || enabled === null} onChange={(e) => setEnabled(e.target.checked)} /><span className="ai-switch-ui" aria-hidden="true" /></span>
              </label>
              {dirty ? <button type="button" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={save}>Save</button> : null}
            </Fold>
          </Folds>
        </>
      )}
    </>
  );
}
