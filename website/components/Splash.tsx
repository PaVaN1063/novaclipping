'use client';

import { useEffect, useState } from 'react';
import { NovaMark } from './Icons';

// A short welcome screen on phones, once per visit (it is hidden by CSS on bigger screens).
export default function Splash() {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let seen = false;
    try { seen = sessionStorage.getItem('nova-splash') === '1'; sessionStorage.setItem('nova-splash', '1'); } catch { /* ignore */ }
    if (seen) { setGone(true); return; }
    const t = setTimeout(() => setGone(true), 1700);
    return () => clearTimeout(t);
  }, []);
  if (gone) return null;
  return (
    <div className="splash" aria-hidden="true">
      <div className="splash-logo"><NovaMark size={84} /></div>
      <div className="splash-name">Nova Clipping</div>
      <div className="splash-tag">Long videos in, viral clips out</div>
      <div className="splash-bar"><span /></div>
    </div>
  );
}
