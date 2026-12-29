'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Fold, Folds } from './Accordion';
import { useAsk } from './Ask';
import { IconCheck, IconPlus, IconX } from './Icons';
import { CreateTabs } from './PageTabs';
import PictureDraft, { type Draft as NewPicture } from './PictureDraft';
import StoryShots, { type ShotList } from './StoryShots';

type Maker = { id: string; createdAt: string; asked: string; title: string; concept: string; cast: string[]; made: string[]; castOk: boolean; storyOk: boolean; scenesOk: boolean; scriptId: string | null; error: string | null; doing: 'idea' | 'character' | 'story' | null };
type Line = { id: string; who: string; name: string; emotion: string; text: string };
type Need = { key: string; kind: 'character' | 'background'; name: string; look: string; id: string | null; draft: NewPicture | null };
type Script = { id: string; title: string; logline: string; lines: Line[]; hasBefore: boolean; needs: Need[]; shots: ShotList | null; shotState: { making: boolean; error: string | null }; build: { state: 'queued' | 'building' | 'done' | 'failed'; step: string | null; error: string | null } | null };
type Char = { id: string; name: string; group: string; voice: string; role: string; look: string; image: string | null; pictures: number };
type Makers = { makers: Maker[]; drafts: Record<string, NewPicture>; started?: string };
type Scripts = { scripts: Script[]; characters: Char[]; imageAi: boolean };

type StepId = 'idea' | 'characters' | 'story' | 'scenes' | 'clips' | 'video';
const STEPS: { id: StepId; label: string }[] = [
  { id: 'idea', label: 'Idea' }, { id: 'characters', label: 'Characters' }, { id: 'story', label: 'Story' },
  { id: 'scenes', label: 'Scenes' }, { id: 'clips', label: 'Clips' }, { id: 'video', label: 'Video' },
];
const pic = (id: string, file: string) => `/api/characters/file?id=${encodeURIComponent(id)}&file=${encodeURIComponent(file)}`;

async function call<T>(url: string, body?: object): Promise<T> {
  const r = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const j = (await r.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!r.ok || j.ok === false) throw new Error(j.error || `Something went wrong (${r.status}).`);
  return j;
}

function stepOf(m: Maker, s: Script | null): StepId {
  if (!m.title) return 'idea';
  if (!m.castOk) return 'characters';
  if (!m.storyOk || !s) return 'story';
  if (!m.scenesOk) return 'scenes';
  if (s.build || (s.shots && s.shots.shots.every((x) => x.clip))) return 'video';
  return 'clips';
}

/** "What should change?" with one button. Used for the idea, the story and the scenes. */
function Change({ label, placeholder, button, busy, onSend }: { label: string; placeholder: string; button: string; busy: boolean; onSend: (note: string) => Promise<boolean> }) {
  const [note, setNote] = useState('');
  return (
    <div className="ask-change">
      <label className="field grow"><span>{label}</span>
        <textarea className="textarea" rows={2} value={note} maxLength={400} disabled={busy} placeholder={placeholder} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button type="button" className="btn btn-ghost" disabled={busy || note.trim().length < 3} onClick={async () => { if (await onSend(note)) setNote(''); }}>{button}</button>
    </div>
  );
}

function Busy({ text }: { text: string }) {
  return <div className="busy-line" role="status"><span className="spin" aria-hidden /><p>{text}</p></div>;
}

function Lines({ lines, chars }: { lines: Line[]; chars: Char[] }) {
  return (
    <div className="says">
      {lines.map((l) => {
        const c = chars.find((x) => x.id === l.who);
        return (
          <div key={l.id} className="say">
            {c?.image ? <img src={pic(c.id, c.image)} alt="" /> : <span aria-hidden="true">{l.name.slice(0, 1)}</span>}
            <div><p className="hint">{l.name}{l.emotion ? `, ${l.emotion}` : ''}</p><p style={{ fontWeight: 550 }}>{l.text}</p></div>
          </div>
        );
      })}
    </div>
  );
}

