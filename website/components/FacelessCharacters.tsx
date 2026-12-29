'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Fold, Folds } from './Accordion';
import { useAsk } from './Ask';
import { IconPlus, IconX } from './Icons';
import PictureDraft, { type Draft as NewPicture } from './PictureDraft';

type Group = 'main' | 'npc' | 'background';
type Voice = 'female' | 'male' | 'none';
type Img = { file: string; label: string; at: string; size: number };
type Character = { id: string; name: string; group: Group; role: string; look: string; voice: Voice; images: Img[]; createdAt: string };
type Data = { characters: Character[]; expressions: string[]; drafts: Record<string, NewPicture>; imageAi: boolean };
type Draft = { id?: string; name: string; group: Group; role: string; look: string; voice: Voice };

const GROUPS: { key: Group; label: string; empty: string }[] = [
  { key: 'main', label: 'Main characters', empty: 'No main characters yet.' },
  { key: 'npc', label: 'Side characters', empty: 'No side characters yet: the manager, the guard, the salesgirl.' },
  { key: 'background', label: 'Places', empty: 'No places yet. These are the backgrounds of your stories.' },
];
const VOICE: Record<Voice, string> = { female: 'Woman’s voice', male: 'Man’s voice', none: 'No voice' };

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

/** Library → Characters: the cast of the animated story series. */
export default function FacelessCharacters() {
  const ask = useAsk();
  const [d, setD] = useState<Data | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [idea, setIdea] = useState(''); // one line for "Create with AI"
  const [note, setNote] = useState(''); // what to change on an approved picture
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
    const j = await run({ action: draft.id ? 'update' : 'create', ...draft }, draft.id ? 'Saved.' : `${draft.name} is added. Now add their pictures.`);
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

  const cur = open ? d?.characters.find((c) => c.id === open) || null : null;
  const newOne = (group: Group) => { setOpen(null); setDraft({ name: '', group, role: '', look: '', voice: group === 'background' ? 'none' : 'female' }); };

  async function invent(group: Group) {
    setBusy(true); setErr(''); setMsg('');
    try {
      const j = await call<Data & { created: Character }>({ action: 'invent', idea, group });
      setD(j); setIdea(''); setDraft(null); setOpen(j.created.id);
      setMsg(`${j.created.name} is in the Library.${j.imageAi ? ' The picture is being drawn, say yes to it when it is ready.' : ''}`);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  const editor = draft ? (
    <div className="col">
      <h2 style={{ fontSize: 20 }}>{draft.id ? `Edit ${draft.name}` : draft.group === 'background' ? 'New place' : 'New character'}</h2>
      {!draft.id ? (
        <div className="col" style={{ gap: 12, paddingBottom: 18, borderBottom: '1px solid var(--border)' }}>
          <label className="field"><span>{draft.group === 'background' ? 'Describe the place in one line' : 'Describe them in one line'}</span>
            <textarea className="textarea" rows={3} autoFocus value={idea} maxLength={400} placeholder={draft.group === 'background' ? 'A rooftop pool party at night' : 'A rude rich old lady with a tiny dog'} onChange={(e) => setIdea(e.target.value)} />
          </label>
          <button type="button" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy || idea.trim().length < 3} onClick={() => invent(draft.group)}>{busy ? 'Creating…' : 'Create with AI'}</button>
          <p className="hint">Nova gives them a name, a look{draft.group === 'background' ? '' : ', a role and a voice'}, and draws the picture. Or fill it in yourself:</p>
        </div>
      ) : null}
      <label className="field"><span>Name</span><input className="input" value={draft.name} maxLength={40} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
      <label className="field"><span>Kind</span>
        <select className="select" value={draft.group} onChange={(e) => setDraft({ ...draft, group: e.target.value as Group })}>{GROUPS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
      </label>
      {draft.group !== 'background' ? (
        <label className="field"><span>Voice</span>
          <select className="select" value={draft.voice} onChange={(e) => setDraft({ ...draft, voice: e.target.value as Voice })}>{(Object.keys(VOICE) as Voice[]).map((v) => <option key={v} value={v}>{VOICE[v]}</option>)}</select>
        </label>
      ) : null}
      <label className="field"><span>Role in the stories</span><input className="input" value={draft.role} maxLength={200} onChange={(e) => setDraft({ ...draft, role: e.target.value })} /></label>
      <label className="field"><span>{draft.group === 'background' ? 'What it looks like' : 'Clothes, hair, age'}</span><textarea className="textarea" rows={3} value={draft.look} maxLength={400} onChange={(e) => setDraft({ ...draft, look: e.target.value })} /></label>
      <div className="row"><button type="button" className="btn btn-primary" disabled={busy || !draft.name.trim()} onClick={saveDraft}>Save</button><button type="button" className="btn btn-text" disabled={busy} onClick={() => setDraft(null)}>Cancel</button></div>
    </div>
  ) : null;

  const card = cur ? (
    <>
      <div className="row" style={{ alignItems: 'flex-start', marginBottom: 14 }}>
        <div className="grow"><h2 style={{ fontSize: 25 }}>{cur.name}</h2><p className="hint" style={{ marginTop: 4 }}>{[cur.role, cur.group === 'background' ? '' : VOICE[cur.voice]].filter(Boolean).join('. ')}</p></div>
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => setOpen(null)}><IconX /></button>
      </div>
      {d?.drafts[cur.id] ? <div style={{ marginBottom: 14 }}><PictureDraft id={cur.id} name="New picture" draft={d.drafts[cur.id]} onDone={load} onError={setErr} /></div> : null}
      {!cur.images.length ? <div className="empty" style={{ marginBottom: 14 }}><p>No pictures yet. Start with one picture that shows the whole body.</p></div> : (
        <div className="char-pics">
          {cur.images.map((i) => (
            <figure key={i.file}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src(cur, i)} alt={`${cur.name}, ${i.label}`} loading="lazy" />
              <select className="select" value={(d?.expressions || []).includes(i.label) ? i.label : ''} onChange={(e) => void run({ action: 'image-label', id: cur.id, file: i.file, label: e.target.value })} aria-label="Mood of this picture">
                {!(d?.expressions || []).includes(i.label) ? <option value="">{i.label}</option> : null}
                {(d?.expressions || []).map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
              <button type="button" className="btn btn-text" disabled={busy} onClick={async () => { if (await ask({ title: 'Delete this picture?', text: `${cur.name}, ${i.label}`, ok: 'Delete' })) void run({ action: 'image-delete', id: cur.id, file: i.file }, 'Picture deleted.'); }}>Delete</button>
            </figure>
          ))}
        </div>
      )}
      <Folds plain>
        {cur.images.length && !d?.drafts[cur.id] ? (
          <Fold id="char-change" title="Change the picture" meta="Type it, AI draws it again">
            <label className="field"><span>What should change?</span><textarea className="textarea" rows={2} value={note} maxLength={300} placeholder={cur.group === 'background' ? 'Night time, a red carpet' : 'Shorter hair, blue jacket'} onChange={(e) => setNote(e.target.value)} /></label>
            <button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} disabled={busy || !d?.imageAi || note.trim().length < 3} onClick={async () => { await run({ action: 'draw', id: cur.id, label: 'base', note }); setNote(''); }}>Draw again</button>
            <p className="hint">The picture you have stays until you say yes to the new one.</p>
          </Fold>
        ) : null}
        <Fold id="char-add" title="Add a picture" defaultOpen={!cur.images.length} meta="Upload it, or draw it with AI">
          {cur.group !== 'background' ? <label className="field"><span>Mood</span><select className="select" value={label} onChange={(e) => setLabel(e.target.value)}>{(d?.expressions || []).map((x) => <option key={x} value={x}>{x}</option>)}</select></label> : null}
          <div className="row wrap">
            <label className="btn btn-primary" style={busy ? { opacity: 0.6 } : undefined}>{busy ? 'Uploading…' : 'Upload'}<input ref={input} type="file" className="sr-only" multiple disabled={busy} accept="image/png,image/jpeg,image/webp" onChange={(e) => void upload(cur, e.target.files)} /></label>
            <button type="button" className="btn btn-ghost" disabled={busy || !d?.imageAi || !!d.drafts[cur.id]} onClick={() => run({ action: 'draw', id: cur.id, label: cur.group === 'background' ? 'base' : label })}>Draw with AI</button>
          </div>
          <p className="hint">{d && !d.imageAi ? <a href="/settings#pictures">Set up AI pictures first</a> : 'If you upload several at once, the file names become the moods.'}</p>
        </Fold>
        <Fold id="char-look" title="Look" meta={cur.look || 'Not written yet'}><p>{cur.look || 'Press Edit to describe clothes, hair and age. The AI uses it in every prompt.'}</p></Fold>
        <Fold id="char-more" title="Edit or delete" meta="">
          <div className="row wrap">
            <button type="button" className="btn btn-ghost" onClick={() => setDraft({ id: cur.id, name: cur.name, group: cur.group, role: cur.role, look: cur.look, voice: cur.voice })}>Edit</button>
            <button type="button" className="btn btn-text" style={{ color: 'var(--danger)' }} disabled={busy} onClick={async () => { if (await ask({ title: `Delete ${cur.name}?`, text: 'All their pictures are deleted from the server too.', ok: 'Delete', danger: true })) { await run({ action: 'delete', id: cur.id }, `${cur.name} is deleted.`); setOpen(null); } }}>Delete</button>
          </div>
        </Fold>
      </Folds>
    </>
  ) : null;

  return (
    <>
      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner banner-ok" role="status">{msg}</div> : null}
      <section className="split">
        <div className="split-main">
          <Folds label="Characters and places">
            {GROUPS.map((x, n) => {
              const list = (d?.characters || []).filter((c) => c.group === x.key).sort((a, b) => Number(!!b.images.length) - Number(!!a.images.length));
              const wait = list.filter((c) => d?.drafts[c.id]?.state === 'ready').length;
              return (
                <Fold key={x.key} id={`chars-${x.key}`} title={x.label} defaultOpen={n === 0} meta={!d ? 'Loading…' : wait ? <span style={{ color: 'var(--warn)' }}>{wait} waiting for your OK</span> : !list.length ? 'None yet' : `${list.filter((c) => c.images.length).length} of ${list.length} have pictures`}>
                  {d && !list.length ? <p className="muted">{x.empty}</p> : null}
                  <div className="chars">
                    {list.map((c) => {
                      const im = cover(c);
                      return (
                        <button key={c.id} type="button" className="pick" aria-pressed={open === c.id} onClick={() => { setDraft(null); setOpen(c.id); }}>
                          <span className="pic">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            {im ? <img src={src(c, im)} alt="" loading="lazy" /> : <span className="no-pic">{c.name.slice(0, 1)}</span>}
                            {d?.drafts[c.id] ? <span className="pic-len">New picture</span> : null}
                          </span>
                          <span className="pick-t">{c.name}</span>
                          <span className="pick-n">{c.images.length ? `${c.images.length} ${c.images.length === 1 ? 'picture' : 'pictures'}` : 'No picture yet'}</span>
                        </button>
                      );
                    })}
                  </div>
                  <button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => newOne(x.key)}><IconPlus /> {x.key === 'background' ? 'Add a place' : 'Add a character'}</button>
                </Fold>
              );
            })}
          </Folds>
        </div>
        {cur || draft ? (
          <>
            <button type="button" className="side-scrim" aria-label="Close" onClick={() => { setOpen(null); setDraft(null); }} />
            <aside className="card side open" aria-label="Chosen character">{editor || card}</aside>
          </>
        ) : null}
      </section>
    </>
  );
}
