// Content Rewards campaigns: read the public campaign page (no login needed)
// for the live numbers — status, budget, spent, rate per platform — so a
// campaign can be added from its link and checked every day.
//
// Content Rewards has no public API for clippers; the page embeds the campaign
// as JSON, which is what this reads. If they change their page, importing
// still works by hand (Edit), and the daily check just reports the problem.
import { sendMail } from './mail';
import { APP_URL } from './role';
import { readDb, updateDb, newId, type Campaign, type CrInfo, type CrRate } from './store';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const PLATFORM: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', tiktok: 'TikTok', x: 'X', twitter: 'X', facebook: 'Facebook' };
const NOVA_POSTS = ['youtube', 'instagram']; // where Nova can post
const usd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

export type CrCampaign = {
  id: string; name: string; org: string; description: string; status: string; type: string;
  budgetCents: number; spentCents: number; creators: number; views: number; rates: CrRate[];
  requiresApplication: boolean; preApproval: boolean;
};

export const crId = (url: string) => (/contentrewards\.com|whop\.com/i.test(url) ? url.match(UUID)?.[0]?.toLowerCase() || null : null);
export const crUrl = (id: string) => `https://contentrewards.com/c/campaigns/${id}`;

/** Read one campaign from its public page. */
export async function fetchCr(id: string): Promise<CrCampaign> {
  const r = await fetch(`https://contentrewards.com/discover/${id}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', Accept: 'text/html' },
    signal: AbortSignal.timeout(25000),
    redirect: 'follow',
  });
  if (!r.ok) throw new Error(`Content Rewards answered ${r.status}${r.status === 403 ? ' (it blocked the server — add this one by hand)' : ''}.`);
  const html = await r.text();
  // The page's data stream: self.__next_f.push([1,"…"]) chunks, JSON-escaped.
  const flight = [...html.matchAll(/self\.__next_f\.push\(\[1,"([\s\S]*?)"\]\)<\/script>/g)]
    .map((m) => { try { return JSON.parse(`"${m[1]}"`) as string; } catch { return ''; } })
    .join('');
  const obj = findCampaign(flight, id);
  if (!obj) throw new Error('Could not read the campaign from its page (Content Rewards may have changed it).');
  const cfg = (obj.configuration || {}) as { budget?: number; payoutModel?: { platform?: string; rate?: number; minPayout?: number; maxPayout?: number; budget?: number }[]; requirement?: { preApproval?: boolean } };
  const str = (v: unknown) => String(v ?? '').replace(/^\$\$/, '$'); // the page escapes a leading "$" as "$$"
  const m = (obj.metrics || {}) as { budgetSpentCents?: number; creatorCount?: number; totalViews?: number };
  return {
    id,
    name: str(obj.name) || 'Campaign',
    org: String((obj.organization as { name?: string } | undefined)?.name || ''),
    description: str(obj.description),
    status: String(obj.status || 'unknown'),
    type: String(obj.type || ''),
    budgetCents: Number(cfg.budget) || 0,
    spentCents: Number(m.budgetSpentCents) || 0,
    creators: Number(m.creatorCount) || 0,
    views: Number(m.totalViews) || 0,
    rates: (cfg.payoutModel || []).map((p) => ({ platform: String(p.platform || ''), rate: Number(p.rate) || 0, min: Number(p.minPayout) || 0, max: Number(p.maxPayout) || 0, ...(p.budget ? { budget: Number(p.budget) } : {}) })),
    requiresApplication: !!obj.requiresApplication,
    preApproval: !!cfg.requirement?.preApproval,
  };
}

/** The JSON object for this campaign inside the page data (it has "id" and "metrics"). */
function findCampaign(text: string, id: string): Record<string, unknown> | null {
  const needle = `"id":"${id}"`;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    // Walk out to each enclosing object; take the first that parses and has metrics.
    let depth = 0;
    for (let k = at; k >= 0 && at - k < 200_000; k--) {
      const ch = text[k];
      if (ch === '}') depth++;
      else if (ch === '{') {
        if (depth > 0) { depth--; continue; }
        const end = closing(text, k);
        if (end < 0) break;
        try {
          const o = JSON.parse(text.slice(k, end + 1)) as Record<string, unknown>;
          if (o.id === id && o.metrics && o.configuration) return o;
        } catch { /* keep walking out */ }
      }
    }
  }
  return null;
}
function closing(text: string, start: number): number {
  let d = 0;
  let str = false;
  for (let k = start; k < text.length; k++) {
    const ch = text[k];
    if (str) { if (ch === '\\') k++; else if (ch === '"') str = false; continue; }
    if (ch === '"') str = true;
    else if (ch === '{') d++;
    else if (ch === '}') { d--; if (d === 0) return k; }
  }
  return -1;
}

// ---------- turning it into a Nova campaign ------------------------------------------------

export function rateText(rates: CrRate[]) {
  return rates
    .map((r) => `${PLATFORM[r.platform] || r.platform} ${usd(r.rate)}/1K (min ${usd(r.min)}, max ${usd(r.max)}${r.budget ? `, ${usd(r.budget)} budget` : ''})`)
    .join(' · ');
}
export function crInfo(c: CrCampaign, old?: CrInfo | null): CrInfo {
  return {
    id: c.id, status: c.status, org: c.org, budgetCents: c.budgetCents, spentCents: c.spentCents, creators: c.creators, views: c.views,
    rates: c.rates, checkedAt: new Date().toISOString(), error: null, alerted: old?.alerted || [],
  };
}
/** Footage-looking links in the description (Twitch, YouTube, Kick, Drive, Dropbox). */
function footageIn(text: string) {
  const urls = text.match(/https?:\/\/[^\s)"'<>]+/g) || [];
  return Array.from(new Set(urls.filter((u) => /twitch\.tv|youtube\.com|youtu\.be|kick\.com|drive\.google\.com|dropbox\.com/i.test(u)).map((u) => u.replace(/[.,;]+$/, ''))));
}
function briefOf(c: CrCampaign) {
  const pays = c.rates.map((r) => r.platform);
  const cant = pays.filter((p) => !NOVA_POSTS.includes(p));
  const can = pays.filter((p) => NOVA_POSTS.includes(p));
  const lines = [
    c.description.trim(),
    '',
    `Budget: ${usd(c.spentCents)} of ${usd(c.budgetCents)} paid out · ${c.creators} clippers · ${c.type.toUpperCase()}${c.preApproval ? ' · drafts need pre-approval' : ''}.`,
  ];
  if (!can.length) lines.push(`Pays only on ${cant.map((p) => PLATFORM[p] || p).join(', ')} — Nova can’t post there (it posts to YouTube + Instagram).`);
  else if (cant.length) lines.push(`Nova posts the ${can.map((p) => PLATFORM[p]).join(' + ')} part; ${cant.map((p) => PLATFORM[p] || p).join(', ')} you’d post yourself.`);
  lines.push('Read the full brief on the campaign page (reference files only show after joining).');
  return lines.join('\n').slice(0, 2000);
}

/** Add a campaign from its Content Rewards link, or refresh the one already added. */
export async function importCr(url: string): Promise<{ id: string; created: boolean; name: string }> {
  const id = crId(url);
  if (!id) throw new Error('Paste a Content Rewards campaign link (contentrewards.com/…/<campaign id>).');
  const c = await fetchCr(id);
  return updateDb((d) => {
    const old = d.novaAi.campaigns.find((x) => x.cr?.id === id || crId(x.url) === id);
    if (old) {
      // Keep your own edits (footage, hashtags, brief); refresh the numbers.
      old.cr = crInfo(c, old.cr);
      old.rate = rateText(c.rates);
      if (!old.url) old.url = crUrl(id);
      for (const f of footageIn(c.description)) if (!old.footage.includes(f)) old.footage.push(f);
      return { id: old.id, created: false, name: old.name };
    }
    const camp: Campaign = {
      id: newId(), name: c.name.slice(0, 80), platform: `Content Rewards${c.org ? ` · ${c.org}` : ''}`.slice(0, 60), url: crUrl(id),
      footage: footageIn(c.description), clipped: [], brief: briefOf(c), hashtags: '', disclosure: '#ad', rate: rateText(c.rates),
      active: false, // you check the rules and press Resume
      createdAt: new Date().toISOString(), cr: crInfo(c),
    };
    d.novaAi.campaigns = [camp, ...d.novaAi.campaigns];
    return { id: camp.id, created: true, name: camp.name };
  });
}

// ---------- the daily check ----------------------------------------------------------------

const istDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const istHour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));

/** Once a day (after 10 AM India time): re-read every Content Rewards campaign and email what changed. */
export async function checkCampaignsIfDue(force = false) {
  const db = await readDb();
  const day = istDay();
  if (!force && (db.novaAi.crCheckDay === day || istHour() < 10)) return;
  const list = db.novaAi.campaigns.filter((c) => c.cr?.id || crId(c.url));
  await updateDb((d) => { d.novaAi.crCheckDay = day; });
  if (!list.length) return;

  const notes: string[] = [];
  for (const camp of list) {
    const id = camp.cr?.id || crId(camp.url)!;
    let fresh: CrCampaign | null = null;
    let error: string | null = null;
    try { fresh = await fetchCr(id); } catch (e) { error = e instanceof Error ? e.message : String(e); }
    await new Promise((r) => setTimeout(r, 1500)); // be gentle
    await updateDb((d) => {
      const c = d.novaAi.campaigns.find((x) => x.id === camp.id);
      if (!c) return;
      if (!fresh) { c.cr = c.cr ? { ...c.cr, error, checkedAt: new Date().toISOString() } : null; return; }
      const before = c.cr;
      c.cr = crInfo(fresh, before);
      c.rate = rateText(fresh.rates);
      const left = fresh.budgetCents - fresh.spentCents;
      const pct = fresh.budgetCents ? fresh.spentCents / fresh.budgetCents : 0;
      const say = (key: string, text: string) => {
        if (c.cr!.alerted.includes(key)) return;
        c.cr!.alerted = [...c.cr!.alerted, key].slice(-20);
        notes.push(`• ${c.name}: ${text}`);
      };
      if (fresh.status !== 'active') {
        if (c.active) c.active = false; // no point posting for a campaign that doesn't pay any more
        say(`status:${fresh.status}`, `is now “${fresh.status}” on Content Rewards — paused in Nova.`);
      } else if (pct >= 0.97 || left < 2000) {
        if (c.active) c.active = false;
        say('budget:gone', `budget is used up (${usd(fresh.spentCents)} of ${usd(fresh.budgetCents)}) — paused in Nova.`);
      } else if (pct >= 0.85) {
        say('budget:85', `budget almost used up — only ${usd(left)} left of ${usd(fresh.budgetCents)}. Post the best clips now.`);
      }
      const oldRate = before ? rateText(before.rates) : '';
      const newRate = rateText(fresh.rates);
      if (before && oldRate && oldRate !== newRate) say(`rate:${newRate}`, `pay changed: ${newRate} (was ${oldRate}).`);
    });
  }
  if (notes.length) {
    await sendMail({
      subject: `Nova Clipping: ${notes.length} campaign update${notes.length === 1 ? '' : 's'}`,
      text: `Today’s Content Rewards check:\n\n${notes.join('\n')}\n\n${APP_URL || ''}/nova-ai\n`,
    }).catch((e) => console.error('[nova-cr] mail', e));
  }
}
