// Pictures made by AI inside Nova Clipping: Cloudflare Workers AI (FLUX.2 klein), free every day up to a limit.
// The key is a file on the VM only; the browser only learns whether it is set and works.
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

const DIR = path.join(process.cwd(), 'data', 'youtube');
const FILE = path.join(DIR, 'cloudflare-ai.json');
const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
type Creds = { account: string; token: string; savedAt: string };

export async function imageCreds(): Promise<Creds | null> {
  try {
    const j = JSON.parse(await fs.readFile(FILE, 'utf8')) as Creds;
    return j.account && j.token ? j : null;
  } catch { return null; }
}
export async function removeCreds() { await fs.rm(FILE, { force: true }); }

/** Is the key accepted for this account? (Lists models: costs nothing.) */
export async function checkCreds(c: { account: string; token: string }): Promise<{ valid: boolean | null; reason?: string }> {
  try {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${c.account}/ai/models/search?search=flux-2-klein-4b`, { headers: { Authorization: `Bearer ${c.token}` }, cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (r.ok) return { valid: true };
    if ([400, 401, 403, 404].includes(r.status)) return { valid: false, reason: 'Cloudflare did not accept this. Check the Account ID, and that the token is a Workers AI token.' };
    return { valid: null, reason: `Cloudflare answered ${r.status}; try again later.` };
  } catch { return { valid: null, reason: 'Could not reach Cloudflare from the VM.' }; }
}
export async function saveCreds(account: string, token: string) {
  await fs.mkdir(DIR, { recursive: true });
  await fs.writeFile(FILE, JSON.stringify({ account, token, savedAt: new Date().toISOString() }), { mode: 0o600 });
  await fs.chmod(FILE, 0o600).catch(() => {});
}

/** Reference pictures must fit in 512x512. */
async function small(file: string): Promise<Buffer> {
  const out = path.join(os.tmpdir(), `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.jpg`);
  try {
    await new Promise<void>((ok, no) => {
      const p = spawn('ffmpeg', ['-y', '-v', 'error', '-i', file, '-vf', 'scale=504:504:force_original_aspect_ratio=decrease', '-frames:v', '1', '-q:v', '2', out]);
      p.on('error', no);
      p.on('close', (c) => (c === 0 ? ok() : no(new Error('Could not read the reference picture.'))));
    });
    return await fs.readFile(out);
  } finally { await fs.unlink(out).catch(() => {}); }
}

/** One portrait picture. `refs` = picture files the AI must follow (image 0, image 1…, up to 4). */
export async function makeImage(prompt: string, refs: string[] = []): Promise<{ data: Buffer; ext: 'png' | 'jpg' | 'webp' }> {
  const c = await imageCreds();
  if (!c) throw new Error('Add the Cloudflare key in Settings → AI first.');
  const form = new FormData();
  form.append('prompt', prompt);
  form.append('width', '768');
  form.append('height', '1344');
  for (let i = 0; i < Math.min(4, refs.length); i++) form.append(`input_image_${i}`, new Blob([new Uint8Array(await small(refs[i]))], { type: 'image/jpeg' }), `ref${i}.jpg`);
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${c.account}/ai/run/${MODEL}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}` }, body: form, signal: AbortSignal.timeout(180_000) });
  const j = (await r.json().catch(() => null)) as { result?: { image?: string }; image?: string; errors?: { message?: string }[] } | null;
  if (!r.ok) {
    const why = j?.errors?.[0]?.message || '';
    if (r.status === 429 || /neuron|allocation|limit/i.test(why)) throw new Error('Today’s free pictures are used up. It starts again at 5:30 AM India time.');
    if (r.status === 401 || r.status === 403) throw new Error('Cloudflare did not accept the key — save it again in Settings → AI.');
    throw new Error(`The picture AI answered ${r.status}${why ? `: ${why.slice(0, 200)}` : ''}`);
  }
  const data = Buffer.from(j?.result?.image || j?.image || '', 'base64');
  if (data.length < 5_000) throw new Error('The picture came back empty — try again.');
  const ext = data[0] === 0x89 ? 'png' : data.subarray(8, 12).toString() === 'WEBP' ? 'webp' : 'jpg';
  return { data, ext };
}
