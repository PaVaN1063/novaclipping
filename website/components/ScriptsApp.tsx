'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAsk } from './Ask';
import PictureDraft, { type Draft as NewPicture } from './PictureDraft';
import StoryShots, { type ShotList } from './StoryShots';

type Line = { id: string; who: string; name: string; emotion: string; text: string };
type Build = { state: 'queued' | 'building' | 'done' | 'failed'; step: string | null; error: string | null; clipId: string | null; at: string };
type Readiness = { ready: boolean; missing: string[]; needs: { female: boolean; male: boolean } };
type Voices = { female: string; male: string };
type Script = { id: string; createdAt: string; day: string; auto: boolean; title: string; logline: string; lines: Line[]; cast: string[]; status: 'draft' | 'saved'; savedAt: string | null; by: string | null; voices: Voices; build: Build | null; readiness: Readiness; needs: Need[]; hasBefore: boolean; shots: ShotList | null; shotState: { making: boolean; error: string | null } };
type Need = { key: string; kind: 'character' | 'background'; name: string; look: string; id: string | null; draft: NewPicture | null };
type Char = { id: string; name: string; group: string; voice: string; image: string | null; pictures: number };
type Opt = { id: string; label: string };
type Data = { imageAi: boolean; scripts: Script[]; characters: Char[]; voiceOptions: { female: Opt[]; male: Opt[] }; clone: { ready: boolean; female: boolean; male: boolean }; running: boolean; error: string | null };
type EditLine = Line & { prev: string | null; fixing?: boolean };
type Draft = { title: string; lines: EditLine[] };

const NARRATOR = 'narrator';
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

