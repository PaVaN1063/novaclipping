// Scripts → Shots: turns a script into a real story you can SEE.
//
// The AI splits the script into 6 shots of up to 8 seconds: where it happens, who is in it, what they do, the
// camera and the words they say. Every shot has a ready prompt for Google Flow (free credits / the Google AI plan;
// Flow has no connection the website could use, so you paste the prompt there and drop the finished clip on the shot).
// When every shot has its clip the video is put together by story-build.ts and waits for approval in Studio.
// Stored on the VM only: storage/clips/scripts/shots/<script id>/ (shots.json + the clips).
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { listCharacters, type Character } from './characters';
import { askJson } from './llm';
import { getScript, listScripts, match, NARRATOR, queueBuild } from './scripts';
import { newId, readDb, STORAGE_DIR } from './store';

export const SHOT_COUNT = 6;
export type ShotLine = { who: string; name: string; emotion: string; text: string };
export type ShotClip = { file: string; size: number; seconds: number; audio: boolean; at: string };
export type Shot = { id: string; title: string; placeName?: string; place: string; action: string; camera: string; who: string[]; lines: ShotLine[]; prompt: string; clip: ShotClip | null };
export type ShotList = { madeAt: string; sound: 'clip' | 'nova'; shots: Shot[] };

const ROOT = path.join(STORAGE_DIR, 'scripts', 'shots');
const MAX_CLIP = 150 * 1024 * 1024;
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '');
const dirOf = (scriptId: string) => path.join(ROOT, safe(scriptId) || 'x');
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

type G = { __novaShotsBusy?: Set<string>; __novaShotsError?: Record<string, string>; __novaShotsLock?: Promise<unknown> };
const g = globalThis as unknown as G;
const busy = () => (g.__novaShotsBusy ??= new Set<string>());
const errors = () => (g.__novaShotsError ??= {});

/** Changes run one after another, so two clips uploaded together can't overwrite each other. */
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const next = (g.__novaShotsLock ?? Promise.resolve()).then(fn, fn);
  g.__novaShotsLock = next.catch(() => {});
  return next;
}

