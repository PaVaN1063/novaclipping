// Replies to Nova's emails: answer a "clips ready" email with "Confirm" and the
// clips waiting for confirmation are posted (after every check). Reads the
// sending Gmail (cocopupstv) over IMAP with the same app password, every
// 2 minutes. Only replies from your allowed addresses, to an email carrying
// its job's secret tag ([Nova #abcd1234]), are acted on.
import tls from 'tls';
import { ALLOWED_EMAILS, APP_URL } from './role';
import { readDb, updateDb, type LibraryClip } from './store';
import { sendMail } from './mail';

const EVERY_MS = 2 * 60_000;
type G = { __novaInboxAt?: number; __novaInboxBusy?: boolean };
const g = globalThis as unknown as G;

class Imap {
  private sock: tls.TLSSocket;
  private buf = '';
  private n = 0;
  private waiter: ((s: string) => void) | null = null;
  private failer: ((e: Error) => void) | null = null;
  private want: RegExp | null = null;

  constructor() {
    this.sock = tls.connect(993, 'imap.gmail.com', { servername: 'imap.gmail.com' });
    this.sock.setEncoding('utf8');
    this.sock.on('data', (c: string) => { this.buf += c; this.check(); });
    this.sock.on('error', (e) => this.failer?.(e));
  }

  private check() {
    if (!this.want || !this.waiter) return;
    const m = this.buf.match(this.want);
    if (!m) return;
    const end = (m.index || 0) + m[0].length;
    const out = this.buf.slice(0, end);
    this.buf = this.buf.slice(end);
    const w = this.waiter;
    this.waiter = null; this.want = null; this.failer = null;
    w(out);
  }

  private wait(re: RegExp, ms = 30_000): Promise<string> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Mail server timed out')), ms);
      this.want = re;
      this.waiter = (s) => { clearTimeout(t); resolve(s); };
      this.failer = (e) => { clearTimeout(t); reject(e); };
      this.check();
    });
  }

  greeting() { return this.wait(/^\* OK[^\r\n]*\r\n/m); }

  async cmd(text: string): Promise<string> {
    const tag = `N${++this.n}`;
    this.sock.write(`${tag} ${text}\r\n`);
    const out = await this.wait(new RegExp(`^${tag} (OK|NO|BAD)[^\\r\\n]*\\r\\n`, 'm'));
    if (!new RegExp(`^${tag} OK`, 'm').test(out)) throw new Error(out.split('\r\n').filter(Boolean).pop() || 'IMAP error');
    return out;
  }

  close() { try { this.sock.write('Z LOGOUT\r\n'); this.sock.end(); } catch {} }
}

const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function decodeQP(s: string) {
  const bytes = s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

/** The reply's own words (above the quoted email), lower-case. */
function replyText(raw: string, headerEnc: string): string {
  let body = raw;
  // Multipart: take the text/plain part.
  const part = raw.match(/Content-Type:\s*text\/plain[^\r\n]*\r?\n((?:[^\r\n]+\r?\n)*)\r?\n([\s\S]*?)(?:\r?\n--[^\r\n]+)/i);
  let enc = headerEnc;
  if (part) {
    const e = part[1].match(/Content-Transfer-Encoding:\s*([\w-]+)/i);
    enc = e ? e[1] : '';
    body = part[2];
  }
  if (/base64/i.test(enc)) body = Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  else if (/quoted-printable/i.test(enc)) body = decodeQP(body);
  const mine: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*>/.test(line) || /^On .+wrote:\s*$/i.test(line.trim()) || /^-----Original/i.test(line)) break;
    mine.push(line);
  }
  return mine.join(' ').toLowerCase().slice(0, 500);
}

