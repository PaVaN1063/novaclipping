'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAsk } from './Ask';
import PictureDraft, { type Draft as NewPicture } from './PictureDraft';

type Group = 'main' | 'npc' | 'background';
type Voice = 'female' | 'male' | 'none';
type Img = { file: string; label: string; at: string; size: number };
type Character = { id: string; name: string; group: Group; role: string; look: string; voice: Voice; images: Img[]; createdAt: string };
type Data = { characters: Character[]; expressions: string[]; drafts: Record<string, NewPicture>; imageAi: boolean };
type Draft = { id?: string; name: string; group: Group; role: string; look: string; voice: Voice };

const GROUPS: { key: Group; label: string; empty: string }[] = [
  { key: 'main', label: 'Main characters', empty: 'No main characters yet — add Leo, Meera, Victoria…' },
  { key: 'npc', label: 'NPC characters', empty: 'No NPCs yet — the manager, the salesgirl, the guard…' },
  { key: 'background', label: 'Backgrounds', empty: 'No backgrounds yet — places and scenes the stories happen in.' },
];
const VOICE: Record<Voice, string> = { female: '👩 Female voice', male: '👨 Male voice', none: 'No voice' };

async function call<T>(body?: object): Promise<T> {
  const r = await fetch('/api/characters', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const j = (await r.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!r.ok || j.ok === false) throw new Error(j.error || `Something went wrong (${r.status}).`);
  return j;
}

// Shrink in the browser to at most 1400 px; PNGs stay PNG (keeps a see-through background).
async function shrink(f: File): Promise<string> {
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(`${f.name} is not a picture.`)); i.src = url; });
    const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return f.type === 'image/png' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.92);
  } finally { URL.revokeObjectURL(url); }
}

const src = (c: Character, i: Img) => `/api/characters/file?id=${encodeURIComponent(c.id)}&file=${encodeURIComponent(i.file)}`;
const cover = (c: Character) => c.images.find((i) => i.label === 'base') || c.images[0] || null;

