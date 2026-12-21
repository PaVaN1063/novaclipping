import { redirect } from 'next/navigation';

// Keywords now live in Nova AI → Topics.
export default function KeywordsPage() {
  redirect('/nova-ai');
}