// One story, step by step. Every step waits for your yes before the next one starts.
export default function StoryMaker() {
  const ask = useAsk();
  const [mk, setMk] = useState<Makers | null>(null);
  const [sc, setSc] = useState<Scripts | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [idea, setIdea] = useState('');
  const [person, setPerson] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([call<Makers>('/api/story-maker'), call<Scripts>('/api/scripts')]);
      setMk(a); setSc(b);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { setId(new URLSearchParams(window.location.search).get('id')); void load(); }, [load]);

  const m = mk?.makers.find((x) => x.id === id) || null;
  const s = (m?.scriptId && sc?.scripts.find((x) => x.id === m.scriptId)) || null;
  const step: StepId = m ? stepOf(m, s) : 'idea';
  const drawing = (x: NewPicture | null | undefined) => x?.state === 'making';
  const waiting = !!m && (!!m.doing || !!s?.shotState.making || m.cast.some((c) => drawing(mk?.drafts[c])) || !!s?.needs.some((n) => drawing(n.draft)) || s?.build?.state === 'queued' || s?.build?.state === 'building');
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [waiting, load]);

  function open(x: string | null) {
    setId(x); setErr(''); setAdding(false);
    window.history.replaceState(null, '', x ? `/scripts/new?id=${encodeURIComponent(x)}` : '/scripts/new');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  async function act(body: object): Promise<boolean> {
    setBusy(true); setErr('');
    try {
      const j = await call<Makers>('/api/story-maker', { id, ...body });
      setMk(j);
      if (j.started) open(j.started);
      await load();
      return true;
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); return false; } finally { setBusy(false); }
  }
  /** Shots and pictures are saved by the pages that already do it. */
  const shotAct = useCallback(async (body: object) => { await call('/api/scripts', body); if (!('last' in body) || (body as { last?: boolean }).last) await load(); }, [load]);
  async function drawChar(c: Char, note: string) {
    setErr('');
    try { await call('/api/characters', { action: 'draw', id: c.id, label: 'base', note }); await load(); return true; } catch (e) { setErr(e instanceof Error ? e.message : String(e)); return false; }
  }

  async function back(to: 'characters' | 'story' | 'scenes') {
    if (await ask({ title: 'Go back to this step?', text: 'What you have is kept until you change something.', ok: 'Go back' })) await act({ action: 'back', step: to });
  }
  async function remove(x: Maker) {
    if (!(await ask({ title: 'Delete this story?', text: x.scenesOk ? 'It leaves this list. The story itself stays under Stories.' : 'The idea, the story and its scenes are deleted. Characters you approved stay in the Library.', ok: 'Delete', danger: true }))) return;
    if (await act({ action: 'delete', id: x.id })) open(null);
  }

  const at = STEPS.findIndex((x) => x.id === step);
  const off = busy || !!m?.doing;

  return (
    <>
      <header className="page-head">
        <div>
          <p className="muted"><Link href="/scripts">Stories</Link></p>
          <h1>{m?.title || 'Make a story'}</h1>
        </div>
        <CreateTabs at="/scripts" />
      </header>
      {err ? <div className="banner banner-warn" role="alert">{err}</div> : null}

      <section className="card maker-steps">
        <ol className="steps six">
          {STEPS.map((x, i) => {
            const is = i < at || (x.id === 'video' && s?.build?.state === 'done') ? 'done' : i === at ? 'now' : 'todo';
            const can = m && i < at && at < 5 && (x.id === 'characters' || x.id === 'story' || x.id === 'scenes');
            const inner = <><span className="step-mark">{is === 'done' ? <IconCheck size={18} /> : i + 1}</span><span><b>{x.label}</b>{can ? <span className="hint">Go back</span> : null}</span></>;
            return <li key={x.id} className={is} aria-current={is === 'now' ? 'step' : undefined}>{can ? <button type="button" className="step-back" disabled={off} onClick={() => back(x.id as 'characters')}>{inner}</button> : inner}</li>;
          })}
        </ol>
      </section>

      {!mk || !sc ? <p className="muted">Loading…</p> : !m ? start() : body(m)}
    </>
  );

  function start() {
    const list = mk!.makers;
    return (
      <>
        <section className="card" style={{ gap: 18 }}>
          <label className="field"><span>What should the story be about?</span>
            <textarea className="textarea" rows={3} autoFocus value={idea} maxLength={600} placeholder="A rich old lady shouts at Leo in her hotel, then finds out he bought it that morning" onChange={(e) => setIdea(e.target.value)} />
          </label>
          <div className="row wrap">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => { if (await act({ action: 'start', idea })) setIdea(''); }}>{busy ? 'Starting…' : idea.trim() ? 'Start with this idea' : 'Let Nova find an idea'}</button>
            <span className="hint">You say yes to the characters, the story and the scenes before Nova goes on.</span>
          </div>
        </section>
        {list.length ? (
          <section className="card" style={{ gap: 6 }}>
            <h2 style={{ fontSize: 22 }}>Your stories</h2>
            {list.map((x) => {
              const st = stepOf(x, sc!.scripts.find((y) => y.id === x.scriptId) || null);
              return (
                <div key={x.id} className="line">
                  <span className="grow"><span style={{ fontWeight: 550 }}>{x.title || x.asked || 'New idea'}</span><span className="hint" style={{ display: 'block' }}>{x.doing ? 'Nova is working on it' : `At step ${STEPS.findIndex((y) => y.id === st) + 1}, ${STEPS.find((y) => y.id === st)!.label.toLowerCase()}`}</span></span>
                  <button type="button" className="btn btn-ghost" onClick={() => open(x.id)}>Open</button>
                  <button type="button" className="icon-btn" aria-label={`Delete ${x.title || 'this story'}`} disabled={busy || !!x.doing} onClick={() => remove(x)}><IconX /></button>
                </div>
              );
            })}
          </section>
        ) : null}
      </>
    );
  }

  function body(m: Maker) {
    return (
      <>
        {m.error && !m.doing ? <div className="banner banner-warn" role="alert"><span className="grow">That did not work: {m.error}</span></div> : null}
        {step === 'idea' ? (
          <section className="card">
            {m.doing ? <Busy text="Nova is working out your idea and who plays in it. It can take a minute or two. You can leave this page." /> : (
              <div className="row wrap"><p className="grow">Nova could not finish this idea.</p><button type="button" className="btn btn-primary" disabled={busy} onClick={() => act({ action: 'idea', note: '' })}>Try again</button><button type="button" className="btn btn-text" onClick={() => remove(m)}>Delete</button></div>
            )}
          </section>
        ) : null}
        {step === 'characters' ? characters(m) : null}
        {step === 'story' ? story(m) : null}
        {step === 'scenes' ? scenes(m) : null}
        {step === 'clips' || step === 'video' ? clips(m) : null}

        <Folds label="About this story">
          {step !== 'characters' && step !== 'idea' ? (
            <Fold id="mk-cast" title="Characters" meta={m.cast.map((c) => sc!.characters.find((x) => x.id === c)?.name).filter(Boolean).join(', ')}>
              <div className="mini-cast">{m.cast.map((cid) => { const c = sc!.characters.find((x) => x.id === cid); return c ? <span key={cid}>{c.image ? <img src={pic(c.id, c.image)} alt="" /> : null}<b>{c.name}</b></span> : null; })}</div>
            </Fold>
          ) : null}
          {(step === 'scenes' || step === 'clips' || step === 'video') && s ? <Fold id="mk-story" title="Story" meta={`${s.lines.length} lines`}><Lines lines={s.lines} chars={sc!.characters} /></Fold> : null}
          <Fold id="mk-more" title="Start over or delete" meta="Other stories">
            <div className="row wrap"><button type="button" className="btn btn-ghost" onClick={() => open(null)}>All stories</button><button type="button" className="btn btn-text" style={{ color: 'var(--danger)' }} disabled={off} onClick={() => remove(m)}>Delete this story</button></div>
          </Fold>
        </Folds>
      </>
    );
  }

  function characters(m: Maker) {
    const all = sc!.characters;
    const cast = m.cast.map((c) => all.find((x) => x.id === c)).filter(Boolean) as Char[];
    const left = cast.filter((c) => !c.image || mk!.drafts[c.id]);
    const swap = (from: string, to: string) => act({ action: 'cast', cast: m.cast.map((x) => (x === from ? to : x)) });
    return (
      <>
        <section className="card" style={{ gap: 16 }}>
          {m.doing === 'idea' ? <Busy text="Changing the idea and the characters." /> : (
            <>
              <p style={{ fontSize: 18, lineHeight: 1.55, maxWidth: '68ch' }}>{m.concept}</p>
              <Change label="Change the idea" placeholder="Make it a hotel instead of a shop" button="Change it" busy={off} onSend={(note) => act({ action: 'idea', note })} />
            </>
          )}
        </section>
        <section className="maker-cast" aria-label="Characters">
          {cast.map((c) => (
            <CastCard key={c.id} c={c} draft={mk!.drafts[c.id] || null} others={all.filter((x) => !m.cast.includes(x.id))} imageAi={sc!.imageAi} isNew={m.made.includes(c.id)} off={off} canRemove={cast.length > 2}
              onDraw={(note) => drawChar(c, note)} onSwap={(to) => swap(c.id, to)} onRemove={() => act({ action: 'cast', cast: m.cast.filter((x) => x !== c.id) })} onDone={load} onError={setErr} />
          ))}
          {cast.length < 5 ? (
            <article className="card cast-card add">
              {m.doing === 'character' ? <Busy text="Creating the character." /> : adding ? (
                <>
                  <label className="field"><span>Who is it? One line is enough.</span><textarea className="textarea" rows={3} autoFocus value={person} maxLength={400} placeholder="A rude rich old lady with a tiny dog" onChange={(e) => setPerson(e.target.value)} /></label>
                  <div className="row wrap">
                    <button type="button" className="btn btn-primary" disabled={off || person.trim().length < 3} onClick={async () => { if (await act({ action: 'new-character', idea: person })) { setPerson(''); setAdding(false); } }}>Create</button>
                    <button type="button" className="btn btn-text" onClick={() => setAdding(false)}>Cancel</button>
                  </div>
                  <label className="field"><span>Or take someone from the Library</span>
                    <select className="select" value="" disabled={off} onChange={async (e) => { if (e.target.value && await act({ action: 'cast', cast: [...m.cast, e.target.value] })) setAdding(false); }}>
                      <option value="">Pick a character</option>
                      {all.filter((x) => !m.cast.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.name}{x.image ? '' : ' (no picture yet)'}</option>)}
                    </select>
                  </label>
                </>
              ) : <button type="button" className="btn btn-ghost" disabled={off} onClick={() => setAdding(true)}><IconPlus /> Add a character</button>}
            </article>
          ) : null}
        </section>
        <div className="maker-go">
          <button type="button" className="btn btn-primary" disabled={off || left.length > 0} onClick={() => act({ action: 'cast-ok' })}>Approve the characters</button>
          <span className="hint">{left.length ? `Still to do: ${left.map((c) => c.name).join(', ')}` : 'Next, Nova writes the story with them.'}</span>
        </div>
      </>
    );
  }

  function story(m: Maker) {
    if (m.doing === 'story' || !s) {
      return (
        <section className="card">
          {m.doing ? <Busy text="Nova is writing the story and checking the ending. It can take a few minutes. You can leave this page." /> : <div className="row wrap"><p className="grow">The story is not written yet.</p><button type="button" className="btn btn-primary" disabled={busy} onClick={() => act({ action: 'story-retry' })}>Write the story</button></div>}
        </section>
      );
    }
    return (
      <>
        <section className="card" style={{ gap: 20 }}>
          <div className="col" style={{ gap: 8, maxWidth: '72ch' }}><h2 style={{ fontSize: 26 }}>{s.title}</h2><p className="muted">{s.logline}</p></div>
          <Lines lines={s.lines} chars={sc!.characters} />
          <Change label="What should change?" placeholder="Make the old lady funnier and the ending shorter" button="Write it again" busy={off} onSend={(note) => act({ action: 'story', note })} />
        </section>
        <div className="maker-go">
          <button type="button" className="btn btn-primary" disabled={off} onClick={() => act({ action: 'story-ok' })}>Approve the story</button>
          {s.hasBefore ? <button type="button" className="btn btn-text" disabled={off} onClick={() => act({ action: 'story-undo' })}>Show the version before</button> : null}
          <span className="hint">Next, Nova plans the scenes.</span>
        </div>
      </>
    );
  }

  function scenes(m: Maker) {
    if (!s) return null;
    if (s.shotState.making) return <section className="card"><Busy text="Nova is planning the scenes. It takes about a minute." /></section>;
    if (!s.shots) return <section className="card"><div className="row wrap"><p className="grow">{s.shotState.error ? `The scenes could not be planned: ${s.shotState.error}` : 'The scenes are not planned yet.'}</p><button type="button" className="btn btn-primary" disabled={off} onClick={() => act({ action: 'scenes', note: '' })}>Plan the scenes</button></div></section>;
    const missing = s.needs.filter((n) => !n.draft || n.draft.state === 'failed');
    return (
      <>
        {s.shotState.error ? <p className="error">The last change did not work: {s.shotState.error}</p> : null}
        {s.needs.length ? (
          <section className="card" style={{ gap: 16 }}>
            <h2 style={{ fontSize: 22 }}>Where it happens</h2>
            {missing.length ? (
              <div className="row wrap"><button type="button" className="btn btn-ghost" disabled={off || !sc!.imageAi} onClick={() => shotAct({ action: 'draw-missing', id: s.id }).catch((e) => setErr(e instanceof Error ? e.message : String(e)))}>Draw {missing.map((n) => n.name).join(', ')}</button>{!sc!.imageAi ? <Link className="hint" href="/settings#pictures">Set up AI pictures first</Link> : null}</div>
            ) : null}
            <div className="draft-grid">{s.needs.map((n) => (n.id && n.draft ? <PictureDraft key={n.key} id={n.id} name={n.name} draft={n.draft} hint="Night time, a red carpet" onDone={load} onError={setErr} /> : null))}</div>
          </section>
        ) : null}
        <section className="card" style={{ gap: 18 }}>
          <ol className="scene-list">
            {s.shots.shots.map((x, i) => (
              <li key={x.id}>
                {x.background ? <img src={pic(x.background.id, x.background.image)} alt="" /> : <span className="scene-no num">{i + 1}</span>}
                <div><h3 style={{ fontSize: 17 }}>{i + 1}. {x.title}</h3><p>{x.action}</p><p className="hint">{x.lines.map((l) => `${l.name}: “${l.text}”`).join('  ')}</p></div>
              </li>
            ))}
          </ol>
          <Change label="What should change?" placeholder="In scene 4, a row of black cars arrives instead" button="Plan again" busy={off} onSend={(note) => act({ action: 'scenes', note })} />
        </section>
        <div className="maker-go">
          <button type="button" className="btn btn-primary" disabled={off || s.needs.length > 0} onClick={() => act({ action: 'scenes-ok' })}>Approve the scenes</button>
          <span className="hint">{s.needs.length ? `First approve the picture of ${s.needs.map((n) => n.name).join(', ')}.` : 'Next, make the clips in Google Flow.'}</span>
        </div>
      </>
    );
  }

  function clips(m: Maker) {
    if (!s) return null;
    const b = s.build;
    return (
      <>
        {step === 'video' ? (
          <section className="card">
            {b?.state === 'done' ? <div className="row wrap"><p className="grow">The video is ready. Watch it and say yes or no. It is posted only after your yes.</p><Link className="btn btn-primary" href="/studio?kind=stories">Watch the video</Link></div>
              : b?.state === 'failed' ? <p className="error">Making the video failed: {b.error}</p>
              : <Busy text={b?.step || 'Nova is joining the clips into one video.'} />}
          </section>
        ) : null}
        <StoryShots key={s.id} scriptId={s.id} title={m.title} list={s.shots} state={s.shotState} characters={sc!.characters} dirty={false} act={shotAct} onError={setErr} />
      </>
    );
  }
}

