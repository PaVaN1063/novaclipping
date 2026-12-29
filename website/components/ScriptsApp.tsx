'use client';

import { useCallback, useEffect, useState } from 'react';
import { Fold, Folds } from './Accordion';
import { useAsk } from './Ask';
import { IconCheck, IconPlus } from './Icons';
import { CreateTabs } from './PageTabs';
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
  const s = { width: size, height: size, borderRadius: '50%', flex: 'none', objectFit: 'cover' as const, objectPosition: '50% 0', background: 'var(--surface-2)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: size * 0.4, fontWeight: 600 };
  if (!c) return <span style={s} aria-hidden>N</span>;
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
  const [writing, setWriting] = useState(false); // the "write a new one" box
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
    try { setD(await call<Data>({ action: 'new', idea })); setIdea(''); setWriting(false); setMsg('Writing a new story. It takes about 30 seconds.'); setOpen(null); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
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
      setMsg('Script saved. The AI picked who plays each part; press Edit on a line to change it.');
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
    if (!(await ask({ title: `Make ${todo.length} picture${todo.length === 1 ? '' : 's'} with AI?`, text: `${todo.map((n) => n.name).join(', ')}. You approve or change each one before it is used.`, ok: 'Make them' }))) return;
    setErr('');
    try { await act({ action: 'draw-missing', id: s.id }); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  async function rewrite(s: Script, action: 'rewrite' | 'swap') {
    const text = action === 'rewrite' ? `The AI rewrites “${s.title}” with a bigger humiliation, a public reveal and shocked faces, then makes new shots. You can go back to the old version.` : 'The older version comes back and its shots are made again.';
    if (!(await ask({ title: action === 'rewrite' ? 'Rewrite this story?' : 'Bring back the old version?', text, ok: action === 'rewrite' ? 'Rewrite it' : 'Bring it back' }))) return;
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
      setMsg(`Checked ${r?.scripts ?? j.scripts.length} stories against ${j.characters.length} characters${r?.matched ? `, ${r.matched} line${r.matched === 1 ? '' : 's'} got their character` : ''}. ${ready} ready to build.`);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function del(s: Script) {
    if (!(await ask({ title: 'Delete this story?', text: s.title, ok: 'Delete' }))) return;
    setBusy(true);
    try { setD(await call<Data>({ action: 'delete', id: s.id })); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  function cancel(s: Script) {
    setDrafts((all) => { const n = { ...all }; delete n[s.id]; return n; });
    setEditing((e) => { const n = { ...e }; for (const l of s.lines) delete n[l.id]; return n; });
  }

  const scripts = d?.scripts || [];
  const s = scripts.find((x) => x.id === open) || scripts[0] || null;
  const tabs = scripts.slice(0, 4);
  const older = scripts.slice(4);

  return (
    <>
      <header className="page-head">
        <h1>Animated stories</h1>
        <CreateTabs at="/scripts" />
      </header>

      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}
      {msg ? <div className="banner banner-ok" role="status">{msg}</div> : null}
      {d?.error && !d.running ? <p className="error">The last try failed: {d.error}</p> : null}

      <div className="row wrap" style={{ justifyContent: 'space-between', gap: 16 }}>
        {scripts.length ? (
          <div className="tabs" role="tablist" aria-label="Pick a story">
            {tabs.map((x) => <button key={x.id} type="button" role="tab" aria-selected={s?.id === x.id} onClick={() => setOpen(x.id)}><span className="truncate" style={{ maxWidth: 190 }}>{x.title}</span></button>)}
          </div>
        ) : <span />}
        <span className="row wrap">
          {older.length ? (
            <select className="select sel-sm" style={{ maxWidth: 220 }} aria-label="Older stories" value={older.some((x) => x.id === s?.id) ? s!.id : ''} onChange={(e) => e.target.value && setOpen(e.target.value)}>
              <option value="">Older stories ({older.length})</option>
              {older.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
            </select>
          ) : null}
          <button type="button" className="btn btn-ghost" disabled={!d || d.running} aria-expanded={writing} onClick={() => setWriting(!writing)}><IconPlus /> {d?.running ? 'Writing…' : 'Write a new one'}</button>
        </span>
      </div>

      {writing ? (
        <section className="card">
          <label className="field"><span>What should happen? You can leave it empty.</span>
            <input className="input" autoFocus value={idea} maxLength={400} placeholder="Leo is laughed at in a car showroom, then pays cash" onChange={(e) => setIdea(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && write()} />
          </label>
          <div className="row"><button type="button" className="btn btn-primary" onClick={write}>Write the story</button><button type="button" className="btn btn-text" onClick={() => setWriting(false)}>Cancel</button></div>
        </section>
      ) : null}

      {!d ? <p className="muted">Loading…</p> : !s ? (
        <div className="empty"><p>No stories yet. Nova writes one every morning after 7, or press “Write a new one”.</p></div>
      ) : story(s, d)}
    </>
  );

  function story(s: Script, d: Data) {
    const dr = drafts[s.id];
    const view = draftOf(s);
    const cast = s.cast.map(charOf).filter(Boolean) as Char[];
    const total = s.shots?.shots.length || 0;
    const have = s.shots?.shots.filter((x) => x.clip).length || 0;
    const waitingPics = s.needs.filter((n) => n.draft?.state === 'ready').length;
    const b = s.build;
    type Step = { t: string; n: string; is: 'done' | 'now' | 'todo' };
    const steps: Step[] = [
      { t: 'Script', n: dr ? 'Not saved yet' : 'Ready', is: dr ? 'now' : 'done' },
      { t: 'Pictures', n: waitingPics ? `${waitingPics} to approve` : s.needs.length ? `${s.needs.length} missing` : 'Ready', is: s.needs.length ? 'now' : 'done' },
      { t: 'Clips', n: s.shotState.making ? 'Planning the shots' : total ? `${have} of ${total} added` : 'No shots yet', is: total && have === total ? 'done' : 'now' },
      { t: 'Video', n: b?.state === 'done' ? 'Ready for your OK' : b?.state === 'building' ? b.step || 'Being made' : b?.state === 'queued' ? 'Waiting to start' : b?.state === 'failed' ? 'Failed' : 'After the clips', is: b?.state === 'done' ? 'done' : b ? 'now' : 'todo' },
    ];
    return (
      <>
        <section className="card" style={{ padding: '28px 30px', gap: 24 }}>
          <div className="row wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 20 }}>
            <div className="col grow" style={{ gap: 8, minWidth: 260, maxWidth: 680 }}>
              <h2 style={{ fontSize: 30 }}>{s.title}</h2>
              {s.logline ? <p className="muted">{s.logline}</p> : null}
            </div>
            <span className="faces" aria-label={`Characters: ${cast.map((c) => c.name).join(', ')}`}>{cast.map((c) => <span key={c.id} title={c.name}><Avatar c={c} size={52} /></span>)}</span>
          </div>
          <ol className="steps">
            {steps.map((x, i) => (
              <li key={x.t} className={x.is}><span className="step-mark">{x.is === 'done' ? <IconCheck size={18} /> : i + 1}</span><span><b>{x.t}</b><span className="hint">{x.n}</span></span></li>
            ))}
          </ol>
          {b?.state === 'done' ? <div className="banner banner-ok"><span className="grow">The video is ready. Watch it and say yes or no.</span><a className="btn btn-primary" href="/studio?kind=stories">Watch the video</a></div> : null}
          {b?.state === 'failed' ? <p className="error">Making the video failed: {b.error}</p> : null}
        </section>

        <StoryShots key={s.id} scriptId={s.id} title={s.title} list={s.shots} state={s.shotState} characters={d.characters} dirty={!!dr} act={act} onError={setErr} />

        <Folds label="More about this story">
          {s.needs.length || !s.readiness.ready ? (
            <Fold id="story-pics" title="Pictures to approve" defaultOpen={waitingPics > 0} meta={<span style={{ color: 'var(--warn)' }}>{waitingPics ? `${waitingPics} waiting for you` : `${s.needs.length} missing`}</span>}>
              {s.readiness.missing.length ? <ul className="plain-list">{s.readiness.missing.map((m) => <li key={m}>{m}</li>)}</ul> : null}
              {s.needs.some((n) => !n.draft || n.draft.state === 'failed') ? (
                <div className="row wrap">
                  <button type="button" className="btn btn-ghost" disabled={!d.imageAi || s.shotState.making} onClick={() => drawMissing(s)}>Draw the missing ones</button>
                  <span className="hint">{!d.imageAi ? <a href="/settings#pictures">Add the Cloudflare key first</a> : s.needs.filter((n) => !n.draft).map((n) => n.name).join(', ')}</span>
                </div>
              ) : null}
              <div className="draft-grid">{s.needs.map((n) => (n.id && n.draft ? <PictureDraft key={n.key} id={n.id} name={n.name} draft={n.draft} onDone={load} onError={setErr} /> : null))}</div>
            </Fold>
          ) : null}

          <Fold id="story-script" title="Full script" force={!!dr} meta={dr ? <span style={{ color: 'var(--warn)' }}>Not saved yet</span> : `${s.lines.length} lines`}>
            {dr ? <label className="field"><span>Title</span><input className="input" value={dr.title} maxLength={120} onChange={(e) => change(s, (x) => ({ ...x, title: e.target.value }))} /></label> : null}
            <div>
              {view.lines.map((l) => {
                const c = l.who && l.who !== NARRATOR ? charOf(l.who) : null;
                const editingLine = !!editing[l.id];
                return (
                  <div key={l.id} className="line" style={{ alignItems: 'flex-start' }}>
                    <Avatar c={c} size={40} />
                    <div className="grow col" style={{ gap: editingLine ? 10 : 2 }}>
                      {editingLine ? (
                        <>
                          <div className="row wrap">
                            <select className="select" style={{ width: 'auto' }} value={l.who || ''} aria-label="Who says this line" onChange={(e) => speaker(s, l, e.target.value)}>
                              {!l.who ? <option value="">{l.name} (nobody picked yet)</option> : null}
                              <option value={NARRATOR}>Narrator</option>
                              {d.characters.map((ch) => <option key={ch.id} value={ch.id}>{ch.name}</option>)}
                            </select>
                            <input className="input" style={{ width: 150 }} value={l.emotion} maxLength={20} placeholder="How it is said" aria-label="How it is said" onChange={(e) => setLine(s, l.id, { emotion: e.target.value })} />
                          </div>
                          <textarea className="textarea" rows={2} value={l.text} maxLength={400} aria-label="The words" onChange={(e) => setLine(s, l.id, { text: e.target.value })} />
                          <div className="row wrap">
                            <button type="button" className="btn btn-ghost" disabled={l.fixing || !l.text.trim()} onClick={() => fix(s, l)}>{l.fixing ? 'Improving…' : 'Improve with AI'}</button>
                            {l.prev !== null ? <button type="button" className="btn btn-text" onClick={() => setLine(s, l.id, { text: l.prev ?? l.text, prev: null })}>Undo</button> : null}
                            <button type="button" className="btn btn-text" onClick={() => change(s, (x) => ({ ...x, lines: x.lines.filter((y) => y.id !== l.id) }))}>Remove</button>
                          </div>
                        </>
                      ) : (
                        <><p className="hint">{l.who === NARRATOR ? 'Narrator' : l.name}{l.emotion ? `, ${l.emotion}` : ''}</p><p>{l.text}</p></>
                      )}
                    </div>
                    <button type="button" className="btn btn-text" onClick={() => { if (!dr) change(s, (x) => x); setEditing((e) => ({ ...e, [l.id]: !editingLine })); }}>{editingLine ? 'Done' : 'Edit'}</button>
                  </div>
                );
              })}
            </div>
            <div className="row wrap">
              {dr || s.status !== 'saved' ? <button type="button" className="btn btn-primary" disabled={busy} onClick={() => save(s)}>{busy ? 'Saving…' : 'Save the script'}</button> : null}
              {dr ? <button type="button" className="btn btn-ghost" onClick={() => { const id = newId(); change(s, (x) => ({ ...x, lines: [...x.lines, { id, who: NARRATOR, name: 'Narrator', emotion: '', text: '', prev: null }] })); setEditing((e) => ({ ...e, [id]: true })); }}>Add a line</button> : null}
              {dr ? <button type="button" className="btn btn-text" disabled={busy} onClick={() => cancel(s)}>Cancel changes</button> : null}
            </div>
          </Fold>

          {s.shots ? (
            <Fold id="story-voices" title="Voices and sound" meta={s.shots.sound === 'nova' ? 'Nova’s voices' : 'The sound from the clips'}>
              <div className="form-grid">
                <label className="field"><span>Sound</span>
                  <select className="select" value={s.shots.sound} onChange={(e) => { setErr(''); act({ action: 'sound', id: s.id, sound: e.target.value }).catch((x) => setErr(x instanceof Error ? x.message : String(x))); }}>
                    <option value="clip">The sound from the clips</option>
                    <option value="nova">Nova’s voices</option>
                  </select>
                </label>
                {s.shots.sound === 'nova' ? (['female', 'male'] as const).map((g) => (
                  <label key={g} className="field"><span>{g === 'female' ? 'Women and narrator' : 'Men'}{s.readiness.needs[g] ? '' : ', not used in this story'}</span>
                    <select className="select" value={s.voices[g]} onChange={(e) => voices(s, g, e.target.value)}>
                      {d.voiceOptions[g].map((o) => <option key={o.id} value={o.id}>{o.label}{o.id === 'clone' && !d.clone.ready ? ' (not ready yet)' : ''}</option>)}
                    </select>
                  </label>
                )) : null}
              </div>
              <p className="hint">{s.shots.sound === 'nova' ? 'The same voice in every video, but lips may not match.' : 'The words spoken in the clips, so lips match.'}</p>
            </Fold>
          ) : null}

          <Fold id="story-rewrite" title="Rewrite or delete" meta={s.hasBefore ? 'Bigger surprise, or the old version' : 'Bigger surprise ending'}>
            <div className="row wrap">
              <button type="button" className="btn btn-ghost" disabled={busy || d.running || s.shotState.making} onClick={() => rewrite(s, 'rewrite')}>{d.running ? 'Writing…' : 'Make the surprise bigger'}</button>
              {s.hasBefore ? <button type="button" className="btn btn-ghost" disabled={busy || d.running || s.shotState.making} onClick={() => rewrite(s, 'swap')}>Bring back the old version</button> : null}
              <button type="button" className="btn btn-text" style={{ color: 'var(--danger)' }} disabled={busy} onClick={() => del(s)}>Delete the story</button>
            </div>
          </Fold>

          <Fold id="story-about" title="Details" meta={`Written ${when(s.createdAt)}`}>
            <div className="kv">
              <div><p>Written</p><p>{when(s.createdAt)}, {s.auto ? 'the daily story' : 'when you asked'}</p></div>
              {s.by ? <div><p>By</p><p>{s.by}</p></div> : null}
              <div><p>Characters</p><p>{cast.map((c) => c.name).join(', ') || 'Nobody picked yet. Save the script and the AI picks them.'}</p></div>
            </div>
            <button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={refresh}>{busy ? 'Checking…' : 'Look for new characters and pictures'}</button>
          </Fold>
        </Folds>
      </>
    );
  }
}
