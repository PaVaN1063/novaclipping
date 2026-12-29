'use client';

import { useEffect, useState } from 'react';
import { Fold, Folds } from './Accordion';
import { useAsk } from './Ask';
import { IconX } from './Icons';

type Line = { who: string; name: string; emotion: string; text: string };
type Shot = { id: string; title: string; place: string; action: string; camera: string; who: string[]; lines: Line[]; prompt: string; background?: { id: string; name: string; image: string } | null; clip: { file: string; size: number; seconds: number; audio: boolean; at: string } | null };
export type ShotList = { madeAt: string; sound: 'clip' | 'nova'; shots: Shot[]; need: number; stale: boolean };
type Char = { id: string; name: string; image: string | null };
type Props = { scriptId: string; title: string; list: ShotList | null; state: { making: boolean; error: string | null }; characters: Char[]; dirty: boolean; act: (body: object) => Promise<void>; onError: (m: string) => void };

const PIECE = 2 * 1024 * 1024;
const read = (f: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(new Error('Could not read the file.')); r.readAsDataURL(f); });

type Pick = { file: File; url: string; shot: string };
/** Which shot is each file for? A number in its name (shot-3.mp4) wins, else the order they were downloaded in. */
function guess(files: File[], shots: Shot[]): Pick[] {
  const nums = files.map((f) => Number(f.name.match(/^(?:shot|clip)?[\s_-]*(\d{1,2})(?!\d)/i)?.[1] || f.name.match(/shot[\s_-]*(\d{1,2})(?!\d)/i)?.[1] || 0));
  const numbered = nums.every((n) => n >= 1 && n <= shots.length) && new Set(nums).size === nums.length;
  if (numbered) return files.map((file, i) => ({ file, url: URL.createObjectURL(file), shot: shots[nums[i] - 1].id })).sort((a, b) => shots.findIndex((s) => s.id === a.shot) - shots.findIndex((s) => s.id === b.shot));
  const free = [...shots.filter((s) => !s.clip), ...shots.filter((s) => s.clip)];
  return [...files].sort((a, b) => a.lastModified - b.lastModified).map((file, i) => ({ file, url: URL.createObjectURL(file), shot: free[i]?.id || '' }));
}

