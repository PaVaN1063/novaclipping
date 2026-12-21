import { redirect } from 'next/navigation';

// The Ideas page became Scripts (Dec 2026).
export default function IdeasPage() {
  redirect('/scripts');
}
