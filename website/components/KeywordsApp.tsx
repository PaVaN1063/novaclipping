'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAsk } from './Ask';

type Cat = 'games' | 'movies' | 'other';
type Keyword = { id: string; category: Cat; name: string; terms: string; story: boolean; active: boolean; createdAt: string };

const CATS: { key: Cat; label: string; empty: string; namePh: string; termsPh: string }[] = [
  { key: 'games', label: 'Games', empty: 'No games yet.', namePh: 'Game, like Hogwarts Legacy', termsPh: 'Focus words, like boss fights, secrets, ending' },
  { key: 'movies', label: 'Movies', empty: 'No movies yet. Movie ideas are reactions, breakdowns and theories, never re-uploaded scenes.', namePh: 'Movie or series, like Avengers: Doomsday', termsPh: 'Focus words, like trailer breakdown, theories' },
  { key: 'other', label: 'Other', empty: 'Nothing here yet. Add any topic: tech, cricket, anime.', namePh: 'Topic, like PS5 Pro tips', termsPh: 'Focus words' },
];

async function call(body: Record<string, unknown>) {
  const r = await fetch('/api/keywords', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!j.ok) throw new Error(j.error || 'Something went wrong.');
}

// Games, movies and other topics the ideas agent researches.
export default function KeywordsApp() {
  const ask = useAsk();
  const [list, setList] = useState<Keyword[] | null>(null);
  const [cat, setCat] = useState<Cat>('games');
  const [name, setName] = useState('');
  const [terms, setTerms] = useState('');
  const [story, setStory] = useState(true);
  const [edit, setEdit] = useState<Keyword | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const j = (await (await fetch('/api/keywords', { cache: 'no-store' })).json().catch(() => null)) as { keywords?: Keyword[] } | null;
    setList(j?.keywords || []);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function run(body: Record<string, unknown>, done?: string) {
    setMsg(null);
    try { await call(body); if (done) setMsg({ ok: true, text: done }); await load(); return true; } catch (e) { setMsg({ ok: false, text: (e as Error).message }); return false; }
  }

  async function add() {
    if (await run({ action: 'add', category: cat, name, terms, story: cat === 'games' ? story : false }, `Added “${name.trim()}”.`)) { setName(''); setTerms(''); }
  }

  async function save() {
    if (!edit) return;
    if (await run({ action: 'update', id: edit.id, name: edit.name, terms: edit.terms, story: edit.story }, 'Saved.')) setEdit(null);
  }

  const c = CATS.find((x) => x.key === cat)!;
  const shown = (list || []).filter((k) => k.category === cat);
  const active = (list || []).filter((k) => k.active).length;

  return (
    <>
      <p className="hint">The games, movies and topics Nova searches for. It takes 2 at a time, in turns. {active} on now.</p>
      <div className="st-tabs" role="tablist" aria-label="Kind of topic">
        {CATS.map((x) => (
          <button key={x.key} type="button" role="tab" aria-selected={cat === x.key} onClick={() => { setCat(x.key); setEdit(null); }}>{x.label} <span className="count">{(list || []).filter((k) => k.category === x.key).length}</span></button>
        ))}
      </div>

      <div className="col">
        <div className="kw-form">
          <input className="input" placeholder={c.namePh} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          <input className="input" placeholder={c.termsPh} value={terms} maxLength={200} onChange={(e) => setTerms(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          {cat === 'games' ? (
            <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
              <input type="checkbox" checked={story} onChange={(e) => setStory(e.target.checked)} /> Story mode
            </label>
          ) : <span />}
          <button type="button" className="btn btn-primary" disabled={!name.trim()} onClick={add}>Add</button>
        </div>
        {msg ? <p className={msg.ok ? 'hint' : 'error'} style={{ margin: 0 }}>{msg.text}</p> : null}

        {list === null ? <p className="muted">Loading…</p> : shown.length === 0 ? <p className="muted">{c.empty}</p> : (
          <div className="kw-list">
            {shown.map((k) => edit?.id === k.id ? (
              <div key={k.id} className="kw-row" style={{ gridTemplateColumns: '1fr' }}>
                <div className="kw-form">
                  <input className="input" value={edit.name} maxLength={80} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                  <input className="input" value={edit.terms} maxLength={200} placeholder="Focus words" onChange={(e) => setEdit({ ...edit, terms: e.target.value })} />
                  {k.category === 'games' ? (
                    <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
                      <input type="checkbox" checked={edit.story} onChange={(e) => setEdit({ ...edit, story: e.target.checked })} /> Story mode
                    </label>
                  ) : <span />}
                  <span style={{ display: 'inline-flex', gap: 6 }}>
                    <button type="button" className="btn btn-primary" onClick={save}>Save</button>
                    <button type="button" className="btn btn-ghost" onClick={() => setEdit(null)}>Cancel</button>
                  </span>
                </div>
              </div>
            ) : (
              <div key={k.id} className={`kw-row${k.active ? '' : ' off'}`}>
                <input type="checkbox" checked={k.active} aria-label={`Research ${k.name}`} title={k.active ? 'On' : 'Off'}
                  onChange={(e) => run({ action: 'update', id: k.id, active: e.target.checked })} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="kw-name">{k.name}{k.story ? <span className="kw-tag">Story mode</span> : null}</span>
                  {k.terms ? <span className="kw-terms">{k.terms}</span> : null}
                </div>
                <div className="kw-acts">
                  <button type="button" className="btn btn-ghost" onClick={() => setEdit({ ...k })}>Edit</button>
                  <button type="button" className="btn btn-ghost"
                    onClick={async () => (await ask({ title: `Remove “${k.name}”?`, ok: 'Remove', danger: true })) && run({ action: 'delete', id: k.id }, `Removed “${k.name}”.`)}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        )}
        <span className="hint">Ticked topics are searched. Story mode also looks at cutscenes, endings and hidden details.</span>
      </div>
    </>
  );
}
