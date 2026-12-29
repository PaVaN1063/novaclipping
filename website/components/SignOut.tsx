'use client';

import { useState } from 'react';
import { IconLogout } from './Icons';

export default function SignOut() {
  const [busy, setBusy] = useState(false);
  async function out() {
    setBusy(true);
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    window.location.href = '/login';
  }
  return <button type="button" className="btn btn-ghost" disabled={busy} onClick={out}><IconLogout /> {busy ? 'Signing out…' : 'Sign out'}</button>;
}
