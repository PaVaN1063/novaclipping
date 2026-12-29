'use client';

import { MotionConfig, motion } from 'framer-motion';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { AskProvider } from './Ask';
import { IconCalendar, IconHome, IconLibrary, IconScissors, IconSettings, IconSpark, NovaMark } from './Icons';
import Splash from './Splash';
import ThemeToggle from './ThemeToggle';

// Five places. "Create" holds Clips, Songs and Stories; "Library" also holds the pictures, characters and voices.
const links: { href: string; label: string; icon: ReactNode; also?: string[] }[] = [
  { href: '/dashboard', label: 'Home', icon: <IconHome />, also: ['/batches'] },
  { href: '/studio', label: 'Create', icon: <IconScissors size={22} />, also: ['/songs', '/scripts'] },
  { href: '/nova-ai', label: 'Nova AI', icon: <IconSpark /> },
  { href: '/library', label: 'Library', icon: <IconLibrary size={22} />, also: ['/gallery'] },
  { href: '/schedule', label: 'Schedule', icon: <IconCalendar size={22} /> },
];

const under = (path: string, href: string) => path === href || path.startsWith(href + '/');

function Links({ path, id }: { path: string; id: string }) {
  return links.map((l) => {
    const active = [l.href, ...(l.also || [])].some((h) => under(path, h));
    return (
      <Link key={l.href} href={l.href} className={`rail-link${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined}>
        {active ? <motion.span layoutId={id} className="rail-pill" transition={{ type: 'spring', stiffness: 420, damping: 36 }} /> : null}
        {l.icon}<span>{l.label}</span>
      </Link>
    );
  });
}

// App frame: a slim menu on the left; on phones a small top bar and a menu bar at the bottom.
export default function AppShell({ children }: { user?: string; children: ReactNode }) {
  const path = usePathname();
  const settings = under(path, '/settings');
  return (
    <MotionConfig reducedMotion="user">
      <AskProvider>
        <div className="shell">
          <Splash />
          <header className="topbar">
            <Link href="/" aria-label="Nova Clipping website"><NovaMark size={34} /></Link>
            <span className="row" style={{ gap: 2 }}>
              <ThemeToggle />
              <Link href="/settings" className="icon-btn" aria-label="Settings" aria-current={settings ? 'page' : undefined}><IconSettings size={22} /></Link>
            </span>
          </header>

          <nav className="rail" aria-label="Main menu">
            <Link href="/" className="rail-link rail-logo" aria-label="Nova Clipping website"><NovaMark size={38} /></Link>
            <Links path={path} id="rail-pill" />
            <span className="rail-gap" />
            <ThemeToggle withLabel />
            <Link href="/settings" className={`rail-link${settings ? ' active' : ''}`} aria-current={settings ? 'page' : undefined}>
              {settings ? <motion.span layoutId="rail-pill" className="rail-pill" transition={{ type: 'spring', stiffness: 420, damping: 36 }} /> : null}
              <IconSettings size={22} /><span>Settings</span>
            </Link>
          </nav>

          <main className="main">{children}</main>

          <nav className="dock" aria-label="Main menu"><Links path={path} id="dock-pill" /></nav>
        </div>
      </AskProvider>
    </MotionConfig>
  );
}
