// Google Drive through a service account (a robot Google account). You share
// only the "Nova Clipping" folder with its email, so it sees nothing else.
// Nova lists, downloads, moves files and creates folders here. The only thing it ever
// deletes is a song file in Songs / Raw, once its lyric clips are made (to save Drive space).
import { createSign } from 'crypto';
import { createWriteStream } from 'fs';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { readDb } from './store';

const API = 'https://www.googleapis.com/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const SCOPE = 'https://www.googleapis.com/auth/drive';

export type SaKey = { clientEmail: string; privateKey: string; projectId: string | null };
type G = { __driveToken?: { email: string; token: string; exp: number } };
const g = globalThis as unknown as G;

const b64u = (v: string | Buffer) => Buffer.from(v).toString('base64url');

/** Read the .json key file Google gives you. */
export function parseKey(text: string): SaKey {
  let j: { type?: string; client_email?: string; private_key?: string; project_id?: string };
  try { j = JSON.parse(text); } catch { throw new Error('That isn’t the .json key file (paste the whole file).'); }
  if (j.type !== 'service_account' || !j.client_email || !j.private_key?.includes('PRIVATE KEY')) throw new Error('That isn’t a service account key file.');
  if (!/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(j.client_email)) throw new Error('The key file’s email looks wrong.');
  return { clientEmail: j.client_email, privateKey: j.private_key, projectId: j.project_id || null };
}

async function tokenFor(k: SaKey): Promise<string> {
  if (g.__driveToken && g.__driveToken.email === k.clientEmail && g.__driveToken.exp > Date.now() + 60_000) return g.__driveToken.token;
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ iss: k.clientEmail, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(k.privateKey).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }),
    signal: AbortSignal.timeout(20000),
  });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!r.ok || !j.access_token) throw new Error(`Google refused the key: ${j.error_description || j.error || r.status}`);
  g.__driveToken = { email: k.clientEmail, token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return j.access_token;
}

async function savedKey(): Promise<SaKey> {
  const s = (await readDb()).secrets.drive;
  if (!s.clientEmail || !s.privateKey) throw new Error('Google Drive is not connected (Settings → Google Drive).');
  return { clientEmail: s.clientEmail, privateKey: s.privateKey, projectId: s.projectId };
}

async function call<T>(path: string, init: RequestInit = {}, key?: SaKey): Promise<T> {
  const token = await tokenFor(key || (await savedKey()));
  const r = await fetch(`${API}/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) }, signal: AbortSignal.timeout(30000) });
  if (r.status === 401) g.__driveToken = undefined;
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
    if (r.status === 403 && /has not been used|disabled/i.test(j.error?.message || '')) throw new Error('Turn on the Google Drive API in your Google Cloud project (APIs & Services → Library → Google Drive API → Enable).');
    throw new Error(`Google Drive said ${r.status}${j.error?.message ? `: ${j.error.message}` : ''}`);
  }
  return r.json() as Promise<T>;
}

export type DriveItem = { id: string; name: string; mimeType: string; size?: string; createdTime?: string; videoMediaMetadata?: { durationMillis?: string } };
const FIELDS = 'nextPageToken,files(id,name,mimeType,size,createdTime,videoMediaMetadata(durationMillis))';
const q = (s: string) => encodeURIComponent(s);
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/** Everything directly inside a folder (not in the trash). */
export async function children(folderId: string, key?: SaKey): Promise<DriveItem[]> {
  const out: DriveItem[] = [];
  let page = '';
  do {
    const j = await call<{ files: DriveItem[]; nextPageToken?: string }>(
      `files?q=${q(`'${esc(folderId)}' in parents and trashed = false`)}&fields=${q(FIELDS)}&pageSize=200&orderBy=createdTime&supportsAllDrives=true&includeItemsFromAllDrives=true${page ? `&pageToken=${page}` : ''}`,
      {}, key,
    );
    out.push(...j.files);
    page = j.nextPageToken || '';
  } while (page && out.length < 2000);
  return out;
}

export const isFolder = (f: DriveItem) => f.mimeType === FOLDER;
export const isVideo = (f: DriveItem) => f.mimeType.startsWith('video/') || /\.(mp4|mkv|mov|webm|m4v|avi)$/i.test(f.name);

/** The shared "Nova Clipping" folder. */
export async function findRoot(key?: SaKey): Promise<DriveItem | null> {
  const j = await call<{ files: DriveItem[] }>(
    `files?q=${q(`name = 'Nova Clipping' and mimeType = '${FOLDER}' and trashed = false`)}&fields=${q(FIELDS)}&pageSize=10&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    {}, key,
  );
  return j.files[0] || null;
}

export async function makeFolder(name: string, parent: string): Promise<DriveItem> {
  return call<DriveItem>('files?supportsAllDrives=true&fields=id,name,mimeType', { method: 'POST', body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }) });
}

/** Move a file from one folder to another (nothing else about it changes). */
export async function moveFile(fileId: string, from: string, to: string) {
  await call(`files/${encodeURIComponent(fileId)}?addParents=${q(to)}&removeParents=${q(from)}&supportsAllDrives=true&fields=id`, { method: 'PATCH', body: '{}' });
}

/** Download a file to disk; returns the bytes written. */
export async function download(fileId: string, dest: string, onBytes?: (n: number) => void): Promise<number> {
  const token = await tokenFor(await savedKey());
  const r = await fetch(`${API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok || !r.body) {
    const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(`Download from Drive failed (${r.status})${j.error?.message ? `: ${j.error.message}` : ''}`);
  }
  let n = 0;
  const counter = new Transform({ transform(c: Buffer, _e, cb) { n += c.length; onBytes?.(n); cb(null, c); } });
  await pipeline(Readable.fromWeb(r.body as import('stream/web').ReadableStream), counter, createWriteStream(dest));
  return n;
}

/** Delete a file for good (no trash). Only works when the robot account may delete it (owner, or a shared drive manager). */
export async function deleteFile(fileId: string) {
  const token = await tokenFor(await savedKey());
  const r = await fetch(`${API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) });
  if (r.status === 404) return; // already gone
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(`Drive did not delete it (${r.status})${j.error?.message ? `: ${j.error.message}` : ''}`);
  }
}

/** Check a key works and can see the folder (used when saving it). */
export async function testKey(k: SaKey): Promise<{ root: DriveItem | null }> {
  g.__driveToken = undefined;
  await tokenFor(k);
  return { root: await findRoot(k) };
}
