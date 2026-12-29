'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

const Links = createContext<Record<string, string>>({});

/** Loads the picture links of these clips once, for every <ClipPic id> inside. */
export function ClipPics({ ids, children }: { ids: string[]; children: ReactNode }) {
  const [links, setLinks] = useState<Record<string, string>>({});
  const key = Array.from(new Set(ids)).slice(0, 200).join(',');
  useEffect(() => {
    if (!key) return;
    let stop = false;
    fetch(`/api/library/previews?ids=${key}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: { links?: Record<string, string> }) => { if (!stop && j.links) setLinks(j.links); })
      .catch(() => { /* the pictures stay plain */ });
    return () => { stop = true; };
  }, [key]);
  return <Links.Provider value={links}>{children}</Links.Provider>;
}

export const clock = (s: number | null | undefined) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}` : '');

/** A 9:16 picture of a clip: a still from its preview. Give `src`, or `id` inside <ClipPics>. */
export default function ClipPic({ id, src, len, score, className, children }: {
  id?: string | null; src?: string | null; len?: number | null; score?: number | null; className?: string; children?: ReactNode;
}) {
  const links = useContext(Links);
  const url = src ?? (id ? links[id] : null);
  return (
    <span className={`pic${className ? ` ${className}` : ''}`}>
      {url ? <video src={`${url}#t=0.6`} muted playsInline preload="metadata" tabIndex={-1} aria-hidden="true" /> : null}
      {len ? <span className="pic-len">{clock(len)}</span> : null}
      {score != null ? <span className="pic-score">{score}</span> : null}
      {children}
    </span>
  );
}
