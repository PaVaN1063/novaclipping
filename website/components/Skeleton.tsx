// Grey shimmering placeholders shown while a page loads (instead of the word "Loading…").
export function Skel({ w, h = 14, r = 8, style }: { w?: number | string; h?: number | string; r?: number; style?: React.CSSProperties }) {
  return <span className="skel" aria-hidden="true" style={{ width: w ?? '100%', height: h, borderRadius: r, ...style }} />;
}

/** Clip cards (Studio): a tall picture and two text lines each. */
export function ClipGridSkeleton({ n = 6 }: { n?: number }) {
  return (
    <div className="picks" role="status" aria-label="Loading clips">
      {Array.from({ length: n }).map((_, i) => (
        <div key={i} className="col" style={{ gap: 10 }}>
          <Skel h="auto" r={18} style={{ aspectRatio: '9 / 16' }} />
          <Skel w="80%" h={14} /><Skel w="50%" h={11} />
        </div>
      ))}
    </div>
  );
}

/** List rows (Library, Songs…): a line of text and a short second line. */
export function RowsSkeleton({ n = 6 }: { n?: number }) {
  return (
    <div className="skel-rows" role="status" aria-label="Loading">
      {Array.from({ length: n }).map((_, i) => (
        <div key={i} className="skel-row"><Skel w={22} h={22} r={6} /><div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}><Skel w="70%" h={15} /><Skel w="40%" h={11} /></div><Skel w={64} h={26} r={999} /></div>
      ))}
    </div>
  );
}