/** Gallery → Faceless: the cast of the animated story series. */
export default function FacelessCharacters() {
  const ask = useAsk();
  const [d, setD] = useState<Data | null>(null);
  const [group, setGroup] = useState<Group>('main');
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [label, setLabel] = useState('base');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { setD(await call<Data>()); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const making = !!d && Object.values(d.drafts).some((x) => x.state === 'making');
  useEffect(() => { if (!making) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [making, load]);

  async function run(body: object, done?: string) {
    setBusy(true); setErr(''); setMsg('');
    try { const j = await call<Data & { created?: Character }>(body); setD(j); if (done) setMsg(done); return j; }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); return null; }
    finally { setBusy(false); }
  }

  async function saveDraft() {
    if (!draft) return;
    const j = await run({ action: draft.id ? 'update' : 'create', ...draft }, draft.id ? 'Saved.' : `${draft.name} added — now add their pictures.`);
    if (j) { if (j.created) setOpen(j.created.id); setDraft(null); }
  }

  async function upload(c: Character, files: FileList | null) {
    if (!files?.length) return;
    setBusy(true); setErr(''); setMsg('');
    let n = 0;
    try {
      for (const f of Array.from(files)) {
        const lbl = files.length === 1 ? label : (f.name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').slice(0, 30) || label);
        setD(await call<Data>({ action: 'image', id: c.id, data: await shrink(f), label: lbl }));
        n++;
      }
      setMsg(`${n} picture${n === 1 ? '' : 's'} added to ${c.name}.`);
    } catch (e) { setErr(`${e instanceof Error ? e.message : String(e)}${n ? ` (${n} added before it)` : ''}`); }
    finally { setBusy(false); if (input.current) input.current.value = ''; }
  }

  const list = d?.characters.filter((c) => c.group === group) || [];
  const cur = open ? d?.characters.find((c) => c.id === open) || null : null;
  const g = GROUPS.find((x) => x.key === group)!;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <p className="hint">The cast of your animated story series. Each character keeps one picture per expression, a short role and look, and the voice that speaks for them (all girls: the female cloned voice, all boys: the male one). The Stories studio uses them for scripts and Flow prompts.</p>
      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner" role="status">{msg}</div> : null}

      <div className="gal-tabs" role="tablist">
        {GROUPS.map((x) => (
          <button key={x.key} type="button" role="tab" aria-selected={group === x.key} className={`btn ${group === x.key ? 'btn-primary' : 'btn-ghost'}`} onClick={() => { setGroup(x.key); setOpen(null); }}>
            📁 {x.label}{d ? ` (${d.characters.filter((c) => c.group === x.key).length})` : ''}
          </button>
        ))}
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setDraft({ name: '', group, role: '', look: '', voice: group === 'background' ? 'none' : 'female' })}>+ Add {group === 'background' ? 'background' : 'character'}</button>
      </div>

      {draft ? (
        <div className="card" style={{ gap: 10, background: 'var(--surface-2)' }}>
          <b>{draft.id ? `Edit ${draft.name}` : 'New'}</b>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
            <label className="field"><span>Name</span><input className="input" value={draft.name} maxLength={40} placeholder="Leo" onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            <label className="field"><span>Folder</span>
              <select className="select" value={draft.group} onChange={(e) => setDraft({ ...draft, group: e.target.value as Group })}>
                {GROUPS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
              </select>
            </label>
            <label className="field"><span>Voice</span>
              <select className="select" value={draft.voice} onChange={(e) => setDraft({ ...draft, voice: e.target.value as Voice })}>
                {(Object.keys(VOICE) as Voice[]).map((v) => <option key={v} value={v}>{VOICE[v]}</option>)}
              </select>
            </label>
          </div>
          <label className="field"><span>Role in the stories</span><input className="input" value={draft.role} maxLength={200} placeholder="The underestimated hero — looks ordinary, turns out rich" onChange={(e) => setDraft({ ...draft, role: e.target.value })} /></label>
          <label className="field"><span>Look (clothes, hair, age)</span><textarea className="input" rows={2} value={draft.look} maxLength={400} placeholder="25, curly dark-blond hair, freckles, plain black t-shirt, dark jeans" onChange={(e) => setDraft({ ...draft, look: e.target.value })} /></label>
          <div className="sg-actions">
            <button type="button" className="btn btn-primary" disabled={busy || !draft.name.trim()} onClick={saveDraft}>Save</button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
          </div>
        </div>
      ) : null}

      {cur ? (
        <div className="card" style={{ gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <b style={{ fontSize: 18 }}>{cur.name}</b>
              <span className="hint">{VOICE[cur.voice]}{cur.role ? ` · ${cur.role}` : ''}</span>
              {cur.look ? <span className="hint">👕 {cur.look}</span> : null}
            </div>
            <div className="sg-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setDraft({ id: cur.id, name: cur.name, group: cur.group, role: cur.role, look: cur.look, voice: cur.voice })}>Edit</button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={async () => { if (await ask({ title: `Delete ${cur.name}?`, text: 'The character and all their pictures are deleted from the VM.', ok: 'Delete', danger: true })) { await run({ action: 'delete', id: cur.id }, `${cur.name} deleted.`); setOpen(null); } }}>Delete</button>
              <button type="button" className="btn btn-ghost" onClick={() => setOpen(null)}>Close</button>
            </div>
          </div>
          <div className="sg-actions" style={{ alignItems: 'center' }}>
            <select className="select" value={label} onChange={(e) => setLabel(e.target.value)} style={{ width: 160 }} aria-label="Expression">
              {(d?.expressions || []).map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <label className="btn btn-primary" style={{ cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}>
              {busy ? 'Uploading…' : 'Add picture'}
              <input ref={input} type="file" hidden multiple disabled={busy} accept="image/png,image/jpeg,image/webp" onChange={(e) => void upload(cur, e.target.files)} />
            </label>
            <button type="button" className="btn btn-ghost" disabled={busy || !d?.imageAi || !!d.drafts[cur.id]} title={d?.imageAi ? 'AI makes this picture; you approve it before it is used' : 'Add the Cloudflare key in Settings → AI first'} onClick={() => run({ action: 'draw', id: cur.id, label: cur.group === 'background' ? 'base' : label })}>✨ Make with AI</button>
            {d && !d.imageAi ? <a className="hint" href="/settings#pictures">Set up AI pictures</a> : null}
            <span className="hint">Pick the expression, then add its picture. Several files at once take their file names as labels (e.g. “crying.png”).</span>
          </div>
          {d?.drafts[cur.id] ? <div style={{ maxWidth: 340 }}><PictureDraft id={cur.id} name={cur.name} draft={d.drafts[cur.id]} onDone={load} onError={setErr} /></div> : null}
          {!cur.images.length ? <p className="muted">No pictures yet. Start with the <b>base</b> full-body picture.</p> : null}
          <div className="gal-grid">
            {cur.images.map((i) => (
              <figure key={i.file} className="gal-item">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src(cur, i)} alt={`${cur.name} — ${i.label}`} loading="lazy" style={{ background: 'repeating-conic-gradient(#8882 0 25%, transparent 0 50%) 0 0 / 16px 16px' }} />
                <select className="select" value={(d?.expressions || []).includes(i.label) ? i.label : ''} onChange={(e) => void run({ action: 'image-label', id: cur.id, file: i.file, label: e.target.value })} aria-label="Expression">
                  {!(d?.expressions || []).includes(i.label) ? <option value="">{i.label}</option> : null}
                  {(d?.expressions || []).map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={async () => { if (await ask({ title: 'Delete this picture?', text: `${cur.name} — ${i.label}`, ok: 'Delete' })) void run({ action: 'image-delete', id: cur.id, file: i.file }, 'Picture deleted.'); }}>Delete</button>
              </figure>
            ))}
          </div>
        </div>
      ) : null}

      {d && !list.length && !draft ? <p className="muted">{g.empty}</p> : null}
      <div className="gal-grid">
        {list.map((c) => {
          const im = cover(c);
          return (
            <figure key={c.id} className="gal-item" style={{ cursor: 'pointer', outline: open === c.id ? '2px solid var(--accent)' : undefined }} onClick={() => setOpen(c.id)}>
              {im
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={src(c, im)} alt={c.name} loading="lazy" />
                : <div style={{ aspectRatio: '3 / 4', display: 'grid', placeItems: 'center', background: 'var(--surface-2)', borderRadius: 10, fontSize: 32 }}>👤</div>}
              <figcaption><b>{c.name}</b>{d?.drafts[c.id] ? <span className="chip chip-warn" style={{ marginLeft: 6 }}>New picture</span> : null}<br /><span className="hint">{c.images.length} picture{c.images.length === 1 ? '' : 's'} · {VOICE[c.voice]}</span>{c.role ? <><br /><span className="hint">{c.role}</span></> : null}</figcaption>
            </figure>
          );
        })}
      </div>
    </div>
  );
}