async function confirmFromMail(token: string, words: string): Promise<string | null> {
  const codes = Array.from(words.matchAll(/\b([0-9a-f]{4})\b/g)).map((m) => m[1].toUpperCase());
  const res = await updateDb((d) => {
    const job = d.jobs.find((j) => j.mailToken === token);
    if (!job) return null;
    const pick = d.library.filter((c) => c.jobId === job.id && (codes.length ? codes.includes(c.confirmCode || '') : c.status === 'confirm'));
    // Imported lazily to avoid a circular import at load time.
    return { pick: pick.map((c) => c.id), project: d.projects.find((p) => p.id === job.projectId)?.name || 'Studio' };
  });
  if (!res || !res.pick.length) return res ? 'No clips were waiting for confirmation in that email (they may be posted or handled already).' : null;
  const { postNow } = await import('./studio-engine');
  const done: string[] = [];
  const notDone: string[] = [];
  await updateDb((d) => {
    for (const id of res.pick) {
      const c = d.library.find((x) => x.id === id) as LibraryClip | undefined;
      if (!c) continue;
      const why = postNow(d, c);
      if (why) notDone.push(`• ${c.title} — not posted: ${why}`);
      else done.push(`• ${c.title} — goes out ${new Date(c.scheduledFor!).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}`);
    }
  });
  return [
    done.length ? `Confirmed (${res.project}) — posting 5 minutes apart:\n${done.join('\n')}` : '',
    notDone.length ? `\nNot posted (open the Studio to check them):\n${notDone.join('\n')}` : '',
    `\n${APP_URL || ''}/studio`,
  ].join('\n');
}

export async function checkReplies() {
  if (g.__novaInboxBusy || (g.__novaInboxAt && Date.now() - g.__novaInboxAt < EVERY_MS)) return;
  const db = await readDb();
  const m = db.secrets.mail;
  if (!m.user || !m.appPassword) return;
  // Only worth checking while some email is waiting for a reply.
  if (!db.jobs.some((j) => j.mailToken && db.library.some((c) => c.jobId === j.id && c.status === 'confirm'))) return;
  g.__novaInboxAt = Date.now();
  g.__novaInboxBusy = true;
  const imap = new Imap();
  try {
    await imap.greeting();
    await imap.cmd(`LOGIN ${q(m.user)} ${q(m.appPassword.replace(/\s+/g, ''))}`);
    await imap.cmd('SELECT INBOX');
    const since = new Date(Date.now() - 3 * 86_400_000);
    const found = await imap.cmd(`UID SEARCH SINCE ${since.getUTCDate()}-${MONTHS[since.getUTCMonth()]}-${since.getUTCFullYear()} SUBJECT "Nova #"`);
    const uids = (found.match(/^\* SEARCH([\d ]*)/m)?.[1] || '').trim().split(/\s+/).filter(Boolean).slice(-30);
    const processed = new Set(db.mailbox.processed);
    const allowed = new Set([...ALLOWED_EMAILS, m.user].map((e) => e.toLowerCase()));
    const handled: string[] = [];
    for (const uid of uids) {
      const out = await imap.cmd(`UID FETCH ${uid} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT MESSAGE-ID CONTENT-TRANSFER-ENCODING)] BODY.PEEK[TEXT])`);
      const msgId = (out.match(/^Message-ID:\s*(\S+)/im)?.[1] || `uid-${uid}`).trim();
      if (processed.has(msgId)) continue;
      handled.push(msgId);
      const subject = out.match(/^Subject:\s*([^\r\n]*)/im)?.[1] || '';
      const from = (out.match(/^From:[^\r\n]*?([\w.+-]+@[\w.-]+)/im)?.[1] || '').toLowerCase();
      const token = subject.match(/\[Nova #([0-9a-f]{8})\]/i)?.[1];
      // Our own outgoing email also lands here: only replies count.
      if (!token || !/^\s*(re|aw|fwd?):/i.test(subject) || !allowed.has(from)) continue;
      const bodyStart = out.indexOf('BODY[TEXT]');
      const raw = bodyStart >= 0 ? out.slice(out.indexOf('\n', bodyStart) + 1) : '';
      const words = replyText(raw, out.match(/^Content-Transfer-Encoding:\s*([\w-]+)/im)?.[1] || '');
      if (!/\bconfirm(ed)?\b|\bpost (it|them|all)?\b|\byes\b/.test(words)) continue;
      const answer = await confirmFromMail(token, words);
      // No "Re:" on purpose, so this answer is never read as a reply itself.
      if (answer) await sendMail({ subject: `Nova Clipping: your confirmation [Nova #${token}]`, text: answer }).catch(() => {});
    }
    await updateDb((d) => {
      d.mailbox.processed = [...d.mailbox.processed, ...handled].slice(-300);
      d.mailbox.lastCheckAt = new Date().toISOString();
      d.mailbox.lastError = null;
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await updateDb((d) => { d.mailbox.lastCheckAt = new Date().toISOString(); d.mailbox.lastError = msg.slice(0, 200); }).catch(() => {});
    console.error('[nova-inbox]', msg);
  } finally {
    imap.close();
    g.__novaInboxBusy = false;
  }
}
