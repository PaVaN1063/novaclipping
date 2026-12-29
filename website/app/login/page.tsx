import Link from 'next/link';
import { NovaMark } from '@/components/Icons';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { COOKIE, readSession, safeNext } from '@/lib/session';

export const dynamic = 'force-dynamic';

const ERRORS: Record<string, string> = {
  denied: 'This Google account is not allowed to use Nova Clipping.',
  expired: 'The sign-in took too long or was opened twice. Please try again.',
  google: 'Google could not confirm your account. Please try again.',
  setup: 'Google sign-in is not set up on this server yet.',
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  // Already signed in: go straight to where you were heading.
  if (!error && (await readSession((await cookies()).get(COOKIE)?.value))) redirect(safeNext(next));
  const msg = error ? ERRORS[error] || 'Could not sign in. Please try again.' : '';
  return (
    <div className="login">
      <main className="login-main">
        <NovaMark size={56} />
        <h1>Welcome back</h1>
        <p className="muted" style={{ fontSize: 17 }}>Your clips kept going while you were away.</p>
        {msg ? <div className="banner banner-warn" role="alert">{msg}</div> : null}
        <a className="btn btn-primary btn-lg" href={`/api/auth/google/start?next=${encodeURIComponent(safeNext(next))}`}>Continue with Google</a>
        <p className="hint">Only approved accounts can sign in.</p>
        <Link href="/" className="muted">Back to the website</Link>
      </main>
      <div className="login-art" aria-hidden="true">
        <div style={{ marginTop: -120 }}>{['city', 'rain'].map((n) => <span key={n} className="pic"><img src={`/brand/art/${n}.svg`} alt="" /></span>)}</div>
        <div>{['desert', 'drive'].map((n) => <span key={n} className="pic"><img src={`/brand/art/${n}.svg`} alt="" /></span>)}</div>
      </div>
    </div>
  );
}