export async function readShots(scriptId: string): Promise<ShotList | null> {
  const raw = await fs.readFile(path.join(dirOf(scriptId), 'shots.json'), 'utf8').catch(() => null);
  if (!raw) return null;
  const j = JSON.parse(raw) as ShotList;
  return Array.isArray(j.shots) ? j : null;
}
async function writeShots(scriptId: string, l: ShotList) {
  const dir = dirOf(scriptId);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `shots.json.${process.pid}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(l, null, 1));
  await fs.rename(tmp, path.join(dir, 'shots.json'));
}
export const clipPath = (scriptId: string, file: string) => path.join(dirOf(scriptId), path.basename(file));
export const shotState = (scriptId: string) => ({ making: busy().has(scriptId), error: errors()[scriptId] || null });
/** How many clips a video needs at least (the other shots then show the character picture). */
export const minClips = (n: number) => Math.ceil(n / 2);

const STYLE = 'High-quality 3D animated movie style, soft cinematic lighting, expressive faces, natural smooth movement, vertical 9:16.';
function promptFor(s: Omit<Shot, 'prompt' | 'clip' | 'id'>, chars: Character[]): string {
  const cast = s.who.map((id) => chars.find((c) => c.id === id)).filter(Boolean) as Character[];
  const talk = s.lines.map((l) => `${l.name} (${l.emotion || 'natural'}) says: "${l.text}"`).join(' Then ');
  return [
    STYLE,
    `Place (exactly like the attached background picture): ${s.place}`,
    cast.length ? `Characters (keep them exactly like the attached reference pictures): ${cast.map((c) => `${c.name}: ${c.look || c.role}`).join('. ')}.` : '',
    `Action: ${s.action}`,
    `Camera: ${s.camera}`,
    talk ? `Dialogue in English, lips match the words: ${talk}` : 'No dialogue, only natural background sound.',
    'No subtitles, no text on screen, no logos, no music.',
  ].filter(Boolean).join('\n');
}

const schema = {
  type: 'OBJECT',
  properties: {
    shots: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' }, placeName: { type: 'STRING' }, place: { type: 'STRING' }, characters: { type: 'ARRAY', items: { type: 'STRING' } },
          action: { type: 'STRING' }, camera: { type: 'STRING' },
          dialogue: { type: 'ARRAY', items: { type: 'OBJECT', properties: { speaker: { type: 'STRING' }, emotion: { type: 'STRING' }, text: { type: 'STRING' } }, required: ['speaker', 'emotion', 'text'] } },
        },
        required: ['title', 'place', 'characters', 'action', 'camera', 'dialogue'],
      },
    },
  },
  required: ['shots'],
};
type AiShot = { title: string; placeName?: string; place: string; characters: string[]; action: string; camera: string; dialogue: { speaker: string; emotion: string; text: string }[] };

// "The Keys", directed by hand: the first test episode.
const GRANDVIEW = 'Outside a tall luxury glass apartment building at golden sunset, wide stone steps, big glass doors with warm light inside, small trees on both sides.';
const THE_KEYS: AiShot[] = [
  { title: 'Leo arrives', place: GRANDVIEW, characters: ['Leo', 'Victoria Hale', 'Brad Sterling'], camera: 'Wide shot, slow push in',
    action: 'Leo walks up the steps in his plain black t-shirt with his hands in his pockets. Victoria and Brad stand arm in arm by the glass doors. Victoria notices him, raises an eyebrow and looks him up and down.',
    dialogue: [{ speaker: 'Victoria Hale', emotion: 'smug', text: 'Leo? Wow… you haven’t changed at all.' }] },
  { title: 'The keys', place: GRANDVIEW, characters: ['Brad Sterling', 'Victoria Hale'], camera: 'Medium close-up on Brad, keys in front',
    action: 'Brad holds up a shiny set of apartment keys and dangles them right in front of the camera with a cocky grin, his other arm around Victoria, who smiles proudly.',
    dialogue: [{ speaker: 'Brad Sterling', emotion: 'smug', text: 'We just got an apartment here. Fifth floor.' }] },
  { title: 'Leo stays calm', place: GRANDVIEW, characters: ['Leo', 'Brad Sterling'], camera: 'Close-up of Leo over Brad’s shoulder',
    action: 'Brad laughs and points at Leo’s simple t-shirt. Leo is not hurt at all: he looks at the building, then back at Brad, with a small calm smile.',
    dialogue: [{ speaker: 'Brad Sterling', emotion: 'mocking', text: 'You here for a delivery?' }, { speaker: 'Leo', emotion: 'calm', text: 'Something like that.' }] },
  { title: 'The manager runs out', place: GRANDVIEW, characters: ['Mr. Hayes', 'Leo'], camera: 'Medium shot, camera follows Mr. Hayes',
    action: 'The glass doors open. Mr. Hayes hurries out with a tablet, walks straight past Victoria and Brad without looking at them, stops in front of Leo and bows his head with great respect.',
    dialogue: [{ speaker: 'Mr. Hayes', emotion: 'respectful', text: 'Welcome back, Mr. Leo! Your penthouse is ready, sir.' }] },
  { title: 'He owns it all', place: GRANDVIEW, characters: ['Victoria Hale', 'Brad Sterling', 'Mr. Hayes'], camera: 'Close-up on Victoria and Brad’s shocked faces',
    action: 'Victoria’s mouth falls open and her eyes go wide. Brad freezes, and the keys slowly slip out of his fingers and drop to the ground. Mr. Hayes stands beside them, smiling politely.',
    dialogue: [{ speaker: 'Victoria Hale', emotion: 'shocked', text: 'His… penthouse?' }, { speaker: 'Mr. Hayes', emotion: 'polite', text: 'Mr. Leo owns the whole building, ma’am.' }] },
  { title: 'Enjoy the fifth floor', place: GRANDVIEW, characters: ['Leo', 'Brad Sterling', 'Victoria Hale'], camera: 'Medium shot on Leo, then he walks away from the camera',
    action: 'Leo picks up the keys, gently puts them back in Brad’s hand and smiles kindly. Then he turns and walks through the glass doors into the warm light while Victoria and Brad stand frozen.',
    dialogue: [{ speaker: 'Leo', emotion: 'calm', text: 'Enjoy the fifth floor.' }] },
];

/** Split a script into shots (replaces the old shots and their clips). */
export async function makeShots(scriptId: string): Promise<ShotList> {
  const s = await getScript(scriptId);
  if (!s) throw new Error('That script is gone.');
  const chars = (await listCharacters()).filter((c) => c.group !== 'background');
  const db = await readDb();
  const prompt = `You are the director of a 3D animated short film for YouTube Shorts. Turn this script into exactly ${SHOT_COUNT} shots. Each shot becomes ONE AI video clip of at most 8 seconds.

Someone watching with the sound OFF must still understand the story from the pictures: who is who, who is rude, and the surprise at the end.

Title: ${s.title}
Story: ${s.logline}
Script:
${s.lines.map((l) => `${l.who === NARRATOR ? 'Narrator' : l.name} (${l.emotion || 'natural'}): ${l.text}`).join('\n')}

Characters you may use (exact names):
${chars.map((c) => `- ${c.name}: ${c.role}`).join('\n')}

Rules:
- Story order: 1 = the hook, showing the place and the hero; 2–3 = the conflict; 4 = the hero stays calm or something changes; 5 = the reveal; 6 = the shocked faces and the hero's calm exit.
- title: 2–5 words.
- place: the full setting with time of day and light. The clips are made separately, so when shots happen in the same place write the place with EXACTLY the same words every time.
- placeName: 2–4 words for that place, the same for the same place. Use at most 2 different places in the story.
- characters: the 1–3 people visible in the shot.
- action: what we SEE, one or two clear physical actions that fit in 8 seconds (walks up, dangles keys, drops them, hurries past, signs a tablet), with facial expressions and where people stand. No thoughts, no backstory.
- camera: one simple shot (wide shot, medium shot, close-up) and at most one movement.
- dialogue: 0–2 short lines, at most 16 words in total per shot. Shorten the script's lines. Only visible characters speak. There is NO narrator: show it instead of telling it.
- Mix shot sizes and use at least two close-ups of faces. Family friendly, no real brands.`;
  const byHand = scriptId === 'the-keys' && !(await readShots(scriptId))?.shots.some((x) => x.placeName);
  const data = byHand ? { shots: THE_KEYS } : (await askJson<{ shots: AiShot[] }>(db, prompt, schema, { prefer: 'groq', timeoutMs: 90_000 })).data;
  const shots: Shot[] = (data.shots || []).slice(0, 8).map((x) => {
    const lines: ShotLine[] = (x.dialogue || []).slice(0, 3).map((l) => {
      const who = match(text(l.speaker, 40), chars);
      return { who, name: chars.find((c) => c.id === who)?.name || text(l.speaker, 40), emotion: text(l.emotion, 20).toLowerCase(), text: text(l.text, 200) };
    }).filter((l) => l.text && l.who !== NARRATOR);
    const who = Array.from(new Set([...(x.characters || []).map((n) => match(text(n, 40), chars)), ...lines.map((l) => l.who)])).filter((id) => id && id !== NARRATOR).slice(0, 3);
    const base = { title: text(x.title, 60), placeName: text(x.placeName, 36) || (byHand ? 'Grandview Residences' : ''), place: text(x.place, 300), action: text(x.action, 500), camera: text(x.camera, 160), who, lines };
    return { id: newId(), ...base, prompt: promptFor(base, chars), clip: null };
  }).filter((x) => x.action);
  if (shots.length < 4) throw new Error('The AI made too few shots — try again.');
  return locked(async () => {
    const old = await readShots(scriptId);
    const list: ShotList = { madeAt: new Date().toISOString(), sound: old?.sound || 'clip', shots };
    await writeShots(scriptId, list);
    for (const o of old?.shots || []) if (o.clip) await fs.unlink(clipPath(scriptId, o.clip.file)).catch(() => {});
    return list;
  });
}

/** Make the shots in the background (the page polls). */
export function startShots(scriptId: string): boolean {
  if (busy().has(scriptId)) return false;
  busy().add(scriptId);
  delete errors()[scriptId];
  void makeShots(scriptId)
    .catch((e) => { errors()[scriptId] = e instanceof Error ? e.message : String(e); })
    .finally(() => { busy().delete(scriptId); });
  return true;
}

function probe(file: string): Promise<{ seconds: number; video: boolean; audio: boolean }> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file]);
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error('That file is not a video I can read.'));
      const j = JSON.parse(out || '{}') as { format?: { duration?: string }; streams?: { codec_type?: string }[] };
      const kinds = (j.streams || []).map((x) => x.codec_type);
      resolve({ seconds: Number(j.format?.duration) || 0, video: kinds.includes('video'), audio: kinds.includes('audio') });
    });
  });
}

/** One 2 MB piece of a clip (base64). The last piece checks the video and puts it on the shot. Returns true when all shots have a clip. */
export async function saveClipChunk(scriptId: string, shotId: string, uid: string, index: number, b64: string, last: boolean): Promise<boolean> {
  if (!/^[A-Za-z0-9]{6,40}$/.test(uid)) throw new Error('Bad upload.');
  const l = await readShots(scriptId);
  if (!l?.shots.some((x) => x.id === shotId)) throw new Error('That shot is gone — reload the page.');
  const part = path.join(dirOf(scriptId), `${uid}.part`);
  const buf = Buffer.from(b64, 'base64');
  if (index === 0) await fs.writeFile(part, buf); else await fs.appendFile(part, buf);
  if (((await fs.stat(part)).size) > MAX_CLIP) { await fs.unlink(part).catch(() => {}); throw new Error('That clip is over 150 MB.'); }
  if (!last) return false;
  const drop = async (m: string) => { await fs.unlink(part).catch(() => {}); throw new Error(m); };
  const info = await probe(part).catch(() => null);
  if (!info?.video) return drop('That file is not a video I can read. Download the clip from Flow as MP4.');
  if (info.seconds < 1 || info.seconds > 30) return drop('A shot must be 1–30 seconds long.');
  return locked(async () => {
    const cur = await readShots(scriptId);
    const shot = cur?.shots.find((x) => x.id === shotId);
    if (!cur || !shot) return drop('That shot is gone — reload the page.');
    const file = `${safe(shotId)}-${Date.now().toString(36)}.mp4`;
    await fs.rename(part, clipPath(scriptId, file));
    if (shot.clip) await fs.unlink(clipPath(scriptId, shot.clip.file)).catch(() => {});
    shot.clip = { file, size: (await fs.stat(clipPath(scriptId, file))).size, seconds: Math.round(info.seconds * 10) / 10, audio: info.audio, at: new Date().toISOString() };
    await writeShots(scriptId, cur);
    return cur.shots.every((x) => x.clip);
  });
}

export async function removeClip(scriptId: string, shotId: string) {
  await locked(async () => {
    const l = await readShots(scriptId);
    const shot = l?.shots.find((x) => x.id === shotId);
    if (!l || !shot?.clip) return;
    await fs.unlink(clipPath(scriptId, shot.clip.file)).catch(() => {});
    shot.clip = null;
    await writeShots(scriptId, l);
  });
}

export async function setSound(scriptId: string, sound: unknown) {
  if (sound !== 'clip' && sound !== 'nova') throw new Error('Pick a sound.');
  await locked(async () => {
    const l = await readShots(scriptId);
    if (l) await writeShots(scriptId, { ...l, sound });
  });
}

export async function deleteShots(scriptId: string) {
  await fs.rm(dirOf(scriptId), { recursive: true, force: true }).catch(() => {});
}

/** Build the video: at least half of the shots need a clip; the rest show the character picture. */
export async function requestVideo(scriptId: string) {
  const l = await readShots(scriptId);
  if (!l) throw new Error('Make the shots first.');
  const have = l.shots.filter((x) => x.clip).length;
  const need = minClips(l.shots.length);
  if (have < need) throw new Error(`Add at least ${need} clips first (${have} so far) — without them it would only be still pictures.`);
  await queueBuild(scriptId);
}

const tried = new Map<string, number>();
/**
 * Engine tick. New scripts get their shots by themselves. After 6 PM India time today's story is finished with
 * what it has (at least half of the clips), so there is a video to approve every day even if a shot is missing.
 */
export async function runShotsIfDue() {
  const now = Date.now();
  const scripts = await listScripts();
  // "The Keys" shots made before backgrounds existed are made again once (only when no clip was added yet)
  const keys = await readShots('the-keys');
  if (keys && !busy().size && !keys.shots.some((x) => x.placeName || x.clip)) startShots('the-keys');
  for (const s of scripts) {
    if (now - Date.parse(s.createdAt) > 24 * 3600_000 || busy().size) continue;
    if (await readShots(s.id)) continue;
    if (now - (tried.get(s.id) || 0) < 30 * 60_000) continue;
    tried.set(s.id, now);
    startShots(s.id);
    break;
  }
  const ist = new Date(now + 5.5 * 3600_000);
  if (ist.getUTCHours() < 18) return;
  const today = ist.toISOString().slice(0, 10);
  const mine = scripts.filter((s) => s.day === today);
  if (mine.some((s) => s.build && s.build.state !== 'failed')) return; // today already has a video
  for (const s of mine) {
    if (s.build) continue;
    const l = await readShots(s.id);
    if (l && l.shots.filter((x) => x.clip).length >= minClips(l.shots.length)) { await requestVideo(s.id); return; }
  }
}
