'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type Props = { autoPost: boolean; platforms: string[]; gapHours: number; maxParallel: number; storageLimitGb: number };

// How the site handles new clips by their viral score.
export default function AutomationSettings(p: Props) {
  const router = useRouter();
  const [v, setV] = useState(p);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const toggle = (pl: string) => setV((x) => ({ ...x, platforms: x.platforms.includes(pl) ? x.platforms.filter((y) => y !== pl) : [...x.platforms, pl] }));

  async function save() {
    setBusy(true);
    const r = await fetch('/api/settings/automation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    setBusy(false);
    setMsg(j.ok ? { ok: true, text: 'Saved.' } : { ok: false, text: j.error || 'Could not save.' });
    router.refresh();
  }

  return (
    <div className="col set-panel">
      <label className="switch-row">
        <span className="grow">Post clips with 85 or more by itself<span className="hint">Only after the copyright and guidelines check</span></span>
        <span className="ai-switch"><input type="checkbox" role="switch" aria-label="Post the best clips by itself" checked={v.autoPost} onChange={(e) => setV({ ...v, autoPost: e.target.checked })} /><span className="ai-switch-ui" aria-hidden="true" /></span>
      </label>
      <div className="kv">
        <div><p>70 to 84</p><p>Asks you, here or by email</p></div>
        <div><p>50 to 69</p><p>Waits for your approval</p></div>
        <div><p>Under 50</p><p>On hold, not posted</p></div>
        <div><p>Time between posts</p><p>5 minutes</p></div>
      </div>
      <p className="hint">YouTube allows about 6 uploads a day; the rest go out after its daily reset. Clips not posted in 7 days go on hold. Posted clips are deleted from the server after 7 days, and a record stays.</p>
      <div className="field">
        <span>Post to</span>
        <div style={{ display: 'flex', gap: 8 }}>
          {['youtube', 'instagram'].map((pl) => (
            <button key={pl} type="button" className={`toggle-btn ${pl === 'youtube' ? 'yt' : 'ig'}`} aria-pressed={v.platforms.includes(pl)} onClick={() => toggle(pl)}>
              {pl === 'youtube' ? 'YouTube' : 'Instagram'}
            </button>
          ))}
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
        <label className="field"><span>Videos clipped at the same time</span>
          <select className="select" value={v.maxParallel} onChange={(e) => setV({ ...v, maxParallel: Number(e.target.value) })}>
            {[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="field"><span>Storage limit (GB)</span>
          <input className="input" type="number" min={10} max={145} value={v.storageLimitGb} onChange={(e) => setV({ ...v, storageLimitGb: Number(e.target.value) })} />
        </label>
      </div>
      {msg ? <p className={msg.ok ? 'hint' : 'error'}>{msg.text}</p> : null}
      <div><button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></div>
    </div>
  );
}
