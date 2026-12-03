// Instagram: connect with an access token, then publish Reels. Instagram
// downloads the video from a signed link to this site.
// Two kinds of token work:
//  - Instagram login (graph.instagram.com, "IGAA…"), renewed before 60 days;
//  - Unified login system-user token (graph.facebook.com, "EAA…"), which the
//    Meta dashboard now gives new apps; it does not expire.
import { publicBase, signedMediaUrl } from './media';
import { finalText, type Publisher } from './publishing';
import { readDb, updateDb, type Db } from './store';
import { coverUrlFor } from './thumbs';

const GRAPH = 'https://graph.instagram.com';
const FB_GRAPH = 'https://graph.facebook.com';
export const hostOf = (db: Db) => (db.secrets.instagram.host === 'fb' ? FB_GRAPH : GRAPH);
export const IG_V = process.env.IG_API_VERSION || 'v26.0';
const V = IG_V;
const DAY = 86_400_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function igError(r: Response) {
  try {
    const j = (await r.json()) as { error?: { message?: string; error_user_msg?: string } };
    return j.error?.error_user_msg || j.error?.message || `Instagram error ${r.status}`;
  } catch {
    return `Instagram error ${r.status}`;
  }
}

export function isInstagramConnected(db: Db) {
  return db.connections.instagram.connected && !!db.secrets.instagram.token && !!publicBase(db);
}

// Check the token, find the account, and save it.
export async function connectWithToken(raw: string) {
  const token = raw.trim();
  const now = Date.now();
  let userId: string | undefined;
  let username: string | undefined;
  let accountType: string | undefined;
  let host: 'ig' | 'fb' = 'ig';
  let firstError = '';

  // 1) Instagram login token
  const r = await fetch(`${GRAPH}/${V}/me?fields=user_id,username,account_type&access_token=${encodeURIComponent(token)}`);
  if (r.ok) {
    const me = (await r.json()) as { id?: string; user_id?: string; username?: string; account_type?: string };
    userId = me.user_id || me.id;
    username = me.username;
    accountType = me.account_type;
  } else {
    firstError = await igError(r);
    // 2) Unified login (system-user) token: find the Instagram account given to it
    const a = await fetch(`${FB_GRAPH}/${V}/me/assigned_instagram_accounts?fields=id,username&access_token=${encodeURIComponent(token)}`);
    if (!a.ok) throw new Error(`${firstError} / ${await igError(a)}`);
    const j = (await a.json()) as { data?: { id?: string; username?: string }[] };
    const acct = (j.data || []).find((x) => x.id);
    if (!acct?.id) throw new Error('This token has no Instagram account. In Meta, add your Instagram account to the app and generate the token again.');
    userId = acct.id;
    username = acct.username;
    if (!username) {
      const u = await fetch(`${FB_GRAPH}/${V}/${acct.id}?fields=username&access_token=${encodeURIComponent(token)}`);
      if (u.ok) username = ((await u.json()) as { username?: string }).username;
    }
    host = 'fb';
  }
  if (!userId) throw new Error('Instagram did not return the account ID.');

  await updateDb((d) => {
    d.secrets.instagram = { token, userId: userId!, savedAt: now, expiresAt: host === 'fb' ? null : now + 60 * DAY, host };
    d.connections.instagram = { connected: true, account: username ? `@${username}` : userId!, updatedAt: new Date().toISOString() };
  });
  return { username, accountType };
}

export async function disconnectInstagram() {
  await updateDb((d) => {
    d.secrets.instagram = { token: null, userId: null, savedAt: null, expiresAt: null, host: undefined };
    d.connections.instagram = { connected: false, account: null, updatedAt: new Date().toISOString() };
  });
}

// Long-lived tokens last about 60 days; refresh well before that (Instagram only allows it once a token is a day old).
export async function freshToken(db: Db) {
  const s = db.secrets.instagram;
  if (!s.token) throw new Error('Instagram is not connected.');
  if (s.host === 'fb') return s.token; // system-user token: does not expire
  const now = Date.now();
  const age = now - (s.savedAt || now);
  const left = (s.expiresAt || now) - now;
  if (age > DAY && left < 20 * DAY) {
    const r = await fetch(`${GRAPH}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(s.token)}`);
    if (r.ok) {
      const j = (await r.json()) as { access_token?: string; expires_in?: number };
      if (j.access_token) {
        await updateDb((d) => {
          d.secrets.instagram.token = j.access_token!;
          d.secrets.instagram.savedAt = now;
          d.secrets.instagram.expiresAt = now + (j.expires_in ?? 60 * 86400) * 1000;
        });
        return j.access_token;
      }
    } else if (left <= 0) {
      await updateDb((d) => {
        d.connections.instagram.connected = false;
      });
      throw new Error('Instagram sign-in expired. Reconnect it in Settings.');
    }
  }
  return s.token;
}

async function post(base: string, path: string, params: Record<string, string>) {
  const r = await fetch(`${base}/${V}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  if (!r.ok) throw new Error(await igError(r));
  return (await r.json()) as { id?: string };
}

export const instagramPublisher: Publisher = {
  isConnected: isInstagramConnected,

  async publish({ clip, batch }) {
    const db = await readDb();
    const token = await freshToken(db);
    const userId = db.secrets.instagram.userId!;
    const base = hostOf(db);
    const text = finalText(clip, batch);

    // 1. Create the Reel container; Instagram fetches the video (and the show's cover picture) from our signed links.
    const cover = await coverUrlFor(db, clip);
    const container = await post(base, `${userId}/media`, {
      media_type: 'REELS',
      video_url: signedMediaUrl(db, clip.id),
      ...(cover ? { cover_url: cover } : {}),
      caption: text.caption.slice(0, 2200),
      share_to_feed: 'true',
      access_token: token,
    });
    if (!container.id) throw new Error('Instagram did not create the Reel.');

    // 2. Wait for Instagram to finish processing the video (up to ~10 minutes).
    let status = 'IN_PROGRESS';
    for (let i = 0; i < 120 && status === 'IN_PROGRESS'; i++) {
      await sleep(5000);
      const r = await fetch(`${base}/${V}/${container.id}?fields=status_code,status&access_token=${encodeURIComponent(token)}`);
      if (!r.ok) throw new Error(await igError(r));
      const j = (await r.json()) as { status_code?: string; status?: string };
      status = j.status_code || 'IN_PROGRESS';
      if (status === 'ERROR' || status === 'EXPIRED') throw new Error(`Instagram could not process the video (${j.status || status}).`);
    }
    if (status !== 'FINISHED' && status !== 'PUBLISHED') throw new Error('Instagram took too long to process the video.');

    // 3. Publish it.
    const published = await post(base, `${userId}/media_publish`, { creation_id: container.id, access_token: token });
    if (!published.id) throw new Error('Instagram did not publish the Reel.');

    let url: string | undefined;
    try {
      const r = await fetch(`${base}/${V}/${published.id}?fields=permalink&access_token=${encodeURIComponent(token)}`);
      if (r.ok) url = ((await r.json()) as { permalink?: string }).permalink;
    } catch {}
    return { externalId: published.id, url };
  },
};