async function call<T>(body?: object): Promise<T> {
  const r = await fetch('/api/scripts', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const j = (await r.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!r.ok || j.ok === false) throw new Error(j.error || `Something went wrong (${r.status}).`);
  return j;
}

function Avatar({ c, size = 36 }: { c: Char | null; size?: number }) {
  const s = { width: size, height: size, borderRadius: '50%', flex: 'none', objectFit: 'cover' as const, background: 'var(--surface-2)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: size * 0.4, fontWeight: 700 };
  if (!c) return <span style={s} aria-hidden>🎙️</span>;
  if (c.image) return <img src={`/api/characters/file?id=${encodeURIComponent(c.id)}&file=${encodeURIComponent(c.image)}`} alt="" style={s} />;
  return <span style={s} aria-hidden>{c.name.slice(0, 1)}</span>;
}

// Scripts: a new story script every day for the faceless series. Edit lines, ✨ polish them, Save = AI picks the cast.
export default function ScriptsApp() {
  const ask = useAsk();
  const [d, setD] = useState<Data | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [editing, setEditing] = useState<Record<string, boolean>>({}); // line ids with the text box open
  const [idea, setIdea] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => {
    try { const j = await call<Data>(); setD(j); setOpen((o) => o ?? j.scripts[0]?.id ?? null); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const building = !!d?.scripts.some((s) => s.shotState.making || s.needs.some((n) => n.draft?.state === 'making') || (s.build && (s.build.state === 'queued' || s.build.state === 'building')));
  useEffect(() => {
    if (!d?.running && !building) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [d?.running, building, load]);

  const charOf = (id: string) => d?.characters.find((c) => c.id === id) || null;

  async function write() {
    setErr(''); setMsg('');
    try { setD(await call<Data>({ action: 'new', idea })); setIdea(''); setMsg('Writing a new script… about 30 seconds.'); setOpen(null); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  function draftOf(s: Script): Draft {
    return drafts[s.id] || { title: s.title, lines: s.lines.map((l) => ({ ...l, prev: null })) };
  }
  function change(s: Script, fn: (dr: Draft) => Draft) {
    setDrafts((all) => ({ ...all, [s.id]: fn(all[s.id] || { title: s.title, lines: s.lines.map((l) => ({ ...l, prev: null })) }) }));
  }
  const setLine = (s: Script, id: string, p: Partial<EditLine>) => change(s, (dr) => ({ ...dr, lines: dr.lines.map((l) => (l.id === id ? { ...l, ...p } : l)) }));

  async function fix(s: Script, l: EditLine) {
    setErr('');
    setLine(s, l.id, { fixing: true });
    try {
      const j = await call<{ text: string }>({ action: 'fix', text: l.text, speaker: l.name, emotion: l.emotion });
      setLine(s, l.id, { prev: l.text, text: j.text, fixing: false });
    } catch (e) { setLine(s, l.id, { fixing: false }); setErr(e instanceof Error ? e.message : String(e)); }
  }

  function speaker(s: Script, l: EditLine, v: string) {
    const c = charOf(v);
    setLine(s, l.id, { who: v, name: v === NARRATOR ? 'Narrator' : c ? c.name : l.name });
  }

  async function save(s: Script) {
    const dr = drafts[s.id];
    setBusy(true); setErr(''); setMsg('');
    try {
      const j = await call<Data>({ action: 'save', id: s.id, title: dr?.title ?? s.title, lines: (dr?.lines ?? s.lines).map(({ id, who, name, emotion, text }) => ({ id, who, name, emotion, text })) });
      setD(j);
      setDrafts((all) => { const n = { ...all }; delete n[s.id]; return n; });
      setEditing({});
      setMsg('Script saved — the AI picked the cast. Change anyone with the dropdowns (press ✏️ on a line).');
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function voices(s: Script, g: 'female' | 'male', v: string) {
    setErr('');
    try { setD(await call<Data>({ action: 'voices', id: s.id, [g]: v })); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  /** Any change to the shots; the page shows what the server answers. */
  const act = useCallback(async (body: object) => { const j = await call<Partial<Data>>(body); if (j.scripts) setD(j as Data); }, []);

  async function drawMissing(s: Script) {
    const todo = s.needs.filter((n) => !n.draft || n.draft.state === 'failed');
    if (!(await ask({ title: `Make ${todo.length} picture${todo.length === 1 ? '' : 's'} with AI?`, text: `${todo.map((n) => n.name).join(', ')}. You approve or change each one before it is used.`, ok: '✨ Make them' }))) return;
    setErr('');
    try { await act({ action: 'draw-missing', id: s.id }); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function rewrite(s: Script, action: 'rewrite' | 'swap') {
    const text = action === 'rewrite' ? `The AI rewrites “${s.title}” with a bigger humiliation, a public reveal and shocked faces, then makes new shots. You can go back to the old version.` : 'The older version comes back and its shots are made again.';
    if (!(await ask({ title: action === 'rewrite' ? 'Rewrite this story?' : 'Bring back the old version?', text, ok: action === 'rewrite' ? '😱 Rewrite' : 'Bring it back' }))) return;
    setErr(''); setMsg('');
    try { await act({ action, id: s.id }); cancel(s); setMsg(action === 'rewrite' ? 'Rewriting the story… about a minute, then the new shots appear.' : 'The old version is back. New shots are being made.'); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function refresh() {
    setBusy(true); setErr(''); setMsg('');
    try {
      const j = await call<Data & { refreshed?: { scripts: number; matched: number } }>({ action: 'refresh' });
      setD(j);
      const r = j.refreshed;
      const ready = j.scripts.filter((x) => x.readiness.ready).length;
      setMsg(`Checked ${r?.scripts ?? j.scripts.length} scripts against ${j.characters.length} characters${r?.matched ? ` — ${r.matched} line${r.matched === 1 ? '' : 's'} got their character` : ''}. ${ready} ready to build.`);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function del(s: Script) {
    if (!(await ask({ title: 'Delete this script?', text: s.title, ok: 'Delete' }))) return;
    setBusy(true);
    try { setD(await call<Data>({ action: 'delete', id: s.id })); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  function cancel(s: Script) {
    setDrafts((all) => { const n = { ...all }; delete n[s.id]; return n; });
    setEditing((e) => { const n = { ...e }; for (const l of s.lines) delete n[l.id]; return n; });
  }

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display">Scripts</h1>
          <p className="muted">A new Leo story every morning: they laugh at him, then everyone finds out who he is. It comes already split into 6 shots. Copy each shot’s prompt into Google Flow, drop the clip back here, and Nova joins them into the day’s video for your approval.</p>
        </div>
        <button type="button" className="btn btn-ghost" disabled={busy || !d} onClick={refresh} title="Load the scripts again and look for new characters and pictures">{busy ? 'Checking…' : '🔄 Refresh'}</button>
      </div>

      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner" role="status">{msg}</div> : null}
      {d?.error && !d.running ? <p className="error">Last try failed: {d.error}</p> : null}
      {d && !d.characters.length ? <p className="hint">No characters in Gallery → Faceless yet, so scripts use the planned cast names. Add the characters to see their pictures here and pick them in the dropdowns.</p> : null}

      <section className="card" style={{ gap: 10 }}>
        <label className="field"><span>Story idea (optional)</span>
          <input className="input" value={idea} maxLength={400} placeholder="e.g. Leo is laughed at in a car showroom, then pays cash" onChange={(e) => setIdea(e.target.value)} />
        </label>
        <div className="sg-actions">
          <button type="button" className="btn btn-primary" disabled={!d || d.running} onClick={write}>{d?.running ? 'Writing…' : '✨ Write a new script'}</button>
          <span className="hint">Leave the idea empty and the AI picks a fresh story.</span>
        </div>
      </section>

      {!d ? <p className="muted">Loading…</p> : !d.scripts.length ? (
        <section className="card"><p className="muted">No scripts yet. Today’s script is written after 7 AM, or press “Write a new script”.</p></section>
      ) : d.scripts.map((s) => {
        const dr = drafts[s.id];
        const view = draftOf(s);
        const cast = s.cast.map(charOf).filter(Boolean) as Char[];
        const isOpen = open === s.id;
        return (
          <section key={s.id} className="card" style={{ gap: 12 }}>
            <button type="button" onClick={() => setOpen(isOpen ? null : s.id)} style={{ all: 'unset', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
              <span>
                <strong>{s.title}</strong>{' '}
                <span className={`chip ${s.status === 'saved' ? 'chip-ok' : 'chip-accent'}`}>{s.status === 'saved' ? 'Saved' : 'Draft'}</span>
                {dr ? <span className="chip chip-warn" style={{ marginLeft: 6 }}>Not saved</span> : null}
                <br /><span className="muted" style={{ fontSize: 13 }}>{when(s.createdAt)} · {s.lines.length} lines · {s.auto ? 'daily' : 'on demand'}{s.by ? ` · ${s.by}` : ''}</span>
              </span>
              <span className="muted">{isOpen ? '▲' : '▼'}</span>
            </button>

            {isOpen ? (
              <>
                {s.logline ? <p style={{ margin: 0 }}>{s.logline}</p> : null}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="hint">{s.status === 'saved' ? 'Cast (picked by the AI)' : 'Cast — press Save and the AI picks a character for every speaker'}</span>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    {cast.length ? cast.map((c) => (
                      <span key={c.id} className="chip" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', padding: '4px 10px 4px 4px' }}><Avatar c={c} size={28} />{c.name}</span>
                    )) : <span className="muted" style={{ fontSize: 13 }}>Nobody cast yet.</span>}
                  </div>
                </div>

                <div className="card" style={{ gap: 10, background: 'var(--surface-2)', padding: 12 }}>
                  {s.readiness.ready ? null
                    : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <strong>⚠️ Still missing</strong>
                        {s.readiness.missing.map((m) => <span key={m} style={{ fontSize: 14 }}>• {m}</span>)}
                      </div>
                    )}
                  {s.needs.length ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <strong>🎭 Missing pictures ({s.needs.length})</strong>
                      <span style={{ fontSize: 14 }}>{s.needs.filter((n) => !n.draft).map((n) => `${n.kind === 'background' ? '🏙' : '👤'} ${n.name}`).join(' · ')}</span>
                      {s.needs.some((n) => !n.draft || n.draft.state === 'failed') ? (
                        <div className="sg-actions">
                          <button type="button" className="btn btn-primary" disabled={!d.imageAi || s.shotState.making} onClick={() => drawMissing(s)}>✨ Generate missing pictures</button>
                          {!d.imageAi ? <a className="hint" href="/settings#pictures">Add the Cloudflare key first</a> : null}
                        </div>
                      ) : null}
                      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
                        {s.needs.map((n) => (n.id && n.draft ? <PictureDraft key={n.key} id={n.id} name={n.name} draft={n.draft} onDone={load} onError={setErr} /> : null))}
                      </div>
                    </div>
                  ) : null}
                  <StoryShots scriptId={s.id} title={s.title} list={s.shots} state={s.shotState} characters={d.characters} dirty={!!dr} act={act} onError={setErr} />
                  {s.shots?.sound === 'nova' ? (
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    {(['female', 'male'] as const).map((g) => (
                      <label key={g} className="field" style={{ minWidth: 220 }}>
                        <span>{g === 'female' ? '👩 Female voice (girls + narrator)' : '👨 Male voice (boys)'}{s.readiness.needs[g] ? '' : ' — not used in this script'}</span>
                        <select className="select" value={s.voices[g]} onChange={(e) => voices(s, g, e.target.value)}>
                          {d.voiceOptions[g].map((o) => <option key={o.id} value={o.id}>{o.label}{o.id === 'clone' && !d.clone.ready ? (d.clone[g] ? ' — recording uploaded, cloning comes next' : ' — not ready yet') : ''}</option>)}
                        </select>
                      </label>
                    ))}
                  </div>
                  ) : null}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {s.build?.state === 'queued' ? <span className="chip chip-accent">⏳ Waiting to build…</span> : null}
                    {s.build?.state === 'building' ? <span className="chip chip-accent">🎬 Building · {s.build.step || 'starting'}</span> : null}
                    {s.build?.state === 'done' ? <span className="chip chip-ok">✅ Built — <a href="/studio?kind=stories">see it in Studio</a></span> : null}
                    {s.build?.state === 'failed' ? <span className="error" style={{ fontSize: 14 }}>Build failed: {s.build.error}</span> : null}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <strong style={{ flex: 1 }}>📝 Script</strong>
                  <button type="button" className="btn btn-ghost" style={{ minHeight: 32 }} disabled={busy || d.running || s.shotState.making} title="AI: rewrite this story with a bigger reveal and shocked faces" onClick={() => rewrite(s, 'rewrite')}>{d.running ? 'Writing…' : '😱 Bigger surprise ending'}</button>
                  {s.hasBefore ? <button type="button" className="btn btn-ghost" style={{ minHeight: 32 }} disabled={busy || d.running || s.shotState.making} title="Go back to the version before the rewrite" onClick={() => rewrite(s, 'swap')}>↶ Old version</button> : null}
                </div>
                {dr ? (
                  <label className="field"><span>Title</span>
                    <input className="input" value={dr.title} maxLength={120} onChange={(e) => change(s, (x) => ({ ...x, title: e.target.value }))} />
                  </label>
                ) : null}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {view.lines.map((l) => {
                    const c = l.who && l.who !== NARRATOR ? charOf(l.who) : null;
                    const open = !!editing[l.id];
                    return (
                      <article key={l.id} className="card" style={{ gap: 8, background: 'var(--surface-2)', padding: 12 }}>
                        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                          <Avatar c={c} size={32} />
                          {dr ? (
                            <select className="select" style={{ minHeight: 34, width: 'auto' }} value={l.who || ''} aria-label="Who says this line" onChange={(e) => speaker(s, l, e.target.value)}>
                              {!l.who ? <option value="">{l.name} (not cast yet)</option> : null}
                              <option value={NARRATOR}>🎙️ Narrator</option>
                              {d.characters.map((ch) => <option key={ch.id} value={ch.id}>{ch.name}</option>)}
                            </select>
                          ) : <strong>{l.who === NARRATOR ? 'Narrator' : l.name}</strong>}
                          {l.emotion ? <span className="chip">{l.emotion}</span> : null}
                          <span style={{ flex: 1 }} />
                          <button type="button" className="btn btn-ghost" style={{ minHeight: 32, padding: '0 10px' }} title={open ? 'Done editing' : 'Edit this line'} aria-label={open ? 'Done editing' : 'Edit this line'}
                            onClick={() => { if (!dr) change(s, (x) => x); setEditing((e) => ({ ...e, [l.id]: !open })); }}>{open ? '✓' : '✏️'}</button>
                        </div>
                        {open ? (
                          <>
                            <textarea className="input" rows={2} value={l.text} maxLength={400} style={{ resize: 'vertical', minHeight: 60 }} onChange={(e) => setLine(s, l.id, { text: e.target.value })} />
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                              <input className="input" style={{ minHeight: 32, width: 130 }} value={l.emotion} maxLength={20} placeholder="emotion" aria-label="How it is said" onChange={(e) => setLine(s, l.id, { emotion: e.target.value })} />
                              <button type="button" className="btn btn-ghost" style={{ minHeight: 32 }} disabled={l.fixing || !l.text.trim()} title="AI: fix and polish this line" onClick={() => fix(s, l)}>{l.fixing ? '✨ Fixing…' : '✨ AI fix'}</button>
                              <button type="button" className="btn btn-ghost" style={{ minHeight: 32 }} disabled={l.prev === null} title="Undo the AI fix" onClick={() => setLine(s, l.id, { text: l.prev ?? l.text, prev: null })}>↶ Undo</button>
                              <button type="button" className="btn btn-ghost" style={{ minHeight: 32 }} title="Remove this line" onClick={() => change(s, (x) => ({ ...x, lines: x.lines.filter((y) => y.id !== l.id) }))}>🗑 Remove</button>
                            </div>
                          </>
                        ) : <p style={{ margin: 0 }}>{l.text}</p>}
                      </article>
                    );
                  })}
                </div>

                <div className="sg-actions">
                  {dr ? <button type="button" className="btn btn-ghost" onClick={() => { const id = newId(); change(s, (x) => ({ ...x, lines: [...x.lines, { id, who: NARRATOR, name: 'Narrator', emotion: '', text: '', prev: null }] })); setEditing((e) => ({ ...e, [id]: true })); }}>+ Add a line</button> : null}
                  <button type="button" className="btn btn-primary" disabled={busy || (!dr && s.status === 'saved')} onClick={() => save(s)}>{busy ? 'Saving…' : 'Save script'}</button>
                  {dr ? <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => cancel(s)}>Cancel changes</button> : null}
                  <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => del(s)}>Delete</button>
                </div>
              </>
            ) : null}
          </section>
        );
      })}
    </>
  );
}
