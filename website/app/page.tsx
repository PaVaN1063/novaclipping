import { cookies } from 'next/headers';
import Landing from '@/components/Landing';
import { COOKIE, readSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

// Public home page. If you're already signed in it says so and links straight in.
export default async function Home() {
  const store = await cookies();
  const session = await readSession(store.get(COOKIE)?.value);
  return <Landing user={session?.user ?? null} />;
}
