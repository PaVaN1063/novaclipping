// The best times to post for an Indian audience (India time).
//
// From 2026 posting-time research for Reels and Shorts in India: evenings (about 7–10 PM IST)
// get the most reach, early afternoon (1–4 PM) is the next best. The daily posting plan
// (lib/planner.ts) uses the first postsPerDay of these, best first:
//   7:30 PM · 9:00 PM · 1:00 PM · 10:30 PM
export const PLAN_TIMES = [
  { h: 19, m: 30, label: '7:30 PM' },
  { h: 21, m: 0, label: '9:00 PM' },
  { h: 13, m: 0, label: '1:00 PM' },
  { h: 22, m: 30, label: '10:30 PM' },
];
