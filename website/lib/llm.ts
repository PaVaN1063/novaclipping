// Text AI for the website side (safety checks, content ideas): Gemini first,
// Groq when Gemini is busy or missing. Every call has a time limit, and a busy
// service is skipped instead of failing. Keys stay on the VM.
import { promises as fs } from 'fs';
import path from 'path';
import type { Db } from './store';

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const GROQ = 'https://api.groq.com/openai/v1';
const GEMINI_MODELS = ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite'];
const GROQ_PREFS = [/gpt-oss-120b/, /llama-3\.3-70b/, /llama-4-maverick/, /kimi-k2/, /qwen3-32b/, /gpt-oss-20b/];

export async function groqKey(): Promise<string | null> {
  try {
    const k = (await fs.readFile(path.join(process.cwd(), 'data', 'youtube', 'groq-key.txt'), 'utf8')).trim();
    return k || null;
  } catch {
    return null;
  }
}

let groqModels: { at: number; list: string[] } | null = null;
async function groqModelList(key: string): Promise<string[]> {
  if (groqModels && Date.now() - groqModels.at < 6 * 3600_000) return groqModels.list;
  let ids: string[] = [];
  try {
    const r = await fetch(`${GROQ}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
    if (r.ok) ids = (((await r.json()) as { data?: { id: string }[] }).data || []).map((m) => m.id);
  } catch {}
  const out: string[] = [];
  for (const re of GROQ_PREFS) for (const id of ids) if (re.test(id) && !out.includes(id)) out.push(id);
  groqModels = { at: Date.now(), list: out.length ? out.slice(0, 3) : ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile'] };
  return groqModels.list;
}

function parseJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new Error('The AI did not answer with JSON.');
  }
}

type Part = { text: string } | { file_data: { mime_type: string; file_uri: string } };

// A model that was busy, slow or retired is skipped for a while, so the next question does not wait for it again.
const resting = new Map<string, number>();
const rest = (model: string, minutes: number) => { resting.set(model, Date.now() + minutes * 60_000); };
const awake = (models: string[]) => { const up = models.filter((m) => (resting.get(m) || 0) < Date.now()); return up.length ? up : models; };

/** One JSON answer. `video` (a Gemini file) is only used by Gemini; Groq gets the text alone. */
export async function askJson<T>(db: Db, prompt: string, schema: object, opts: { video?: { uri: string; mimeType: string } | null; groqPrompt?: string; timeoutMs?: number; prefer?: 'groq' } = {}): Promise<{ data: T; by: string }> {
  // prefer: 'groq' = ask Groq first (keeps work off the Gemini free quota the clipping needs), Gemini only if Groq fails
  if (opts.prefer === 'groq' && !opts.video) {
    const first = await askJson<T>({ ...db, secrets: { ...db.secrets, gemini: { ...db.secrets.gemini, apiKey: '' } } } as Db, prompt, schema, { ...opts, prefer: undefined }).catch(() => null);
    if (first) return first;
  }
  const errors: string[] = [];
  const key = db.secrets.gemini.apiKey;
  if (key) {
    const own = db.secrets.gemini.model?.trim();
    const models = own ? [own, ...GEMINI_MODELS.filter((m) => m !== own)] : GEMINI_MODELS;
    for (const model of awake(models)) {
      try {
        const parts: Part[] = opts.video ? [{ file_data: { mime_type: opts.video.mimeType, file_uri: opts.video.uri } }, { text: prompt }] : [{ text: prompt }];
        const r = await fetch(`${GEMINI}/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.4 } }),
          signal: AbortSignal.timeout(opts.timeoutMs || 120_000),
        });
        if (!r.ok) {
          errors.push(`Gemini ${model}: ${r.status}`);
          if (r.status === 404 || r.status === 429 || r.status >= 500) rest(model, r.status === 404 ? 360 : 4);
          continue; // busy (503/429), retired (404) …: next model
        }
        const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
        if (!text) { errors.push(`Gemini ${model}: empty`); continue; }
        return { data: parseJson(text) as T, by: `Gemini ${model}` };
      } catch (e) {
        errors.push(`Gemini ${model}: ${e instanceof Error ? e.message : String(e)}`);
        if (e instanceof Error && e.name === 'TimeoutError') rest(model, 4);
      }
    }
  }
  const gk = await groqKey();
  if (gk) {
    for (const model of await groqModelList(gk)) {
      try {
        const r = await fetch(`${GROQ}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${gk}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            temperature: 0.4,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: `Answer with one JSON object only, matching this JSON schema (types in UPPERCASE are JSON types): ${JSON.stringify(schema)}` },
              { role: 'user', content: opts.groqPrompt || prompt },
            ],
          }),
          signal: AbortSignal.timeout(120_000),
        });
        if (!r.ok) { errors.push(`Groq ${model}: ${r.status}`); continue; }
        const j = (await r.json()) as { choices?: { message?: { content?: string } }[] };
        const text = j.choices?.[0]?.message?.content || '';
        if (!text) { errors.push(`Groq ${model}: empty`); continue; }
        return { data: parseJson(text) as T, by: `Groq ${model}` };
      } catch (e) {
        errors.push(`Groq ${model}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  throw new Error(errors.length ? `All AI services are busy (${errors.slice(-3).join('; ')})` : 'No AI key: add Gemini or Groq in Settings.');
}
