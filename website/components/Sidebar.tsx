'use client';

import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import ThemeToggle from './ThemeToggle';
import { AskProvider } from './Ask';
import Splash from './Splash';
import { IconCalendar, IconGrid, IconLibrary, IconLogout, IconMenu, IconPanel, IconScissors, IconSettings, IconX, NovaMark } from './Icons';

const IconBulb = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3Z" />
  </svg>
);
const IconTag = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9Z" /><circle cx="7.5" cy="7.5" r="1.5" />
  </svg>
);

const IconSpark = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 15l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />
  </svg>
);

const IconMusic = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
  </svg>
);

const IconFilm = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4" />
  </svg>
);

const IconImage = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.8" /><path d="m21 16-5-5-9 9" />
  </svg>
);

const links: { href: string; label: string; icon: ReactNode }[] = [
  { href: '/dashboard', label: 'Dashboard', icon: <IconGrid /> },
  { href: '/nova-ai', label: 'Nova AI', icon: <IconSpark /> },
  { href: '/studio', label: 'Studio', icon: <IconScissors /> },
  { href: '/clean-cuts', label: 'Clean Cuts', icon: <IconFilm /> },
  { href: '/gallery', label: 'Gallery', icon: <IconImage /> },
  { href: '/songs', label: 'Songs', icon: <IconMusic /> },
  { href: '/library', label: 'Library', icon: <IconLibrary /> },
  { href: '/schedule', label: 'Schedule', icon: <IconCalendar /> },
  { href: '/ideas', label: 'Ideas', icon: <IconBulb /> },
  { href: '/keywords', label: 'Keywords', icon: <IconTag /> },
  { href: '/settings', label: 'Settings', icon: <IconSettings /> },
];

const KEY = 'nova-nav-collapsed';

// App frame: side menu (collapsible on desktop, a drawer on phones) + page.
export default function AppShell({ user, children }: { user: string; children: ReactNode }) {
  const path = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [open, setOpen] = useState(false); // phone drawer
  const [busy, setBusy] = useState(false);

  useEffect(() => { try { setCollapsed(localStorage.getItem(KEY) === '1'); } catch {} }, []);
  useEffect(() => { setOpen(false); }, [path]); // close the drawer after navigating
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  function flip() {
    setCollapsed((c) => {
      try { localStorage.setItem(KEY, c ? '0' : '1'); } catch {}
      return !c;
    });
  }

  async function logout() {
    setBusy(true);
    await fetch('/api/auth/logout', { method: 'POST' });
    window.location.href = '/login';
  }

  return (
    <MotionConfig reducedMotion="user">
    <AskProvider>
    <div className={`shell${collapsed ? ' nav-collapsed' : ''}${open ? ' nav-open' : ''}`}>
      <Splash />
      <header className="mobile-bar">
        <button type="button" className="icon-btn" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}><IconMenu /></button>
        <Link href="/" className="brand"><NovaMark size={22} /><span>Nova Clipping</span></Link>
        <ThemeToggle />
      </header>

      <AnimatePresence>
        {open ? (
          <motion.div className="nav-scrim" onClick={() => setOpen(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
        ) : null}
      </AnimatePresence>

      <nav className="sidebar" aria-label="App">
        <div className="side-top">
          <Link href="/" className="brand"><NovaMark /><span className="nav-label">Nova Clipping</span></Link>
          <button type="button" className="icon-btn side-collapse" onClick={flip} aria-label={collapsed ? 'Expand menu' : 'Collapse menu'} data-tip={collapsed ? 'Expand' : 'Collapse'}><IconPanel /></button>
          <button type="button" className="icon-btn side-close" onClick={() => setOpen(false)} aria-label="Close menu"><IconX /></button>
        </div>

        {links.map((l) => {
          const active = path === l.href || path.startsWith(l.href + '/');
          return (
            <Link key={l.href} href={l.href} className={`nav-link${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined} data-tip={collapsed ? l.label : undefined}>
              {active ? <motion.span layoutId="nav-active" className="nav-active" transition={{ type: 'spring', stiffness: 500, damping: 38 }} /> : null}
              <span className="nav-ico">{l.icon}</span>
              <span className="nav-label">{l.label}</span>
            </Link>
          );
        })}

        <div className="sidebar-foot">
          <ThemeToggle withLabel />
          <button type="button" className="nav-link" onClick={logout} disabled={busy} data-tip={collapsed ? 'Sign out' : undefined} style={{ border: 0, background: 'transparent', cursor: 'pointer', font: 'inherit', width: '100%' }}>
            <span className="nav-ico"><IconLogout /></span>
            <span className="nav-label">{busy ? 'Signing out…' : 'Sign out'}</span>
          </button>
          <div className="account nav-label">
            <span className="muted" style={{ fontSize: 12 }}>Signed in as</span>
            <span style={{ fontWeight: 500, color: 'var(--heading)' }}>{user}</span>
          </div>
        </div>
      </nav>

      <main className="main">{children}</main>
    </div>
    </AskProvider>
    </MotionConfig>
  );
}
