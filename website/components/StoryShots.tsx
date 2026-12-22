'use client';

import { useState } from 'react';
import { useAsk } from './Ask';

type Line = { who: string; name: string; emotion: string; text: string };
type Shot = { id: string; title: string; place: string; action: string; camera: string; who: string[]; lines: Line[]; prompt: string; background?: { id: string; name: string; image: string } | null; clip: { file: string; size: number; seconds: number; audio: boolean; at: string } | null };
export type ShotList = { madeAt: string; sound: 'clip' | 'nova'; shots: Shot[]; need: number; stale: boolean };
type Char = { id: string; name: string; image: string | null };
type Props = { scriptId: string; title: string; list: ShotList | null; state: { making: boolean; error: string | null }; characters: Char[]; dirty: boolean; act: (body: object) => Promise<void>; onError: (m: string) => void };

const PIECE = 2 * 1024 * 1024;
const read = (f: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(new Error('Could not read the file.')); r.readAsDataURL(f); });

// The shots of one story: what we see, the prompt for Google Flow, and the finished clip.
export default function StoryShots({ scriptId, title, list, state, characters, dirty, act, onError }: Props) {
  const ask = useAsk();
  const [up, setUp] = useState<Record<string, number>>({}); // shot id → % uploaded
  const [copied, setCopied] = useState('');
  const [over, setOver] = useState('');
  const fail = (e: unknown) => onError(e instanceof Error ? e.message : String(e));

  async function run(body: object) { onError(''); try { await act(body); } catch (e) { fail(e); } }

  async function make() {
    const clips = list?.shots.filter((s) => s.clip).length || 0;
    if (clips && !(await ask({ title: 'Make new shots?', text: `The ${clips} clip${clips === 1 ? '' : 's'} already added to this story will be deleted.`, ok: 'Make new shots' }))) return;
    await run({ action: 'shots', id: scriptId });
  }

  async function upload(shot: Shot, f: File | undefined) {
    if (!f || up[shot.id] !== undefined) return;
    onError('');
    const uid = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
    const total = Math.max(1, Math.ceil(f.size / PIECE));
    try {
      for (let i = 0; i < total; i++) {
        setUp((u) => ({ ...u, [shot.id]: Math.round((i / total) * 100) }));
        await act({ action: 'clip', id: scriptId, shot: shot.id, uid, index: i, data: await read(f.slice(i * PIECE, (i + 1) * PIECE)), last: i === total - 1 });
      }
    } catch (e) { fail(e); } finally { setUp((u) => { const n = { ...u }; delete n[shot.id]; return n; }); }
  }

  async function copy(shot: Shot) {
    try { await navigator.clipboard.writeText(shot.prompt); setCopied(shot.id); setTimeout(() => setCopied((c) => (c === shot.id ? '' : c)), 2000); } catch { onError('Could not copy — open “See the prompt” and copy it by hand.'); }
  }

  async function build(have: number, total: number) {
    const gap = total - have;
    if (!(await ask({ title: `Build “${title}”?`, text: gap ? `${gap} of ${total} shots have no clip yet. Those will show a still character picture with a voice.` : 'Nova joins the clips into one video. It then waits in Studio for your approval.', ok: '🎬 Build video' }))) return;
    await run({ action: 'build', id: scriptId });
  }

  if (state.making) return <p className="muted" style={{ margin: 0 }}>🎬 Splitting the story into shots… about a minute.</p>;
  if (!list) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <strong>🎬 Shots</strong>
        <span className="muted" style={{ fontSize: 14 }}>Nova turns the script into 6 shots: the place, what happens, the camera and the words.</span>
        {state.error ? <span className="error" style={{ fontSize: 14 }}>Last try failed: {state.error}</span> : null}
        <div className="sg-actions"><button type="button" className="btn btn-primary" disabled={dirty} onClick={make}>🎬 Make the shots</button>{dirty ? <span className="hint">Save your changes first.</span> : null}</div>
      </div>
    );
  }

  const have = list.shots.filter((s) => s.clip).length;
  const total = list.shots.length;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong>🎬 Shots</strong>
        <span className={`chip ${have === total ? 'chip-ok' : 'chip-accent'}`}>{have} of {total} clips</span>
        <span style={{ flex: 1 }} />
        <a className="btn btn-ghost" style={{ minHeight: 34 }} href="https://labs.google/fx/tools/flow" target="_blank" rel="noreferrer">Open Google Flow ↗</a>
        <button type="button" className="btn btn-ghost" style={{ minHeight: 34 }} disabled={dirty} onClick={make}>New shots</button>
      </div>
      {state.error ? <span className="error" style={{ fontSize: 14 }}>Making new shots failed: {state.error}</span> : null}
      {list.stale ? <span className="hint">You changed the script after these shots were made. Press “New shots” to use your changes.</span> : null}
      <span className="hint">In Flow choose Video → Ingredients, model Veo 3.1 Lite (10 credits a clip), 9:16, 8 seconds, number of outputs 1. Add the character and background pictures shown on the shot, paste the prompt, download the clip and drop it here. When all {total} are in, the video builds itself. After 6 PM it is built with what is there if at least {list.need} clips are in.</span>

      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))' }}>
        {list.shots.map((s, i) => {
          const busy = up[s.id] !== undefined;
          const cast = s.who.map((id) => characters.find((c) => c.id === id)).filter(Boolean) as Char[];
          return (
            <article key={s.id} className="card" style={{ gap: 8, padding: 12, outline: over === s.id ? '2px dashed var(--accent)' : undefined }}
              onDragOver={(e) => { e.preventDefault(); setOver(s.id); }} onDragLeave={() => setOver('')}
              onDrop={(e) => { e.preventDefault(); setOver(''); void upload(s, e.dataTransfer.files?.[0]); }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <strong style={{ flex: 1 }}>{i + 1}. {s.title}</strong>
                {s.clip ? <span className="chip chip-ok">✓ {s.clip.seconds}s</span> : null}
              </div>
              {s.clip ? <video src={`/api/scripts/clip?id=${encodeURIComponent(scriptId)}&shot=${encodeURIComponent(s.id)}&v=${encodeURIComponent(s.clip.file)}`} controls playsInline preload="none" style={{ width: '100%', aspectRatio: '9 / 16', maxHeight: 340, background: '#000', borderRadius: 8 }} /> : null}
              <span style={{ fontSize: 14 }}>{s.action}</span>
              {s.lines.map((l, k) => <span key={k} style={{ fontSize: 14 }}><b>{l.name}:</b> “{l.text}”</span>)}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {s.background ? <a className="chip" href={`/api/characters/file?id=${encodeURIComponent(s.background.id)}&file=${encodeURIComponent(s.background.image)}`} download={`${s.background.name}.${s.background.image.split('.').pop()}`} title="Download the background for Flow">⬇ 🏙 {s.background.name}</a> : null}
                {cast.map((c) => c.image
                  ? <a key={c.id} className="chip" href={`/api/characters/file?id=${encodeURIComponent(c.id)}&file=${encodeURIComponent(c.image)}`} download={`${c.name}.${c.image.split('.').pop()}`} title="Download the picture for Flow">⬇ {c.name}</a>
                  : <span key={c.id} className="chip chip-warn" title="Upload a picture in Gallery → Faceless">{c.name}: no picture</span>)}
              </div>
              <details><summary className="hint" style={{ cursor: 'pointer' }}>See the prompt</summary><p style={{ fontSize: 13, whiteSpace: 'pre-wrap', margin: '6px 0 0' }}>{s.prompt}</p></details>
              <div className="sg-actions" style={{ flexWrap: 'wrap', marginTop: 'auto' }}>
                <button type="button" className="btn btn-ghost" style={{ minHeight: 34 }} onClick={() => copy(s)}>{copied === s.id ? '✓ Copied' : '📋 Copy prompt'}</button>
                <label className={`btn ${s.clip ? 'btn-ghost' : 'btn-primary'}`} style={{ minHeight: 34, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}>
                  {busy ? `Uploading ${up[s.id]}%` : s.clip ? 'Replace' : '+ Add clip'}
                  <input type="file" hidden disabled={busy} accept="video/mp4,video/quicktime,video/webm" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void upload(s, f); }} />
                </label>
                {s.clip ? <button type="button" className="btn btn-ghost" style={{ minHeight: 34 }} disabled={busy} onClick={() => run({ action: 'clip-remove', id: scriptId, shot: s.id })}>Remove</button> : null}
              </div>
            </article>
          );
        })}
      </div>

      <label className="field" style={{ maxWidth: 380 }}><span>Voices</span>
        <select className="select" value={list.sound} onChange={(e) => run({ action: 'sound', id: scriptId, sound: e.target.value })}>
          <option value="clip">From the clips (lips match the words)</option>
          <option value="nova">Nova’s AI voices (same voice in every video, lips may not match)</option>
        </select>
      </label>
      <div className="sg-actions" style={{ flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={have < list.need} onClick={() => build(have, total)}>🎬 Build video</button>
        {have < list.need ? <span className="hint">Needs at least {list.need} clips.</span> : null}
      </div>
    </div>
  );
}
