import Link from 'next/link';

const CREATE = [['/studio', 'Clips'], ['/songs', 'Songs'], ['/scripts', 'Stories']] as const;

/** The three things you can make. Shown at the top of Clips, Songs and Stories. */
export function CreateTabs({ at }: { at: '/studio' | '/songs' | '/scripts' }) {
  return (
    <nav className="tabs" aria-label="What to create">
      {CREATE.map(([href, label]) => <Link key={href} href={href} aria-current={href === at ? 'page' : undefined}>{label}</Link>)}
    </nav>
  );
}

const LIBRARY = [['/library', 'Clips', 'clips'], ['/library?tab=sources', 'Source videos', 'sources'], ['/gallery', 'Characters', 'characters'], ['/gallery?tab=pictures', 'Face cam', 'pictures'], ['/gallery?tab=voices', 'Voices', 'voices']] as const;
export type LibraryTab = (typeof LIBRARY)[number][2];

/** Everything Nova keeps for you: finished clips, source videos, characters, face cam files and voices. */
export function LibraryTabs({ at, onPick }: { at: LibraryTab; onPick?: (t: LibraryTab) => boolean }) {
  return (
    <nav className="tabs" aria-label="Library">
      {LIBRARY.map(([href, label, id]) => (
        <Link key={id} href={href} aria-current={id === at ? 'page' : undefined} onClick={(e) => { if (onPick?.(id)) e.preventDefault(); }}>{label}</Link>
      ))}
    </nav>
  );
}
