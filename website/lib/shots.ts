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
import { DIRECTED, type AiShot } from './leo-stories';
import { askJson } from './llm';
import { getScript, listScripts, match, NARRATOR, queueBuild, replaceStory } from './scripts';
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

/** The AI likes to copy the text of a place we have a picture of into a story that happens somewhere else. */
const placeWords = (s: string) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !['the', 'and', 'luxury', 'glass', 'big', 'grand', 'main', 'entrance', 'building'].includes(w));
function wrongPlace(x: { placeName?: string; place: string }, all: Character[]): boolean {
  const bg = all.find((c) => c.group === 'background' && c.look.trim().toLowerCase() === x.place.trim().toLowerCase());
  if (!bg || !x.placeName) return false;
  const name = placeWords(bg.name);
  return !placeWords(x.placeName).some((w) => name.includes(w));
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
/** Split a script into shots (replaces the old shots and their clips). */
export async function makeShots(scriptId: string, directed?: AiShot[], ask = ''): Promise<ShotList> {
  const s = await getScript(scriptId);
  if (!s) throw new Error('That script is gone.');
  const everything = await listCharacters();
  const everyone = everything.filter((c) => c.group !== 'background');
  // only the people of this story: a scene must not bring in somebody you did not approve
  const chars = !directed && s.cast.length > 1 ? everyone.filter((c) => s.cast.includes(c.id)) : everyone;
  const places = everything.filter((c) => c.group === 'background' && c.look).map((c) => `- ${c.name}: ${c.look}`).join('\n');
  const db = await readDb();
  const prompt = `You are the director of a 3D animated short film for YouTube Shorts. Turn this script into exactly ${SHOT_COUNT} shots. Each shot becomes ONE AI video clip of at most 8 seconds.

Someone watching with the sound OFF must still understand the story from the pictures: who is who, who is rude, and the surprise at the end.

Title: ${s.title}
Story: ${s.logline}
Script:
${s.lines.map((l) => `${l.who === NARRATOR ? 'Narrator' : l.name} (${l.emotion || 'natural'}): ${l.text}`).join('\n')}

Characters you may use (exact names; nobody else has a name, a face or a line, others are only a crowd in the background):
${chars.map((c) => `- ${c.name}: ${c.role}`).join('\n')}

Rules:
- Story order: 1 = the hook, showing the place and the hero; 2–3 = the conflict; 4 = THE REVEAL, big and visible (the staff bows, a private jet or black car arrives, a card, a photo or a magazine cover shows who he is); 5 = a close-up of the shocked faces of the people who laughed at him (mouths open, something drops from their hands) while someone says who he is; 6 = the hero's calm, kind exit while everybody stares or claps.
- The hero NEVER says himself that he is rich or the owner: another person or a thing shows it. In shots 2 and 3 other people in the place laugh or stare too, so the reveal happens in front of everyone.
- title: 2–5 words.
- place: the full setting with time of day and light. The clips are made separately, so when shots happen in the same place write the place with EXACTLY the same words every time.${places ? ` The place must be where the TITLE and STORY say it happens. We already have pictures of the places below: only if the story really happens in one of them, copy its text (after the name) exactly. Otherwise write the story's own place and ignore this list:\n${places}` : ''}
- placeName: 2–4 words for that place, the same for the same place. Use at most 2 different places in the story.
- characters: the 1–3 people visible in the shot.
- Everybody who does something in the action must be in characters. No writing, signs, screens with text or logos: AI video can't draw letters.
- action: what we SEE, one or two clear physical actions that fit in 8 seconds (walks up, dangles keys, drops them, hurries past, signs a tablet), with facial expressions and where people stand. No thoughts, no backstory.
- camera: one simple shot (wide shot, medium shot, close-up) and at most one movement.
- dialogue: 0–2 short lines, at most 16 words in total per shot. Shorten the script's lines. Only visible characters speak. There is NO narrator: show it instead of telling it.
- Mix shot sizes and use at least two close-ups of faces. Family friendly, no real brands.`;
  const old = ask ? await readShots(scriptId) : null;
  const wish = ask && old ? `\n\nThis is the plan the creator saw:\n${old.shots.map((x, i) => `${i + 1}. ${x.title} | ${x.place} | ${x.action} | ${x.camera}`).join('\n')}\nThe creator wants this change: ${ask}\nMake that change and keep everything else.` : '';
  const plan = async (note = '') => (await askJson<{ shots: AiShot[] }>(db, prompt + wish + note, schema, { prefer: 'groq', timeoutMs: 90_000 })).data;
  let data = directed ? { shots: directed } : await plan();
  if (!directed && data.shots?.some((x) => wrongPlace({ placeName: x.placeName, place: text(x.place, 300) }, everything))) {
    data = await plan(`\n\nYour last answer used the text of a place from the list although this story happens somewhere else. Describe the real place of this story (${s.logline}) in your own words.`);
    // still wrong: name the place plainly rather than draw the wrong building
    for (const x of data.shots || []) if (wrongPlace({ placeName: x.placeName, place: text(x.place, 300) }, everything)) x.place = `${text(x.placeName, 36)}, the real setting of this story, daytime, warm cinematic light`;
  }
  const shots: Shot[] = (data.shots || []).slice(0, 8).map((x) => {
    const lines: ShotLine[] = (x.dialogue || []).slice(0, 3).map((l) => {
      const who = match(text(l.speaker, 40), chars);
      return { who, name: chars.find((c) => c.id === who)?.name || text(l.speaker, 40), emotion: text(l.emotion, 20).toLowerCase(), text: text(l.text, 200) };
    }).filter((l) => l.text && l.who !== NARRATOR);
    const who = Array.from(new Set([...(x.characters || []).map((n) => match(text(n, 40), chars)), ...lines.map((l) => l.who)])).filter((id) => id && id !== NARRATOR).slice(0, 3);
    const base = { title: text(x.title, 60), placeName: text(x.placeName, 36), place: text(x.place, 300), action: text(x.action, 500), camera: text(x.camera, 160), who, lines };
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

/** Make the shots in the background (the page polls). `ask` = a change you typed; `after` runs when they are ready. */
export function startShots(scriptId: string, ask = '', after?: () => Promise<unknown>): boolean {
  if (busy().has(scriptId)) return false;
  busy().add(scriptId);
  delete errors()[scriptId];
  void makeShots(scriptId, undefined, ask)
    .then(() => after?.())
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

/** The hand-directed stories go on their scripts once (never over clips you already added). */
async function applyDirected() {
  const flag = path.join(ROOT, 'directed.json');
  const done = JSON.parse(await fs.readFile(flag, 'utf8').catch(() => '[]')) as string[];
  for (const d of DIRECTED) {
    if (done.includes(d.id) || busy().has(d.id) || !(await getScript(d.id))) continue;
    if (!(await readShots(d.id))?.shots.some((x) => x.clip)) {
      await replaceStory(d.id, { title: d.title, logline: d.logline, lines: d.shots.flatMap((x) => x.dialogue) });
      await makeShots(d.id, d.shots);
    }
    done.push(d.id);
    await fs.mkdir(ROOT, { recursive: true });
    await fs.writeFile(flag, JSON.stringify(done));
  }
}

const tried = new Map<string, number>();
/**
 * Engine tick. New scripts get their shots by themselves. After 6 PM India time today's story is finished with
 * what it has (at least half of the clips), so there is a video to approve every day even if a shot is missing.
 */
export async function runShotsIfDue() {
  const now = Date.now();
  await listScripts(); // adds the sample script on a new install
  await applyDirected();
  const scripts = await listScripts();
  for (const s of scripts) {
    if (s.hold || now - Date.parse(s.createdAt) > 24 * 3600_000 || busy().size) continue;
    if (await readShots(s.id)) continue;
    if (now - (tried.get(s.id) || 0) < 30 * 60_000) continue;
    tried.set(s.id, now);
    startShots(s.id);
    break;
  }
  // Stories planned with the wrong place (before this was checked): plan them again, one at a time, if no clip was added.
  if (!busy().size) {
    const all = await listCharacters();
    for (const s of scripts) {
      if (s.hold || now - (tried.get(s.id) || 0) < 3 * 3600_000 || DIRECTED.some((d) => d.id === s.id)) continue;
      const l = await readShots(s.id);
      if (!l || l.shots.some((x) => x.clip) || !l.shots.some((x) => wrongPlace(x, all))) continue;
      tried.set(s.id, now);
      startShots(s.id);
      break;
    }
  }
  const ist = new Date(now + 5.5 * 3600_000);
  if (ist.getUTCHours() < 18) return;
  const today = ist.toISOString().slice(0, 10);
  const mine = scripts.filter((s) => s.day === today && !s.hold);
  if (mine.some((s) => s.build && s.build.state !== 'failed')) return; // today already has a video
  for (const s of mine) {
    if (s.build) continue;
    const l = await readShots(s.id);
    if (l && l.shots.filter((x) => x.clip).length >= minClips(l.shots.length)) { await requestVideo(s.id); return; }
  }
}
