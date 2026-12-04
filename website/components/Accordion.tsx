'use client';

import { useEffect, useState, type ReactNode } from 'react';

// A card whose body folds away. The open / closed choice is remembered per `id` on this device.
export default function Accordion({ id, title, badge, meta, defaultOpen = true, children }: {
  id: string; title: string; badge?: number | string | null; meta?: ReactNode; defaultOpen?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    try {
      const v = localStorage.getItem(`nova-acc-${id}`);
      if (v === '1') setOpen(true);
      else if (v === '0') setOpen(false);
    } catch { /* private mode: keep the default */ }
  }, [id]);

  function flip() {
    setOpen((o) => {
      try { localStorage.setItem(`nova-acc-${id}`, o ? '0' : '1'); } catch { /* ignore */ }
      return !o;
    });
  }

  return (
    <section className={`card acc${open ? ' open' : ''}`}>
      <button type="button" className="acc-head" aria-expanded={open} onClick={flip}>
        <span className="acc-title">
          {title}
          {badge !== undefined && badge !== null && badge !== '' ? <span className="chip">{badge}</span> : null}
        </span>
        {meta ? <span className="acc-meta">{meta}</span> : null}
        <svg className="acc-chev" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open ? <div className="acc-body">{children}</div> : null}
    </section>
  );
}
