// Gallery → Voices: the voice recordings for voice cloning (your friend's voice for every female character
// and for the Nova narrator). Kept on the VM only (storage/clips/voices/), never in the browser or on Drive.
// The cloning step (later) reads the recording marked "use for cloning" for each voice.
import { promises as fs } from 'fs';
import path from 'path';
import { newId, STORAGE_DIR } from './store';

export type VoiceKind = 'female' | 'male';
export type VoiceClip = { id: string; name: string; voice: VoiceKind; file: string; size: number; at: string; use: boolean };

const ROOT = path.join(STORAGE_DIR, 'voices');
const INDEX = path.join(ROOT, 'index.json');
export const MAX_VOICE = 60 * 1024 * 1024;
const EXT: Record<string, string> = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/opus': 'opus',
  'audio/webm': 'webm', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'video/mp4': 'mp4', 'video/quicktime': 'mov',
};
export const VOICE_MIME: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm', flac: 'audio/flac', mp4: 'video/mp4', mov: 'video/quicktime' };
const safe = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, '');

async function readAll(): Promise<VoiceClip[]> {
  const j = JSON.parse(await fs.readFile(INDEX, 'utf8').catch(() => '[]')) as VoiceClip[];
  return Array.isArray(j) ? j : [];
}
async function writeAll(list: VoiceClip[]) {
  await fs.mkdir(ROOT, { recursive: true });
  const tmp = `${INDEX}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(list, null, 1));
  await fs.rename(tmp, INDEX);
}

export async function listVoices(): Promise<VoiceClip[]> {
  return (await readAll()).sort((a, b) => b.at.localeCompare(a.at));
}

/** One 2 MB piece of a recording (base64). The last piece finishes the file. */
export async function saveVoiceChunk(uid: string, index: number, b64: string, mime: string, name: string, voice: string, last: boolean): Promise<VoiceClip | null> {
  if (!/^[A-Za-z0-9]{6,40}$/.test(uid)) throw new Error('Bad upload.');
  const ext = EXT[mime.toLowerCase()];
  if (!ext) throw new Error('Use an audio file (MP3, WAV, M4A, AAC, OGG, FLAC) or a phone video (MP4, MOV).');
  if (voice !== 'female' && voice !== 'male') throw new Error('Pick the female or the male voice.');
  const tmpDir = path.join(ROOT, 'tmp');
  await fs.mkdir(tmpDir, { recursive: true });
  const part = path.join(tmpDir, `${uid}.part`);
  const buf = Buffer.from(b64, 'base64');
  if (index === 0) await fs.writeFile(part, buf); else await fs.appendFile(part, buf);
  const size = (await fs.stat(part).catch(() => null))?.size || 0;
  if (size > MAX_VOICE) { await fs.unlink(part).catch(() => {}); throw new Error(`That recording is over ${MAX_VOICE / 1024 / 1024} MB.`); }
  if (!last) return null;
  if (size < 5_000) { await fs.unlink(part).catch(() => {}); throw new Error('That recording is too short.'); }
  const id = newId();
  const file = `${id}.${ext}`;
  await fs.rename(part, path.join(ROOT, file));
  const list = await readAll();
  const first = !list.some((v) => v.voice === voice && v.use);
  const clip: VoiceClip = { id, name: name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'recording', voice, file, size, at: new Date().toISOString(), use: first };
  await writeAll([clip, ...list]);
  return clip;
}

/** Mark the recording to clone for its voice (one per voice). */
export async function useVoice(id: string) {
  const list = await readAll();
  const v = list.find((x) => x.id === id);
  if (!v) throw new Error('That recording is gone.');
  for (const x of list) if (x.voice === v.voice) x.use = x.id === id;
  await writeAll(list);
}

export async function deleteVoice(id: string) {
  const list = await readAll();
  const v = list.find((x) => x.id === id);
  if (!v) return;
  await fs.unlink(path.join(ROOT, safe(v.file))).catch(() => {});
  const rest = list.filter((x) => x.id !== id);
  if (v.use) { const next = rest.find((x) => x.voice === v.voice); if (next) next.use = true; }
  await writeAll(rest);
}

export async function voiceFile(id: string): Promise<{ file: string; ext: string } | null> {
  const v = (await readAll()).find((x) => x.id === id);
  return v ? { file: path.join(ROOT, safe(v.file)), ext: v.file.split('.').pop() || '' } : null;
}