function CastCard({ c, draft, others, imageAi, isNew, off, canRemove, onDraw, onSwap, onRemove, onDone, onError }: { c: Char; draft: NewPicture | null; others: Char[]; imageAi: boolean; isNew: boolean; off: boolean; canRemove: boolean; onDraw: (note: string) => Promise<boolean>; onSwap: (to: string) => void; onRemove: () => void; onDone: () => Promise<void>; onError: (m: string) => void }) {
  const [note, setNote] = useState('');
  const [sent, setSent] = useState(false);
  return (
    <article className="card cast-card">
      {draft ? <PictureDraft id={c.id} name={c.name} draft={draft} onDone={onDone} onError={onError} /> : c.image ? <img className="cast-pic" src={pic(c.id, c.image)} alt={c.name} /> : <div className="empty"><p>No picture yet.</p><button type="button" className="btn btn-primary" disabled={off || !imageAi} onClick={() => onDraw('')}>Draw {c.name}</button></div>}
      <div className="col" style={{ gap: 4 }}>
        {!draft ? <h3 style={{ fontSize: 19 }}>{c.name}{isNew ? <span className="chip chip-accent" style={{ marginLeft: 8 }}>New</span> : null}</h3> : null}
        <p className="hint">{c.role}</p>
      </div>
      <Folds plain>
        {c.image && !draft ? (
          <Fold id={`mk-c-${c.id}`} title="Change the picture" meta="">
            <label className="field"><span>What should change?</span><textarea className="textarea" rows={2} value={note} maxLength={300} placeholder="Shorter hair, blue jacket" onChange={(e) => setNote(e.target.value)} /></label>
            <button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} disabled={off || sent || !imageAi || note.trim().length < 3} onClick={async () => { setSent(true); if (await onDraw(note)) setNote(''); setSent(false); }}>Draw again</button>
            <p className="hint">The picture you have stays until you say yes to the new one.</p>
          </Fold>
        ) : null}
        <Fold id={`mk-s-${c.id}`} title="Use someone else" meta="">
          <select className="select" value="" aria-label={`Instead of ${c.name}`} disabled={off} onChange={(e) => e.target.value && onSwap(e.target.value)}>
            <option value="">Pick a character</option>
            {others.map((x) => <option key={x.id} value={x.id}>{x.name}{x.image ? '' : ' (no picture yet)'}</option>)}
          </select>
          {canRemove ? <button type="button" className="btn btn-text" style={{ alignSelf: 'flex-start' }} disabled={off} onClick={onRemove}>Take {c.name} out</button> : null}
        </Fold>
      </Folds>
    </article>
  );
}
