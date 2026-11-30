'use client';

import { useEffect, useState } from 'react';
import { IconMoon, IconSun } from './Icons';

type Theme = 'dark' | 'light';

export default function ThemeToggle({ withLabel = false }: { withLabel?: boolean }) {
  const [theme, setTheme] = useState<Theme>('dark');

  useEffect(() => {
    const t = document.documentElement.dataset.theme;
    setTheme(t === 'light' ? 'light' : 'dark');
  }, []);

  function flip() {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('nova-theme', next);
    } catch {}
    setTheme(next);
  }

  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';

  if (withLabel) {
    return (
      <button type="button" className="nav-link" onClick={flip} data-tip-side="right" aria-label={label} style={{ border: 0, background: 'transparent', cursor: 'pointer', font: 'inherit', width: '100%' }}>
        <span className="nav-ico">{theme === 'dark' ? <IconSun /> : <IconMoon />}</span>
        <span className="nav-label">{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
      </button>
    );
  }

  return (
    <button type="button" className="icon-btn" onClick={flip} aria-label={label} data-tip={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
      {theme === 'dark' ? <IconSun /> : <IconMoon />}
    </button>
  );
}
