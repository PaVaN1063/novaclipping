'use client';

import { useCallback, useEffect, useState } from 'react';

type Settings = { when: 'silent' | 'always' | 'off'; style: string; voice: string; gameVolume: number; captions: boolean };
type Recent = { id: string; title: string; state: string; style: string | null; script: string | null; tries: number };
type View = { settings: Settings; gemini: boolean; styles: { id: string; label: string; about: string }[]; voices: { id: string; label: string }[]; recent: Recent[] };

const STATE: Record<string, [string, string]> = {
  pending: ['chip-accent', 'Waiting'],
  working: ['chip-accent', 'Narrating…'],
  done: ['chip-ok', 'Narrated'],
  failed: ['chip-danger', 'Failed'],
};

// The AI narrator: a girl's voice-over + highlighted captions for silent gameplay.
export default function NarrationSettings() {
  const [v, setV] = useState<View | null>(null);
  const [s, setS] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [redo, setRedo] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState(false);
  const [audio, setAudio] = useState<{ src: string; label: string } | null>(null);

  // Hear the selected voice reading a short line in the selected style.
  async function testVoice() {
    if (!s) return;
    setTesting(true);
    setMsg(null);
    const r = await fetch('/api/settings/narration/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voice: s.voice, style: s.style }) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; audio?: string };
    setTesting(false);
    if (!j.ok || !j.audio) { setMsg({ ok: false, text: j.error || 'Could not make the sample.' }); return; }
    const label = `${v?.voices.find((x) => x.id === s.voice)?.label || s.voice} · ${v?.styles.find((x) => x.id === s.style)?.label || s.style}`;
    setAudio({ src: j.audio, label });
    try { await new Audio(j.audio).play(); } catch {}
  }

  const load = useCallback(async () => {
    const r = await fetch('/api/settings/narration', { cache: 'no-store' });
    const j = (await r.json().catch(() => null)) as (View & { ok: boolean }) | null;
    if (j?.ok) { setV(j); setS((old) => old || j.settings); }
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);

  async function save() {
    if (!s) return;
    setBusy(true);
    setMsg(null);
    const r = await fetch('/api/settings/narration', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    setBusy(false);
    setMsg(j.ok ? { ok: true, text: 'Saved. New clips use these settings.' } : { ok: false, text: j.error || 'Could not save.' });
    load();
  }

  async function narrate(id: string) {
    setBusy(true);
    const r = await fetch(`/api/library/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'narrate', style: redo[id] || 'auto' }) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    setBusy(false);
    setMsg(j.ok ? { ok: true, text: 'Narrating it again — about a minute.' } : { ok: false, text: j.error || 'Could not start.' });
    load();
  }

  if (!v || !s) return <section className="card"><p className="muted">Loading…</p></section>;
  const styleAbout = v.styles.find((x) => x.id === s.style)?.about;

  return (
    <section className="card" style={{ gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2 style={{ fontSize: 18 }}>AI narrator (girl voice + captions)</h2>
          <span className="muted" style={{ fontSize: 14 }}>
            For gameplay with no talking (Minecraft, no-commentary runs): Gemini watches the clip, writes a voice-over in your style, reads it in a young female voice over the game sound, and adds word-by-word highlighted captions.
          </span>
        </div>
        <span className={`chip ${s.when === 'off' ? '' : 'chip-ok'}`}>{s.when === 'off' ? 'Off' : s.when === 'always' ? 'Every clip' : 'Silent clips'}</span>
      </div>
      {!v.gemini ? <p className="error">Add your Gemini key (Settings → AI) — the narrator uses Gemini.</p> : null}

      <div className="plan-settings">
        <label className="field"><span>Add a narrator to</span>
          <select className="select" value={s.when} onChange={(e) => setS({ ...s, when: e.target.value as Settings['when'] })}>
            <option value="silent">Silent clips only (no talking)</option>
            <option value="always">Every clip</option>
            <option value="off">Off</option>
          </select>
        </label>
        <label className="field"><span>Style</span>
          <select className="select" value={s.style} onChange={(e) => setS({ ...s, style: e.target.value })}>
            {v.styles.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </label>
        <label className="field"><span>Voice</span>
          <select className="select" value={s.voice} onChange={(e) => setS({ ...s, voice: e.target.value })}>
            {v.voices.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </label>
        <label className="field"><span>Game sound under the voice</span>
          <select className="select" value={String(s.gameVolume)} onChange={(e) => setS({ ...s, gameVolume: Number(e.target.value) })}>
            {[0, 0.15, 0.3, 0.5, 0.7].map((x) => <option key={x} value={x}>{Math.round(x * 100)}%</option>)}
          </select>
        </label>
        <label className="field"><span>Captions</span>
          <select className="select" value={s.captions ? 'on' : 'off'} onChange={(e) => setS({ ...s, captions: e.target.value === 'on' })}>
            <option value="on">On — highlight each word</option><option value="off">Off</option>
          </select>
        </label>
        <div style={{ display: 'flex', alignItems: 'end', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-ghost" disabled={testing || !v.gemini} onClick={testVoice} title="Hear the selected voice and style">{testing ? 'Making sample…' : '▶ Test voice'}</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>Save</button>
        </div>
        {audio ? (
          <div className="narr-player" style={{ gridColumn: '1 / -1' }}>
            <span className="hint">{audio.label}</span>
            <audio controls src={audio.src} />
          </div>
        ) : null}
        {styleAbout ? <span className="hint" style={{ gridColumn: '1 / -1' }}>{styleAbout}</span> : null}
      </div>
      <span className="hint">Clips wait (not checked, not posted) until the narrator is done — about a minute each.</span>
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}

      {v.recent.length ? (
        <div className="drive-table">
          <h3 className="plan-h">Recent narrated clips</h3>
          {v.recent.map((c) => (
            <div className="narr-row" key={c.id}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="plan-title">{c.title}</div>
                {c.script ? <div className="hint narr-script">{c.script}</div> : null}
              </div>
              <span className={`chip ${STATE[c.state]?.[0] || ''}`}>{STATE[c.state]?.[1] || c.state}{c.style ? ` · ${v.styles.find((x) => x.id === c.style)?.label || c.style}` : ''}</span>
              <span className="narr-redo">
                <select className="select" value={redo[c.id] || 'auto'} onChange={(e) => setRedo({ ...redo, [c.id]: e.target.value })}>
                  {v.styles.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </select>
                <button type="button" className="link-btn" disabled={busy || c.state === 'working'} onClick={() => narrate(c.id)}>Redo</button>
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
