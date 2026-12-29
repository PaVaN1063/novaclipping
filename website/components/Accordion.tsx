'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useId, useState, type ReactNode } from 'react';

/** A panel of accordion lines. Extra details live here, so a page shows only what matters first. */
export function Folds({ children, plain, label }: { children: ReactNode; plain?: boolean; label?: string }) {
  return <section className={`folds${plain ? ' plain' : ''}`} aria-label={label}>{children}</section>;
}

/**
 * One accordion line: the title, a short summary while it is closed, and a body that slides open.
 * The open / closed choice is remembered per `id` on this device. `keep` keeps the body loaded while
 * closed (for parts that fetch something the summary needs).
 */
export function Fold({ id, title, badge, meta, defaultOpen = false, keep, force, children }: {
  id: string; title: string; badge?: number | string | null; meta?: ReactNode; defaultOpen?: boolean; keep?: boolean; force?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const body = useId();
  useEffect(() => {
    const onHash = () => {
      if (window.location.hash !== `#${id}`) return false;
      setOpen(true);
      setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 400);
      return true;
    };
    window.addEventListener('hashchange', onHash);
    const stop = () => window.removeEventListener('hashchange', onHash);
    if (onHash()) return stop;
    try {
      const v = localStorage.getItem(`nova-acc-${id}`);
      if (v === '1') setOpen(true);
      else if (v === '0') setOpen(false);
    } catch { /* private mode: keep the default */ }
    return stop;
  }, [id]);
  useEffect(() => { if (force) setOpen(true); }, [force]);

  function flip() {
    const next = !open;
    setOpen(next);
    try { localStorage.setItem(`nova-acc-${id}`, next ? '1' : '0'); } catch { /* ignore */ }
  }

  const ease = [0.2, 0.8, 0.2, 1] as const;
  const shut = { height: 0, opacity: 0 };
  const wide = { height: 'auto', opacity: 1 };
  return (
    <div className={`fold${open ? ' open' : ''}`} id={id}>
      <button type="button" className="fold-head" aria-expanded={open} aria-controls={body} onClick={flip}>
        <span className="fold-t">{title}{badge !== undefined && badge !== null && badge !== '' ? <span className="chip">{badge}</span> : null}</span>
        <span className="fold-s">{meta}</span>
        <svg className="fold-chev" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {keep ? (
        <motion.div id={body} className="fold-body" inert={!open} initial={false} animate={open ? wide : shut} transition={{ duration: 0.35, ease }}>
          <div className="fold-in">{children}</div>
        </motion.div>
      ) : (
        <AnimatePresence initial={false}>
          {open ? (
            <motion.div key="body" id={body} className="fold-body" initial={shut} animate={wide} exit={shut} transition={{ duration: 0.35, ease }}>
              <div className="fold-in">{children}</div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      )}
    </div>
  );
}

/** A panel with a single accordion line. */
export default function Accordion(p: Parameters<typeof Fold>[0]) {
  return <Folds><Fold {...p} /></Folds>;
}