// The shots of one story: what we see, the prompt for Google Flow, and the finished clip.
export default function StoryShots({ scriptId, title, list, state, characters, dirty, act, onError }: Props) {
  const ask = useAsk();
  const [up, setUp] = useState<Record<string, number>>({}); // shot id → % uploaded
  const [copied, setCopied] = useState('');
  const [over, setOver] = useState('');
  const [cur, setCur] = useState<string | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]); // several clips chosen at once, before they are sent
  const [sending, setSending] = useState(false);
  useEffect(() => { setPicks((p) => { p.forEach((x) => URL.revokeObjectURL(x.url)); return []; }); }, [scriptId]);
  const fail = (e: unknown) => onError(e instanceof Error ? e.message : String(e));

  async function run(body: object) { onError(''); try { await act(body); } catch (e) { fail(e); } }

  async function make() {
    const clips = list?.shots.filter((s) => s.clip).length || 0;
    if (clips && !(await ask({ title: 'Make new shots?', text: `The ${clips} clip${clips === 1 ? '' : 's'} already added to this story will be deleted.`, ok: 'Make new shots' }))) return;
    await run({ action: 'shots', id: scriptId });
  }

  async function upload(shot: Shot, f: File | undefined): Promise<boolean> {
    if (!f || up[shot.id] !== undefined) return false;
    onError('');
    const uid = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
    const total = Math.max(1, Math.ceil(f.size / PIECE));
    try {
      for (let i = 0; i < total; i++) {
        setUp((u) => ({ ...u, [shot.id]: Math.round((i / total) * 100) }));
        await act({ action: 'clip', id: scriptId, shot: shot.id, uid, index: i, data: await read(f.slice(i * PIECE, (i + 1) * PIECE)), last: i === total - 1 });
      }
      return true;
    } catch (e) { fail(e); return false; } finally { setUp((u) => { const n = { ...u }; delete n[shot.id]; return n; }); }
  }

  function choose(files: FileList | null | undefined) {
    const l = Array.from(files || []).filter((f) => f.type.startsWith('video/')).slice(0, list?.shots.length || 0);
    if (!l.length || !list) return;
    picks.forEach((x) => URL.revokeObjectURL(x.url));
    setPicks(guess(l, list.shots));
  }

  // One after another; a clip that fails stays in the list with its reason shown on top.
  async function sendAll() {
    if (!list) return;
    setSending(true);
    for (const p of picks) {
      const shot = list.shots.find((s) => s.id === p.shot);
      if (!shot || !(await upload(shot, p.file))) break;
      URL.revokeObjectURL(p.url);
      setPicks((x) => x.filter((y) => y !== p));
    }
    setSending(false);
  }

  async function copy(shot: Shot) {
    try { await navigator.clipboard.writeText(shot.prompt); setCopied(shot.id); setTimeout(() => setCopied((c) => (c === shot.id ? '' : c)), 2000); } catch { onError('Could not copy. Open “Full prompt” and copy it by hand.'); }
  }

  async function build(have: number, total: number) {
    const gap = total - have;
    if (!(await ask({ title: `Make the video of “${title}”?`, text: gap ? `${gap} of ${total} shots have no clip yet. Those will show a still character picture with a voice.` : 'Nova joins the clips into one video. It then waits in Clips for your approval.', ok: 'Make the video' }))) return;
    await run({ action: 'build', id: scriptId });
  }

  if (state.making) return <div className="empty"><p>Planning the shots. It takes about a minute.</p></div>;
  if (!list) {
    return (
      <div className="empty">
        <p>Nova turns the script into 6 shots: the place, what happens, the camera and the words.</p>
        {state.error ? <p className="error">The last try failed: {state.error}</p> : null}
        <button type="button" className="btn btn-primary" disabled={dirty} onClick={make}>Make the shots</button>
        {dirty ? <p className="hint">Save your changes first.</p> : null}
      </div>
    );
  }

  const have = list.shots.filter((s) => s.clip).length;
  const total = list.shots.length;
  const at = Math.max(0, list.shots.findIndex((s) => s.id === cur));
  const shot = list.shots[at];
  const clipUrl = (s: Shot) => `/api/scripts/clip?id=${encodeURIComponent(scriptId)}&shot=${encodeURIComponent(s.id)}&v=${encodeURIComponent(s.clip!.file)}`;
  const file = (id: string, image: string) => `/api/characters/file?id=${encodeURIComponent(id)}&file=${encodeURIComponent(image)}`;
  const castOf = (s: Shot) => s.who.map((id) => characters.find((c) => c.id === id)).filter(Boolean) as Char[];
  const still = (s: Shot) => { const c = castOf(s).find((x) => x.image); return c?.image ? file(c.id, c.image) : s.background ? file(s.background.id, s.background.image) : null; };
  const busy = up[shot.id] !== undefined;
  const cast = castOf(shot);

  return (
    <>
      {state.error ? <p className="error">Making new shots failed: {state.error}</p> : null}
      {list.stale ? <div className="banner banner-warn"><span className="grow">You changed the script after these shots were made.</span><button type="button" className="btn btn-ghost" disabled={dirty} onClick={make}>Make new shots</button></div> : null}
      <section className="split">
        <div className="split-main">
          <div className="shots">
            {list.shots.map((s, i) => (
              <div key={s.id} className="shot-card">
              <button type="button" className={`pick${!cur ? ' auto' : ''}${over === s.id ? ' over' : ''}`} aria-pressed={shot.id === s.id} onClick={() => setCur(s.id)}
                onDragOver={(e) => { e.preventDefault(); setOver(s.id); }} onDragLeave={() => setOver('')} onDrop={(e) => { e.preventDefault(); setOver(''); if (e.dataTransfer.files.length > 1) choose(e.dataTransfer.files); else void upload(s, e.dataTransfer.files?.[0]); }}>
                <span className="pic">
                  {s.clip ? <video src={`${clipUrl(s)}#t=0.6`} muted playsInline preload="metadata" tabIndex={-1} /> : still(s) ? <img src={still(s)!} alt="" loading="lazy" style={{ objectPosition: '50% 0' }} /> : null}
                  <span className="pic-len">{up[s.id] !== undefined ? `Uploading ${up[s.id]}%` : s.clip ? `Clip added, ${Math.round(s.clip.seconds)} s` : 'Needs a clip'}</span>
                </span>
                <span className="pick-t"><span className="muted num">{i + 1}</span> {s.title}</span>
              </button>
              <button type="button" className="btn btn-ghost shot-copy" onClick={() => copy(s)} aria-label={`Copy the prompt of shot ${i + 1}`}>{copied === s.id ? 'Copied' : 'Copy prompt'}</button>
              </div>
            ))}
          </div>
          {picks.length ? (
            <section className="card add-picks" aria-label="Clips to add">
              <h3 style={{ fontSize: 18 }}>Is each clip on the right shot?</h3>
              {picks.map((p) => (
                <div key={p.url} className="line">
                  <video src={`${p.url}#t=0.6`} muted playsInline preload="metadata" />
                  <span className="grow truncate" title={p.file.name}>{p.file.name}</span>
                  {up[p.shot] !== undefined ? <span className="hint num">{up[p.shot]}%</span> : (
                    <select className="select sel-sm" aria-label={`Shot for ${p.file.name}`} disabled={sending} value={p.shot} onChange={(e) => { const to = e.target.value; setPicks((x) => x.map((y) => (y === p ? { ...y, shot: to } : y.shot === to ? { ...y, shot: p.shot } : y))); }}>
                      {list.shots.map((s, i) => <option key={s.id} value={s.id}>{i + 1}. {s.title}{s.clip ? ' (replaces its clip)' : ''}</option>)}
                    </select>
                  )}
                </div>
              ))}
              <div className="row wrap">
                <button type="button" className="btn btn-primary" disabled={sending} onClick={sendAll}>{sending ? 'Adding…' : `Add ${picks.length} ${picks.length === 1 ? 'clip' : 'clips'}`}</button>
                <button type="button" className="btn btn-text" disabled={sending} onClick={() => { picks.forEach((x) => URL.revokeObjectURL(x.url)); setPicks([]); }}>Cancel</button>
              </div>
            </section>
          ) : null}
          <div className="row wrap">
            <button type="button" className="btn btn-primary" disabled={have < list.need} onClick={() => build(have, total)}>Make the video</button>
            <label className="btn btn-ghost" style={sending ? { opacity: 0.6 } : undefined}>Add all clips at once
              <input type="file" multiple className="sr-only" disabled={sending} accept="video/mp4,video/quicktime,video/webm" onChange={(e) => { choose(e.target.files); e.target.value = ''; }} />
            </label>
            <span className="hint">{have < list.need ? `Add at least ${list.need} clips first. When all ${total} are in, it starts by itself.` : have < total ? `${total - have} ${total - have === 1 ? 'shot' : 'shots'} without a clip will show a still picture with a voice.` : 'All clips are in.'}</span>
          </div>
        </div>

        {cur ? <button type="button" className="side-scrim" aria-label="Close" onClick={() => setCur(null)} /> : null}
        <aside className={`card side${cur ? ' open' : ''}`} aria-label="Chosen shot">
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <div className="grow"><p className="hint num">Shot {at + 1} of {total}</p><h2 style={{ fontSize: 25, margin: '4px 0 14px' }}>{shot.title}</h2></div>
            <button type="button" className="icon-btn side-close" aria-label="Close" onClick={() => setCur(null)}><IconX /></button>
          </div>
          {shot.clip ? <video key={shot.clip.file} className="side-video" style={{ marginBottom: 14 }} src={`${clipUrl(shot)}#t=0.6`} controls playsInline preload="metadata" /> : null}
          <p>{shot.action}</p>
          <div className="col" style={{ margin: '18px 0', gap: 12 }}>
            {shot.lines.map((l, k) => {
              const c = characters.find((x) => x.id === l.who || x.name === l.name);
              return (
                <div key={k} className="say">
                  {c?.image ? <img src={file(c.id, c.image)} alt="" /> : <span aria-hidden="true">{l.name.slice(0, 1)}</span>}
                  <div><p className="hint">{l.name}{l.emotion ? `, ${l.emotion}` : ''}</p><p style={{ fontWeight: 550 }}>{l.text}</p></div>
                </div>
              );
            })}
          </div>
          <div className="col" style={{ gap: 10 }}>
            <button type="button" className={`btn ${shot.clip ? 'btn-ghost' : 'btn-primary'}`} onClick={() => copy(shot)}>{copied === shot.id ? 'Copied' : 'Copy prompt for Flow'}</button>
            <label className="btn btn-ghost" style={busy ? { opacity: 0.6 } : undefined}>{busy ? `Uploading ${up[shot.id]}%` : shot.clip ? 'Replace the clip' : 'Add the finished clip'}
              <input type="file" className="sr-only" disabled={busy} accept="video/mp4,video/quicktime,video/webm" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void upload(shot, f); }} />
            </label>
          </div>
          <Folds plain>
            <Fold id="shot-pics" title="Pictures for Flow" meta={`${cast.filter((c) => c.image).length + (shot.background ? 1 : 0)} to download`}>
              <div className="flow-pics">
                {shot.background ? <a href={file(shot.background.id, shot.background.image)} download={`${shot.background.name}.${shot.background.image.split('.').pop()}`}><img src={file(shot.background.id, shot.background.image)} alt="" /><span>{shot.background.name}</span></a> : null}
                {cast.map((c) => c.image ? <a key={c.id} href={file(c.id, c.image)} download={`${c.name}.${c.image.split('.').pop()}`}><img src={file(c.id, c.image)} alt="" /><span>{c.name}</span></a> : <span key={c.id} className="hint">{c.name} has no picture yet. Add one in <a href="/gallery">Characters</a>.</span>)}
              </div>
              <p className="hint">Press a picture to download it.</p>
            </Fold>
            <Fold id="shot-prompt" title="Full prompt" meta="Camera, place, style">
              <div className="kv"><div><p>Camera</p><p>{shot.camera}</p></div><div><p>Place</p><p>{shot.place}</p></div></div>
              <p className="prompt">{shot.prompt}</p>
            </Fold>
            {shot.clip ? <Fold id="shot-change" title="Remove this clip" meta=""><button type="button" className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => run({ action: 'clip-remove', id: scriptId, shot: shot.id })}>Remove the clip</button></Fold> : null}
          </Folds>
        </aside>
      </section>

      <Folds>
        <Fold id="shot-how" title="How to make the clips" meta="In Google Flow, about 10 credits each">
          <ol className="plain-list">
            <li>Open Google Flow and choose Video, then Ingredients.</li>
            <li>Pick Veo 3.1 Lite, 9:16, 8 seconds, 1 output.</li>
            <li>Add the pictures of the characters and the place shown on the shot.</li>
            <li>Press Copy prompt on the shot, paste it in Flow and make the clip.</li>
            <li>Download all the clips, then press Add all clips at once and check the order.</li>
          </ol>
          <p className="hint">After 6 PM the video is made with what is there, if at least {list.need} clips are in.</p>
          <div className="row wrap"><a className="btn btn-ghost" href="https://labs.google/fx/tools/flow" target="_blank" rel="noreferrer">Open Google Flow</a><button type="button" className="btn btn-text" disabled={dirty} onClick={make}>Plan new shots</button></div>
        </Fold>
      </Folds>
    </>
  );
}
