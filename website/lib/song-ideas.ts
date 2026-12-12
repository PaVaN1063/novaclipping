// Songs page: every morning Nova suggests songs you are allowed to clip.
//
// Only two kinds of songs are suggested:
//   • Creative Commons (CC BY) videos on YouTube — the uploader marked them as free to reuse
//     with credit (YouTube's own "Creative Commons" licence filter).
//   • NoCopyrightSounds (NCS) releases — free for creators with the NCS credit line.
// Big music labels (T-Series, Aditya Music, Saregama, Sony …), re-uploads of film songs,
// jukeboxes, instrumentals and karaoke are skipped. Each suggestion has the YouTube link and
// the credit line Nova puts in the clip descriptions. You download the song yourself, add it
// on the Songs page (or to Drive Songs / Raw), and Nova clips it.
//
// A licence on YouTube is what the uploader says; Nova filters the obvious fakes, but it can
// never promise a song won't be claimed. AI: Groq first (keeps the Gemini quota for clipping).
import { askJson } from './llm';
import { accessToken } from './youtube';
import { defaultSongIdeasCfg, newId, readDb, updateDb, type SongIdea, type SongIdeasCfg } from './store';

type G = { __songIdeasRunning?: boolean };
const g = globalThis as unknown as G;
const KEEP = 120; // suggestions kept (new + got + dismissed)
const RETRY_AFTER = 2 * 3_600_000; // a failed daily run tries again after 2 hours
const DAILY_HOUR = 7; // India time

const istDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
const istHour = (d = new Date()) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(d));

/** Labels and big production houses whose songs are claimed (also when someone re-uploads them). */
const BIG_LABELS = /t-?series|aditya\s*music|saregama|sony\s*music|zee\s*music|lahari|tips\s*(music|official|industries)|mango\s*music|speed\s*records|times\s*music|venus|eros\s*now|junglee|yrf|yash\s*raj|universal\s*music|warner|emi\b|think\s*music|madhura|divo|shemaroo|white\s*hill|geet\s*mp3|desi\s*music\s*factory|vevo|atlantic\s*records|columbia|interscope|republic\s*records|island\s*records|capitol|rca\s*records|def\s*jam|aditya\s*movies|mass\s*audios|lyca|sun\s*tv|sun\s*music|star\s*maa|etv|gemini\s*tv|maa\s*music|bhushan\s*kumar/i;
/** Not usable for lyric clips. */
const NOT_A_SONG = /jukebox|mashup|non[\s-]?stop|full\s*album|\b\d+\s*hours?\b|instrumental|karaoke|\bbgm\b|ringtone|whatsapp\s*status|8d\s*audio|slowed|reverb(ed)?\b|lofi\s*mix|remix\s*compilation|cover\s*compilation|piano\s*version|guitar\s*lesson|tutorial|reaction|review|trailer|teaser|scene/i;
const NCS = /nocopyrightsounds/i;

/** Searches per language (two are used each day, taking turns). */
function queriesFor(code: string, name: string): { q: string; cc: boolean }[] {
  switch (code) {
    case 'en': return [{ q: 'NoCopyrightSounds vocals', cc: false }, { q: 'pop song official audio', cc: true }, { q: 'acoustic song lyrics', cc: true }, { q: 'indie love song', cc: true }, { q: 'edm vocal song', cc: true }];
    case 'te': return [{ q: 'telugu song', cc: true }, { q: 'telugu independent song', cc: true }, { q: 'telugu folk song', cc: true }, { q: 'telugu love song', cc: true }];
    case 'hi': return [{ q: 'hindi song', cc: true }, { q: 'hindi indie song', cc: true }, { q: 'hindi love song', cc: true }, { q: 'hindi rap song', cc: true }];
    default: return [{ q: `${name} song`, cc: true }, { q: `${name} independent song`, cc: true }, { q: `${name} love song`, cc: true }];
  }
}

/** Common language names → YouTube language codes (for "add a language"). */
export const LANGUAGE_CODES: Record<string, string> = {
  english: 'en', telugu: 'te', hindi: 'hi', tamil: 'ta', kannada: 'kn', malayalam: 'ml', marathi: 'mr', bengali: 'bn', bangla: 'bn',
  punjabi: 'pa', gujarati: 'gu', odia: 'or', urdu: 'ur', bhojpuri: 'bho', spanish: 'es', korean: 'ko', japanese: 'ja', arabic: 'ar',
  french: 'fr', german: 'de', portuguese: 'pt', indonesian: 'id', turkish: 'tr', russian: 'ru', italian: 'it', nepali: 'ne', sinhala: 'si',
};

