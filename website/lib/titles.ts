// Better titles for every new clip: English only (Hindi, Telugu… are translated),
// a hook that makes people stop scrolling, and no "#ad" in the title (campaign
// disclosure stays in the description + YouTube's paid-promotion label).
import { askJson } from './llm';
import { readDb } from './store';

type Words = { title: string; description: string; hashtags: string[] };

const schema = {
  type: 'OBJECT',
  properties: {
    clips: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { title: { type: 'STRING' }, description: { type: 'STRING' }, hashtags: { type: 'ARRAY', items: { type: 'STRING' } } },
        required: ['title', 'description', 'hashtags'],
      },
    },
  },
  required: ['clips'],
};

const AD = /^\s*(#ad|#sponsored|#paid|ad:|\[ad\])(?![\p{L}\p{N}_])\s*[·|:-]?\s*/iu;
export const stripAd = (t: string) => { let s = t; while (AD.test(s)) s = s.replace(AD, ''); return s.trim(); };

/** Rewrites the titles of one video's clips in one AI call. Keeps the old words if the AI is busy. */
export async function polishTitles<T extends Words>(clips: T[], ctx: { sourceTitle?: string | null }): Promise<T[]> {
  if (!clips.length) return clips;
  for (const c of clips) c.title = stripAd(c.title);
  try {
    const db = await readDb();
    const prompt = [
      `Write YouTube Shorts / Instagram Reels titles for ${clips.length} gaming clips${ctx.sourceTitle ? ` cut from “${ctx.sourceTitle}”` : ''}.`,
      'Here is what the clipping AI wrote for each clip (may be in Hindi, Telugu or another language, or weak):',
      ...clips.map((c, i) => `Clip ${i + 1}: title “${c.title}” — ${c.description.slice(0, 300)}`),
      '',
      'For EACH clip, in the same order:',
      '- title: ENGLISH only (translate anything else; Latin letters only). 35–60 characters. Start with the hook: what makes this moment surprising, funny or insane.',
      '  Be specific to what happens (name the game if known). Curiosity, not lies. At most one emoji, at the end. No hashtags, no "#ad", no quotes, not all caps.',
      '  Good: "He Jumped the Bridge… The Cops Didn\'t 😳" · "This GTA Glitch Should Not Exist" · "1 HP Clutch Against the Whole Squad"',
      '- description: English, 1–2 short sentences about the moment, then "Follow for daily gaming clips!".',
      '- hashtags: 4–6 English hashtags, no spaces, include #shorts and #gaming, plus the game name if known.',
    ].join('\n');
    const r = await askJson<{ clips: Words[] }>(db, prompt, schema);
    const got = r.data.clips || [];
    clips.forEach((c, i) => {
      const w = got[i];
      if (!w) return;
      const t = stripAd(String(w.title || '')).replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\s+/g, ' ').trim();
      if (t.length >= 10) c.title = t.slice(0, 100);
      if (w.description?.trim()) c.description = w.description.trim().slice(0, 2000);
      const tags = (w.hashtags || []).map((h) => '#' + String(h).replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '').toLowerCase()).filter((h) => h.length > 2);
      if (tags.length) c.hashtags = Array.from(new Set(tags)).slice(0, 8);
    });
  } catch (e) {
    console.error('[nova-titles]', e);
  }
  return clips;
}
