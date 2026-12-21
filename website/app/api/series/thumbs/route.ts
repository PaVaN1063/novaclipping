import { NextResponse } from 'next/server';

// Removed in Dec 2026 (Clean Cuts / campaigns). Kept as an empty route so old links get a clear answer.
const gone = () => NextResponse.json({ ok: false, error: 'This feature was removed.' }, { status: 410 });
export const GET = gone;
export const POST = gone;