async function yt<T>(path: string, token: string): Promise<T> {
  const r = await fetch(`https://www.googleapis.com/youtube/v3/${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(j.error?.message || `YouTube said ${r.status}`);
  }
  return r.json() as Promise<T>;
}

const seconds = (iso?: string) => {
  const m = iso?.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return m ? Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0) : null;
};

type Video = {
  id: string;
  snippet?: { title?: string; channelTitle?: string; description?: string; defaultAudioLanguage?: string };
  statistics?: { viewCount?: string };
  contentDetails?: { duration?: string };
  status?: { license?: string; embeddable?: boolean };
};
type Cand = { v: Video; code: string; name: string; licence: 'cc-by' | 'ncs' };

export function ideasCfg(cfg?: SongIdeasCfg | null): SongIdeasCfg {
  const d = defaultSongIdeasCfg();
  return { ...d, ...(cfg || {}), languages: cfg?.languages?.length ? cfg.languages : d.languages };
}

/** Find new suggestions now (the daily run, or the "Find more" button). Returns how many were added. */
export async function findSongIdeas(): Promise<{ added: number }> {
  if (g.__songIdeasRunning) throw new Error('Nova is already looking for songs — give it a minute.');
  g.__songIdeasRunning = true;
  try {
    const db = await readDb();
    const cfg = ideasCfg(db.songIdeasCfg);
    if (!db.secrets.youtube.refreshToken) throw new Error('Connect YouTube in Settings — Nova searches YouTube for songs you may reuse.');
    const token = await accessToken();
    const seen = new Set((db.songIdeas || []).map((x) => x.videoId));
    const turn = Math.floor(Date.now() / 86_400_000); // which searches today

    // 1. Search: 2 searches per language (each costs 100 of the 10,000 daily YouTube units).
    const found = new Map<string, { code: string; name: string; cc: boolean }>();
    for (const lang of cfg.languages) {
      const qs = queriesFor(lang.code, lang.name);
      for (const k of [0, 1]) {
        const { q, cc } = qs[(turn * 2 + k) % qs.length];
        const extra = `&videoCategoryId=10&relevanceLanguage=${encodeURIComponent(lang.code)}${cc ? '&videoLicense=creativeCommon' : ''}`;
        const j = await yt<{ items?: { id?: { videoId?: string } }[] }>(`search?part=id&type=video&maxResults=20&order=relevance&q=${encodeURIComponent(q)}${extra}`, token).catch(() => ({ items: [] }));
        for (const it of j.items || []) {
          const id = it.id?.videoId;
          if (id && !seen.has(id) && !found.has(id)) found.set(id, { code: lang.code, name: lang.name, cc });
        }
      }
    }
    if (!found.size) throw new Error('YouTube found no new free-to-use songs this time.');

    // 2. Details + filters: licence really CC (or an NCS upload), not a big label, a real song of normal length.
    const ids = Array.from(found.keys());
    const cands: Cand[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      const j = await yt<{ items?: Video[] }>(`videos?part=snippet,statistics,contentDetails,status&id=${ids.slice(i, i + 50).join(',')}`, token);
      for (const v of j.items || []) {
        const f = found.get(v.id)!;
        const ch = v.snippet?.channelTitle || '';
        const title = v.snippet?.title || '';
        const secs = seconds(v.contentDetails?.duration);
        const licence = v.status?.license === 'creativeCommon' ? 'cc-by' : NCS.test(ch) ? 'ncs' : null;
        if (!licence) continue;
        if (BIG_LABELS.test(ch) || BIG_LABELS.test(title) || BIG_LABELS.test((v.snippet?.description || '').slice(0, 600))) continue;
        if (NOT_A_SONG.test(title)) continue;
        if (!secs || secs < 90 || secs > 12 * 60) continue;
        cands.push({ v, code: f.code, name: f.name, licence });
      }
    }
    if (!cands.length) throw new Error('Every song YouTube found was a big label, a re-upload or not a real song — Nova will try other searches tomorrow.');

    // 3. The AI picks the best ones (only from this list, so no made-up links).
    const want = Math.max(1, Math.min(20, cfg.perDay));
    const list = cands.slice(0, 80).map((c, i) => ({
      i, language: c.name, licence: c.licence === 'ncs' ? 'NoCopyrightSounds' : 'Creative Commons BY', title: c.v.snippet?.title || '', channel: c.v.snippet?.channelTitle || '',
      views: Number(c.v.statistics?.viewCount || 0), minutes: Math.round((seconds(c.v.contentDetails?.duration) || 0) / 6) / 10,
      about: (c.v.snippet?.description || '').replace(/\s+/g, ' ').slice(0, 220),
    }));
    const prompt = [
      `You pick songs a short-video page can turn into 30–60 second lyric clips for Instagram Reels and YouTube Shorts. Pick up to ${want} songs from the list, spread across these languages: ${cfg.languages.map((l) => l.name).join(', ')}.`,
      'Every song in the list is marked as free to reuse (Creative Commons or NoCopyrightSounds) — but some uploads are FAKE: a channel re-uploading a famous film song or a big label\'s song and marking it Creative Commons. NEVER pick those. Signs: a film/movie name, a star actor, "from the movie", "full video song", a label name, a channel that is clearly a fan/re-upload page.',
      'Pick only real songs WITH SINGING (lyrics), from the artist\'s own channel or NCS, catchy enough for a lyric edit. Prefer more views and a clear hook. Skip instrumentals, speeches, podcasts, devotional chanting loops, kids rhymes.',
      'For each pick give: i (the number in the list), song (the song name only), artist (the singer/artist), why (one short sentence: why it works as a lyric clip).',
      `Answer JSON: {"picks": [{"i": number, "song": "...", "artist": "...", "why": "..."}]}.`,
      `List:\n${JSON.stringify(list)}`,
    ].join('\n\n');
    const schema = { type: 'OBJECT', properties: { picks: { type: 'ARRAY', items: { type: 'OBJECT', properties: { i: { type: 'NUMBER' }, song: { type: 'STRING' }, artist: { type: 'STRING' }, why: { type: 'STRING' } }, required: ['i', 'song', 'artist', 'why'] } } }, required: ['picks'] };
    const r = await askJson<{ picks: { i: number; song: string; artist: string; why: string }[] }>(db, prompt, schema, { prefer: 'groq' });

    const day = istDay();
    const now = new Date().toISOString();
    const used = new Set<number>();
    const ideas: SongIdea[] = [];
    for (const p of r.data.picks || []) {
      const c = cands[Number(p.i)];
      if (!c || used.has(Number(p.i))) continue;
      used.add(Number(p.i));
      const url = `https://www.youtube.com/watch?v=${c.v.id}`;
      const song = (p.song || c.v.snippet?.title || 'Song').replace(/\s+/g, ' ').trim().slice(0, 120);
      const artist = (p.artist || c.v.snippet?.channelTitle || 'the artist').replace(/\s+/g, ' ').trim().slice(0, 80);
      ideas.push({
        id: newId(), videoId: c.v.id, url, title: (c.v.snippet?.title || song).slice(0, 160), song, artist, channel: c.v.snippet?.channelTitle || '',
        language: c.code, languageName: c.name, licence: c.licence,
        licenceLabel: c.licence === 'ncs' ? 'NCS — free with credit' : 'Creative Commons (CC BY) — free with credit',
        credit: c.licence === 'ncs'
          ? `🎵 Song: ${song} — ${artist} | Music provided by NoCopyrightSounds | ${url}`
          : `🎵 Song: "${song}" by ${artist} — licensed under Creative Commons Attribution (CC BY) | ${url}`,
        why: (p.why || '').slice(0, 200), views: Number(c.v.statistics?.viewCount || 0) || null, duration: seconds(c.v.contentDetails?.duration),
        day, createdAt: now, status: 'new',
      });
      if (ideas.length >= want) break;
    }
    if (!ideas.length) throw new Error('The AI found nothing safe enough in today\'s results — try again later.');
    await updateDb((d) => {
      const c = ideasCfg(d.songIdeasCfg);
      d.songIdeas = [...ideas, ...(d.songIdeas || [])].slice(0, KEEP);
      d.songIdeasCfg = { ...c, lastDay: day, lastRunAt: now, lastError: null, lastBy: r.by };
    });
    return { added: ideas.length };
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    await updateDb((d) => { d.songIdeasCfg = { ...ideasCfg(d.songIdeasCfg), lastRunAt: new Date().toISOString(), lastError: msg }; });
    throw e;
  } finally {
    g.__songIdeasRunning = false;
  }
}

/** Worker tick: once a day after 7 AM India time (a failed run tries again 2 hours later). */
export async function runSongIdeasIfDue() {
  const db = await readDb();
  if (!db.secrets.youtube.refreshToken || db.pauses?.songs) return;
  const cfg = ideasCfg(db.songIdeasCfg);
  if (cfg.lastDay === istDay() || istHour() < DAILY_HOUR) return;
  if (cfg.lastRunAt && Date.now() - Date.parse(cfg.lastRunAt) < RETRY_AFTER) return;
  await findSongIdeas().catch((e) => console.error('[nova-song-ideas]', e instanceof Error ? e.message : e));
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();

/** The credit line for a song you got from a suggestion (matched by its name), or null. */
export function creditFor(ideas: SongIdea[] | undefined, ...names: (string | null | undefined)[]): string | null {
  const hay = names.filter(Boolean).map((n) => norm(n!)).join(' | ');
  if (!hay) return null;
  const hit = (ideas || []).filter((x) => x.status !== 'dismissed').find((x) => {
    const s = norm(x.song);
    return (s.length >= 3 && hay.includes(s)) || hay.includes(norm(x.videoId));
  });
  return hit?.credit || null;
}
