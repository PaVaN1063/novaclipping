// Safety check before a clip can be posted: copyright / reused content and
// YouTube + Instagram community guidelines. Like the viral score, it gives a
// 0–100 score (higher = safer):
//   80+  pass     → can post (85+ viral clips go out by themselves)
//   50–79 warning → waits for you ("Post anyway" in the Studio)
//   <50  fail     → on hold, never posted
// The AI watches the clip when Gemini is free; when it is busy, Groq judges the
// title, description and what is said in the clip. The source is checked too:
// clips cut from someone else's YouTube video carry a copyright risk.
import { promises as fs } from 'fs';
import path from 'path';
import { deleteGeminiFile, uploadToGemini } from './ai';
import { askJson } from './llm';
import { accessToken } from './youtube';
import type { Db, LibraryClip, Safety, StudioJob } from './store';

const STUDIO_OUTPUT = process.env.STUDIO_OUTPUT || '/studio-output';

export const PASS_AT = 80;
export const WARN_AT = 50;

export function emptySafety(): Safety {
  return { status: 'pending', score: null, verdict: null, guidelines: null, copyright: null, reasons: [], source: 'unknown', sourceNote: null, by: null, checkedAt: null, tries: 0 };
}

export function verdictFor(score: number): 'pass' | 'warn' | 'fail' {
  return score >= PASS_AT ? 'pass' : score >= WARN_AT ? 'warn' : 'fail';
}

/** Can this clip be posted now? (watermark + safety) */
export function postable(c: LibraryClip): { ok: true } | { ok: false; reason: string; canOverride: boolean } {
  if (c.watermarked === false) return { ok: false, reason: 'This clip has no watermark.', canOverride: false };
  if (c.needsCharacter && c.layout !== 'done') return { ok: false, reason: 'Waiting for the character on top of this clip. It is posted once the character is on it (press Add character).', canOverride: false };
  if (c.overlay === 'pending') return { ok: false, reason: 'The campaign overlay is still being added.', canOverride: false };
  if (c.narration === 'pending' || c.narration === 'working') return { ok: false, reason: 'The AI narrator is still running.', canOverride: false };
  if (c.overlay === 'failed') return { ok: false, reason: 'The campaign overlay could not be added — the campaign would reject this clip.', canOverride: false };
  const s = c.safety;
  if (!s || s.status === 'pending' || s.status === 'checking') return { ok: false, reason: 'The safety check is still running.', canOverride: false };
  if (s.override && (s.status === 'done' || s.status === 'failed')) return { ok: true };
  if (s.status === 'failed') return { ok: false, reason: 'The safety check could not run yet (AI busy). It will try again.', canOverride: true };
  if (s.verdict === 'pass' || s.override) return { ok: true };
  if (s.verdict === 'warn') return { ok: false, reason: `Safety warning (${s.score}/100): ${s.reasons.slice(0, 2).join(' · ')}`, canOverride: true };
  return { ok: false, reason: `Safety check failed (${s.score}/100): ${s.reasons.slice(0, 2).join(' · ')}`, canOverride: true };
}

