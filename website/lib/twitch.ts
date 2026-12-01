// Twitch (Helix API) with an app token: your own free Twitch developer app's
// Client ID + Secret, saved on the VM in Settings. Used by Nova AI to find the
// most-watched stream recordings for your games. Twitch never asks the VM to
// prove it isn't a bot, so these videos download without cookies.
import { readDb } from './store';

type G = { __twitchToken?: { key: string; token: string; exp: number } };
const g = globalThis as unknown as G;

export async function twitchConfigured() {
  const t = (await readDb()).secrets.twitch;
  return !!(t.clientId && t.clientSecret);
}

async function appToken(clientId: string, secret: string): Promise<string> {
  const key = `${clientId}:${secret.slice(-6)}`;
  if (g.__twitchToken && g.__twitchToken.key === key && g.__twitchToken.exp > Date.now() + 60_000) return g.__twitchToken.token;
  const r = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: secret, grant_type: 'client_credentials' }),
    signal: AbortSignal.timeout(15000),
  });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; message?: string };
  if (!r.ok || !j.access_token) throw new Error(`Twitch refused the keys: ${j.message || r.status}`);
  g.__twitchToken = { key, token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return j.access_token;
}

/** Check a Client ID + Secret pair (used when saving them). */
export async function testTwitch(clientId: string, secret: string) {
  g.__twitchToken = undefined;
  await appToken(clientId, secret);
}

export async function helix<T>(path: string): Promise<T> {
  const t = (await readDb()).secrets.twitch;
  if (!t.clientId || !t.clientSecret) throw new Error('Twitch is not connected (Settings → Twitch).');
  const token = await appToken(t.clientId, t.clientSecret);
  const r = await fetch(`https://api.twitch.tv/helix/${path}`, {
    headers: { 'Client-Id': t.clientId, Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20000),
  });
  if (r.status === 401) g.__twitchToken = undefined;
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { message?: string };
    throw new Error(`Twitch said ${r.status}${j.message ? `: ${j.message}` : ''}`);
  }
  return r.json() as Promise<T>;
}

/** "3h2m15s" → seconds */
export function twitchSeconds(d: string | undefined): number | null {
  const m = d?.match(/(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/);
  if (!m) return null;
  const s = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  return s || null;
}

export type TwitchVideo = {
  id: string; user_id: string; user_name: string; title: string; created_at: string; published_at: string;
  url: string; thumbnail_url: string; view_count: number; duration: string; type: string;
};

/** Twitch's game id for a name (e.g. "Grand Theft Auto VI"), or null. */
export async function gameId(name: string): Promise<{ id: string; name: string } | null> {
  const exact = await helix<{ data: { id: string; name: string }[] }>(`games?name=${encodeURIComponent(name)}`).catch(() => ({ data: [] }));
  if (exact.data[0]) return exact.data[0];
  const s = await helix<{ data: { id: string; name: string }[] }>(`search/categories?first=5&query=${encodeURIComponent(name)}`).catch(() => ({ data: [] }));
  return s.data[0] || null;
}

/** The most-watched stream recordings of the week for a game. */
export async function topVods(game: string, first = 12): Promise<TwitchVideo[]> {
  const j = await helix<{ data: TwitchVideo[] }>(`videos?game_id=${game}&type=archive&sort=views&period=week&first=${first}`);
  return j.data || [];
}
