'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

// In-page replacement for confirm() / prompt(), which some browsers and
// embedded views block silently (the click then seems to do nothing).
type Opts = { title: string; text?: string; ok?: string; cancel?: string; danger?: boolean; input?: { value: string; placeholder?: string } };
type Pending = Opts & { resolve: (v: string | boolean | null) => void };

const Ctx = createContext<(o: Opts) => Promise<string | boolean | null>>(async () => null);

/** const ask = useAsk(); if (await ask({ title: 'Delete?' })) … — with input: resolves to the text or null. */
export const useAsk = () => useContext(Ctx);

export function AskProvider({ children }: { children: ReactNode }) {
  const [p, setP] = useState<Pending | null>(null);
  const [val, setVal] = useState('');
  const okRef = useRef<HTMLButtonElement>(null);
  const inRef = useRef<HTMLInputElement>(null);

  const ask = useCallback((o: Opts) => new Promise<string | boolean | null>((resolve) => {
    setVal(o.input?.value ?? '');
    setP({ ...o, resolve });
  }), []);

  const close = useCallback((ok: boolean) => {
    if (!p) return;
    p.resolve(ok ? (p.input ? val.trim() || null : true) : p.input ? null : false);
    setP(null);
  }, [p, val]);

  useEffect(() => {
    if (!p) return;
    const t = setTimeout(() => (p.input ? inRef.current?.select() : okRef.current?.focus()), 30);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(false); };
    window.addEventListener('keydown', onKey);
    return () => { clearTimeout(t); window.removeEventListener('keydown', onKey); };
  }, [p, close]);

  return (
    <Ctx.Provider value={ask}>
      {children}
      <AnimatePresence>
        {p ? (
          <motion.div className="ask-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
            <motion.div role="dialog" aria-modal="true" aria-labelledby="ask-title" className="ask"
              initial={{ opacity: 0, y: 16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 10, scale: 0.98 }} transition={{ type: 'spring', stiffness: 420, damping: 32 }}>
              <h2 id="ask-title">{p.title}</h2>
              {p.text ? <p style={{ whiteSpace: 'pre-line' }}>{p.text}</p> : null}
              {p.input ? (
                <input ref={inRef} className="input" value={val} placeholder={p.input.placeholder} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && close(true)} />
              ) : null}
              <div className="ask-acts">
                <button type="button" className="btn btn-ghost" onClick={() => close(false)}>{p.cancel || 'Cancel'}</button>
                <button ref={okRef} type="button" className={`btn ${p.danger ? 'btn-danger' : 'btn-primary'}`} disabled={!!p.input && !val.trim()} onClick={() => close(true)}>{p.ok || 'OK'}</button>
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </Ctx.Provider>
  );
}