function videoId(url: string): string | null {
  const m = url.match(/(?:youtu\.be\/|v=|shorts\/|live\/|embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

/** Who owns the source video: you, someone else, or an upload. */
async function sourceCheck(db: Db, job: StudioJob | undefined): Promise<{ source: Safety['source']; note: string; cap: number }> {
  if (!job) return { source: 'unknown', note: 'Source unknown.', cap: 85 };
  if (job.permit) {
    const why: Record<string, string> = {
      own: 'It is the channel owner\'s own recording.',
      campaign: `It is official footage from the clipping campaign “${job.permit.label}”, which pays clippers to cut and post it. Reposting it is explicitly allowed.`,
      approved: `It is from “${job.permit.label}”, a creator who allows clipping and reposting of their videos.`,
      cc: `It is a Creative Commons (CC BY) video by “${job.permit.label}”, which allows reuse with credit.`,
    };
    return { source: 'permitted', note: why[job.permit.kind], cap: job.permit.kind === 'own' ? 100 : 95 };
  }
  // From your Google Drive "Others" folders (Movies, other creators): always checked by you first.
  if (job.drive && job.drive.owner === 'others') return { source: 'unknown', note: `Someone else's video from your Google Drive (${job.drive.path}). Check it before posting — reposting it can get copyright claims.`, cap: 60 };
  if (job.source.kind === 'file') return { source: 'upload', note: `Uploaded file “${job.source.fileName}”. Make sure it is your own recording.`, cap: 95 };
  const url = job.source.url;
  if (!/youtu\.?be/.test(url)) return { source: 'unknown', note: `Clipped from ${url}. Make sure you have the rights.`, cap: 70 };
  const id = videoId(url);
  try {
    const token = await accessToken();
    const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${id}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (r.ok) {
      const v = ((await r.json()) as { items?: { snippet?: { channelId?: string; channelTitle?: string } }[] }).items?.[0]?.snippet;
      if (v?.channelId && v.channelId === db.secrets.youtube.channelId) return { source: 'own', note: 'Clipped from your own YouTube video.', cap: 100 };
      if (v) return { source: 'other_youtube', note: `Clipped from “${v.channelTitle || 'another channel'}” — someone else's video. Reposting it can get copyright claims or count as reused content.`, cap: 60 };
    }
  } catch {}
  return { source: 'other_youtube', note: 'Clipped from a YouTube video that isn’t on your channel. Reposting it can get copyright claims or count as reused content.', cap: 60 };
}

/** What is said in the clip, from the clipping engine's transcript. */
export async function clipText(c: LibraryClip): Promise<string> {
  try {
    const dir = path.join(STUDIO_OUTPUT, c.studioJobId);
    const meta = (await fs.readdir(dir)).find((n) => n.endsWith('_metadata.json'));
    if (!meta) return '';
    const j = JSON.parse(await fs.readFile(path.join(dir, meta), 'utf8')) as {
      shorts?: { start?: number; end?: number }[];
      transcript?: { segments?: { start: number; end: number; text: string }[] };
    };
    const s = j.shorts?.[c.index];
    if (!s || s.start == null || s.end == null) return '';
    return (j.transcript?.segments || []).filter((x) => x.end > s.start! && x.start < s.end!).map((x) => x.text.trim()).join(' ').slice(0, 3000);
  } catch {
    return '';
  }
}

type AiSafety = { guidelines: number; copyright: number; reasons: string[] };
const schema = {
  type: 'OBJECT',
  properties: {
    guidelines: { type: 'INTEGER' },
    copyright: { type: 'INTEGER' },
    reasons: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['guidelines', 'copyright', 'reasons'],
};

function prompt(c: LibraryClip, spoken: string, sourceNote: string, watching: boolean) {
  return `You check short gaming clips before they are posted to YouTube Shorts and Instagram Reels.
${watching ? 'Watch the whole clip (picture, on-screen text and audio).' : 'You cannot see the clip; judge from the text below.'}

Title: ${c.title}
Description: ${c.description || '(none)'}
Hashtags: ${c.hashtags.join(' ') || '(none)'}
Spoken in the clip: ${spoken || '(not available)'}
Source: ${sourceNote}

Give two honest scores, 0–100, where 100 = completely safe:
- guidelines: YouTube and Instagram community guidelines — graphic violence or gore beyond normal video-game action, sexual content, hate or harassment, dangerous acts, self-harm, slurs or heavy profanity in the title, misleading/clickbait title that the clip doesn't deliver, spam. Normal video-game fighting is fine.
- copyright: risk of copyright claims or "reused content": copyrighted music playing (songs, not game sound effects), a movie/TV/other creator's footage, someone else's video clipped without changes, other channels' watermarks or logos visible. Gameplay that the poster recorded is fine.
- reasons: up to 4 short, specific points that explain anything risky (empty list if nothing).
Be strict about real risks but don't invent problems.`;
}

/** Check one clip. Returns the finished Safety. */
export async function checkClip(db: Db, c: LibraryClip): Promise<Safety> {
  if (c.song) return checkSongClip(db, c);
  if (c.episode) return checkEpisodeClip(db, c);
  const job = db.jobs.find((j) => j.id === c.jobId);
  const src = await sourceCheck(db, job);
  const spoken = await clipText(c);
  const tries = (c.safety?.tries || 0) + 1;

  let ai: AiSafety = { guidelines: 0, copyright: 0, reasons: [] };
  let by = '';
  const key = db.secrets.gemini.apiKey;
  let video: { uri: string; mimeType: string; name: string } | null = null;
  try {
    if (key && c.file) {
      try {
        const f = await uploadToGemini(key, c.file, `${c.title}.mp4`);
        video = { uri: f.uri, mimeType: f.mimeType || 'video/mp4', name: f.name };
      } catch {
        video = null; // Gemini busy: judge from text
      }
    }
    const res = await askJson<AiSafety>(db, prompt(c, spoken, src.note, !!video), schema, {
      video,
      groqPrompt: prompt(c, spoken, src.note, false),
    });
    ai = res.data;
    by = res.by + (video ? ' (watched the clip)' : ' (from text)');
  } finally {
    if (key && video) deleteGeminiFile(key, video.name);
  }

  const clamp = (n: unknown) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
  const guidelines = clamp(ai.guidelines);
  const copyright = Math.min(clamp(ai.copyright), src.cap);
  const score = Math.min(guidelines, copyright);
  const reasons = [
    ...(src.source === 'other_youtube' || src.source === 'unknown' ? [src.note] : []),
    ...(ai.reasons || []).map((r) => String(r).slice(0, 200)),
  ].slice(0, 5);
  return {
    status: 'done',
    score,
    verdict: verdictFor(score),
    guidelines,
    copyright,
    reasons,
    source: src.source,
    sourceNote: src.note,
    by,
    checkedAt: new Date().toISOString(),
    tries,
    override: c.safety?.override,
  };
}

// ---------- song clips ------------------------------------------------------------------------

type AiSongSafety = {
  song: string;
  guidelines: number;
  copyright: number;
  youtubeRisk: 'low' | 'medium' | 'high';
  youtubeEffect: string;
  instagramRisk: 'low' | 'medium' | 'high';
  instagramEffect: string;
  reasons: string[];
};
const songSchema = {
  type: 'OBJECT',
  properties: {
    song: { type: 'STRING' },
    guidelines: { type: 'INTEGER' },
    copyright: { type: 'INTEGER' },
    youtubeRisk: { type: 'STRING', enum: ['low', 'medium', 'high'] },
    youtubeEffect: { type: 'STRING' },
    instagramRisk: { type: 'STRING', enum: ['low', 'medium', 'high'] },
    instagramEffect: { type: 'STRING' },
    reasons: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['song', 'guidelines', 'copyright', 'youtubeRisk', 'youtubeEffect', 'instagramRisk', 'instagramEffect', 'reasons'],
};

/**
 * A lyric clip plays a real film or album song, so the question is not "is it copyrighted" (it is)
 * but what posting it would do: a Content ID claim (ads money to the label), the Short blocked in
 * some countries or everywhere, or on Instagram the audio muted or the Reel taken down.
 */
async function checkSongClip(db: Db, c: LibraryClip): Promise<Safety> {
  const song = (db.songs || []).find((s) => s.id === c.song!.songId);
  const tries = (c.safety?.tries || 0) + 1;
  const about = [
    `Song (as Nova heard it): ${song?.title || song?.name || 'unknown'}${song?.movie ? ` from ${song.movie}` : ''}; file name “${song?.name || ''}”; language ${song?.languageName || song?.language || 'unknown'}.`,
    `Clip title: ${c.title}`,
    `Description: ${c.description || '(none)'}`,
    `Hashtags: ${c.hashtags.join(' ') || '(none)'}`,
  ].join('\n');
  const ask = (watching: boolean) => `You check a lyric video Short before it is posted. It plays a real song from a film or album with its lyrics on screen, over the song's own music video, by a channel that does not own the song.
${watching ? 'Watch and listen to the whole clip.' : 'You cannot see the clip; judge from the text below.'}

${about}

Return:
- song: the song you recognise (name, film/album, music label if you know it), or "not sure".
- guidelines: 0–100 (100 = safe) for YouTube / Instagram community guidelines (violence, sexual content, hate, misleading title, spam).
- copyright: 0–100 (100 = no copyright risk). A label's song with its official video is high risk; be honest.
- youtubeRisk and youtubeEffect: what posting this Short on YouTube most likely does, in one plain sentence. Big Indian labels (T-Series, Aditya Music, Saregama, Lahari, Sony Music, Mango Music, Zee Music, Think Music…) use Content ID: usually a claim (the ads money goes to the label, the Short stays up), sometimes blocked in some countries or worldwide; repeated full-song uploads can bring a copyright strike. high = likely blocked or a strike, medium = claim likely, low = unlikely to be claimed.
- instagramRisk and instagramEffect: the same for an Instagram Reel (Rights Manager: the audio can be muted, the Reel's reach limited, or the Reel taken down; short lyric clips of film songs are very common on Reels).
- reasons: up to 4 short points behind the scores.
Be realistic: don't invent problems, don't hide real ones.`;

  const key = db.secrets.gemini.apiKey;
  let video: { uri: string; mimeType: string; name: string } | null = null;
  let ai = {} as AiSongSafety;
  let by = '';
  try {
    if (key && c.file) {
      try {
        const f = await uploadToGemini(key, c.file, `${c.title}.mp4`);
        video = { uri: f.uri, mimeType: f.mimeType || 'video/mp4', name: f.name };
      } catch {
        video = null;
      }
    }
    const res = await askJson<AiSongSafety>(db, ask(!!video), songSchema, { video, groqPrompt: ask(false) });
    ai = res.data;
    by = res.by + (video ? ' (watched the clip)' : ' (from text)');
  } finally {
    if (key && video) deleteGeminiFile(key, video.name);
  }
  const clamp = (n: unknown) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
  const risk = (r: unknown): 'low' | 'medium' | 'high' => (r === 'low' || r === 'medium' || r === 'high' ? r : 'medium');
  const guidelines = clamp(ai.guidelines);
  const copyright = clamp(ai.copyright);
  const score = Math.min(guidelines, copyright);
  return {
    status: 'done',
    score,
    verdict: verdictFor(score),
    guidelines,
    copyright,
    reasons: (ai.reasons || []).map((r) => String(r).slice(0, 200)).slice(0, 4),
    source: 'unknown',
    sourceNote: 'A film or album song from its own music video — the label owns it.',
    by,
    checkedAt: new Date().toISOString(),
    tries,
    override: c.safety?.override,
    platforms: {
      youtube: { risk: risk(ai.youtubeRisk), effect: String(ai.youtubeEffect || '').slice(0, 240) },
      instagram: { risk: risk(ai.instagramRisk), effect: String(ai.instagramEffect || '').slice(0, 240) },
    },
    heard: ai.song && !/not sure/i.test(ai.song) ? String(ai.song).slice(0, 120) : null,
  };
}

// ---------- Clean Cuts episode parts (Instagram only) -----------------------------------------

type AiEpisodeSafety = { owner: string; guidelines: number; copyright: number; instagramRisk: 'low' | 'medium' | 'high'; instagramEffect: string; reasons: string[] };
const episodeSchema = {
  type: 'OBJECT',
  properties: {
    owner: { type: 'STRING' },
    guidelines: { type: 'INTEGER' },
    copyright: { type: 'INTEGER' },
    instagramRisk: { type: 'STRING', enum: ['low', 'medium', 'high'] },
    instagramEffect: { type: 'STRING' },
    reasons: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['owner', 'guidelines', 'copyright', 'instagramRisk', 'instagramEffect', 'reasons'],
};

/** A part of a TV / cartoon episode posted as an Instagram Reel: what Rights Manager would likely do. */
async function checkEpisodeClip(db: Db, c: LibraryClip): Promise<Safety> {
  const show = db.shows?.find((s) => s.id === c.episode!.showId)?.name || 'unknown show';
  const ep = db.episodes?.find((e) => e.id === c.episode!.episodeId);
  const tries = (c.safety?.tries || 0) + 1;
  const ask = (watching: boolean) => `You check a Reel before it is posted on Instagram (only Instagram). It is part ${c.episode!.part} of ${c.episode!.of} of an episode of “${show}” (${ep?.name || 'episode'}), shown whole with black bars, posted by a fan account that does not own the show.
${watching ? 'Watch and listen to the clip.' : 'You cannot see the clip; judge from the text below.'}
Title: ${c.title}
Description: ${c.description || '(none)'}
Hashtags: ${c.hashtags.join(' ') || '(none)'}

Return:
- owner: who owns the show (studio / network) if you know it, else "not sure".
- guidelines: 0–100 (100 = safe) for Instagram community guidelines (violence, sexual content, hate, misleading title, spam).
- copyright: 0–100 (100 = no copyright risk).
- instagramRisk and instagramEffect: what Instagram (Rights Manager) most likely does to this Reel, in one plain sentence: nothing (low), the audio muted or the reach limited / a warning (medium), or the Reel taken down / the account warned (high). Big studios register their shows with Rights Manager; say so when it applies.
- reasons: up to 4 short points behind the scores.
Be realistic and honest.`;
  const key = db.secrets.gemini.apiKey;
  let video: { uri: string; mimeType: string; name: string } | null = null;
  let ai = {} as AiEpisodeSafety;
  let by = '';
  try {
    if (key && c.file) {
      try {
        const f = await uploadToGemini(key, c.file, `${c.title}.mp4`);
        video = { uri: f.uri, mimeType: f.mimeType || 'video/mp4', name: f.name };
      } catch {
        video = null;
      }
    }
    const res = await askJson<AiEpisodeSafety>(db, ask(!!video), episodeSchema, { video, groqPrompt: ask(false), timeoutMs: 600_000 });
    ai = res.data;
    by = res.by + (video ? ' (watched the clip)' : ' (from text)');
  } finally {
    if (key && video) deleteGeminiFile(key, video.name);
  }
  const clamp = (n: unknown) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
  const risk = (r: unknown): 'low' | 'medium' | 'high' => (r === 'low' || r === 'medium' || r === 'high' ? r : 'medium');
  const guidelines = clamp(ai.guidelines);
  const copyright = clamp(ai.copyright);
  const score = Math.min(guidelines, copyright);
  return {
    status: 'done',
    score,
    verdict: verdictFor(score),
    guidelines,
    copyright,
    reasons: (ai.reasons || []).map((r) => String(r).slice(0, 200)).slice(0, 4),
    source: 'unknown',
    sourceNote: `An episode of “${show}”.`,
    by,
    checkedAt: new Date().toISOString(),
    tries,
    override: c.safety?.override,
    platforms: { instagram: { risk: risk(ai.instagramRisk), effect: String(ai.instagramEffect || '').slice(0, 240) } },
    heard: ai.owner && !/not sure/i.test(ai.owner) ? `Owner: ${String(ai.owner).slice(0, 100)}` : null,
  };
}
