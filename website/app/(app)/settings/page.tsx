import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { Fold, Folds } from '@/components/Accordion';
import AiSettings from '@/components/AiSettings';
import AutopilotSettings from '@/components/AutopilotSettings';
import AutomationSettings from '@/components/AutomationSettings';
import ClippingSwitches from '@/components/ClippingSwitches';
import MailSettings from '@/components/MailSettings';
import YoutubeCookiesSettings from '@/components/YoutubeCookiesSettings';
import PictureAiSettings from '@/components/PictureAiSettings';
import GroqSettings from '@/components/GroqSettings';
import HelperSettings from '@/components/HelperSettings';
import TwitchSettings from '@/components/TwitchSettings';
import DriveSettings from '@/components/DriveSettings';
import NarrationSettings from '@/components/NarrationSettings';
import InstagramSettings from '@/components/InstagramSettings';
import YoutubeSettings from '@/components/YoutubeSettings';
import SignOut from '@/components/SignOut';
import { COOKIE, readSession } from '@/lib/session';
import { INBOX_DIR, readDb } from '@/lib/store';
import { redirectUri } from '@/lib/youtube';

export const dynamic = 'force-dynamic';

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ yt?: string; msg?: string }> }) {
  const { yt, msg } = await searchParams;
  const h = await headers();
  const origin = (process.env.APP_URL || `${h.get('x-forwarded-proto') || 'http'}://${h.get('host') || 'localhost:3000'}`).replace(/\/+$/, '');
  const db = await readDb();
  const s = db.secrets.youtube;

  const yc = db.connections.youtube;
  const ic = db.connections.instagram;
  const times = db.studio.platforms.map((p) => (p === 'youtube' ? 'YouTube' : 'Instagram')).join(' and ');
  const session = await readSession((await cookies()).get(COOKIE)?.value);
  const left = db.secrets.instagram.expiresAt ? Math.round((db.secrets.instagram.expiresAt - Date.now()) / 86_400_000) : null;
  const on = (ok: boolean, text: ReactNode, no = 'Not connected') => (ok ? <><span style={{ color: 'var(--ok)' }}>Connected</span>{text ? <>, {text}</> : null}</> : <span style={{ color: 'var(--warn)' }}>{no}</span>);
  const makes = [!db.pauses?.studio && 'clips', !db.pauses?.songs && 'songs'].filter(Boolean).join(' and ');

  // What needs you, most important first
  const todo: { text: string; why: string; href: string; go: string }[] = [
    !yc.connected && { text: 'YouTube is not connected', why: 'Nothing can be posted there until you connect it.', href: '#youtube', go: 'Connect YouTube' },
    !ic.connected && { text: 'Instagram is not connected', why: 'Nothing can be posted there until you connect it.', href: '#instagram', go: 'Connect Instagram' },
    ic.connected && left !== null && left <= 5 && { text: left <= 0 ? 'Instagram signed out' : `Instagram signs out in ${left} ${left === 1 ? 'day' : 'days'}`, why: 'It should renew by itself. If it does not, connect it again.', href: '#instagram', go: 'Open Instagram' },
    !db.secrets.gemini.apiKey && { text: 'The AI has no key', why: 'Nova needs a Gemini key to find the best moments.', href: '#ai', go: 'Add the key' },
  ].filter((x): x is { text: string; why: string; href: string; go: string } => !!x);

  return (
    <>
      <header className="page-head"><div><h1>Settings</h1><p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>Each line shows what is set. Open one to change it.</p></div></header>

      {yt === 'connected' ? <div className="banner banner-ok" role="status">YouTube is connected. Waiting clips start uploading within a minute.</div> : null}
      {yt === 'error' ? <div className="banner banner-warn" role="alert">{msg || 'Could not connect YouTube.'}</div> : null}
      {yt === 'nokeys' ? <div className="banner banner-warn" role="alert">Save your Client ID and secret first.</div> : null}
      {todo.slice(0, 2).map((t) => (
        <section key={t.text} className="banner banner-warn attention"><div className="grow"><p style={{ fontWeight: 550 }}>{t.text}</p><p style={{ fontSize: 13 }}>{t.why}</p></div><a className="btn btn-ghost" href={t.href}>{t.go}</a></section>
      ))}

      <section className="set-group">
        <h2>Accounts</h2>
        <Folds>
          <Fold id="youtube" title="YouTube" meta={on(yc.connected, yc.account)}>
            <YoutubeSettings clientId={s.clientId || ''} hasSecret={!!s.clientSecret} connected={yc.connected} account={yc.account} redirect={redirectUri(origin)} />
            <Folds plain>
              <Fold id="youtube-how" title="How to get your Google keys" meta="Free, about 10 minutes">
                <ol className="plain-list">
                  <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud Console</a> and create a project.</li>
                  <li>Turn on the <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noreferrer">YouTube Data API v3</a>.</li>
                  <li>In Google Auth Platform, fill in Branding, then press “Publish app” under Audience, so it never signs out.</li>
                  <li>Under Clients, create a “Web application” with the redirect address shown above.</li>
                  <li>Paste the Client ID and secret here, save, then press “Connect YouTube”.</li>
                </ol>
              </Fold>
            </Folds>
          </Fold>
          <Fold id="instagram" title="Instagram" meta={on(ic.connected, ic.account)}>
            <InstagramSettings connected={ic.connected} account={ic.account} publicUrl={db.prefs.publicUrl || ''} expiresAt={db.secrets.instagram.expiresAt} />
            <Folds plain>
              <Fold id="instagram-how" title="How to get your Instagram token" meta="Free">
                <ol className="plain-list">
                  <li>Your Instagram must be a professional account (creator or business).</li>
                  <li>In <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">Meta for Developers</a>, open your app, then Instagram API, API setup.</li>
                  <li>Add your Instagram account. Accept the tester invite in Instagram if it asks. Then press “Generate token”.</li>
                  <li>Paste the token here.</li>
                </ol>
              </Fold>
            </Folds>
          </Fold>
          <Fold id="drive" title="Google Drive" meta={on(!!db.secrets.drive.privateKey, db.drive.enabled ? `picks one video at ${db.drive.pickHour % 12 || 12} ${db.drive.pickHour < 12 ? 'AM' : 'PM'}` : 'nightly pick is off')}><DriveSettings /></Fold>
          <Fold id="twitch" title="Twitch" meta={on(!!db.secrets.twitch.clientSecret, 'finds streams to clip')}><TwitchSettings /></Fold>
        </Folds>
      </section>

      <section className="set-group">
        <h2>Making videos</h2>
        <Folds>
          <Fold id="clipping" title="What Nova makes" meta={makes ? `Now on: ${makes}` : 'Everything is switched off'}><ClippingSwitches studio={!db.pauses?.studio} songs={!db.pauses?.songs} clean={db.series ? db.series.clipping : true} /></Fold>
          <Fold id="ai" title="AI writer" meta={db.secrets.gemini.apiKey ? 'Gemini, key saved' : <span style={{ color: 'var(--warn)' }}>Gemini needs a key</span>}><AiSettings hasKey={!!db.secrets.gemini.apiKey} model={db.secrets.gemini.model || ''} /></Fold>
          <Fold id="groq" title="Backup AI" meta="Groq, when Gemini is busy"><GroqSettings /></Fold>
          <Fold id="pictures" title="AI pictures" meta="Cloudflare, draws characters and places"><PictureAiSettings /></Fold>
          <Fold id="narration" title="AI narrator" meta={db.narration.when === 'off' ? 'Off' : `${db.narration.voice[0].toUpperCase()}${db.narration.voice.slice(1)}, ${db.narration.when === 'always' ? 'on every clip' : 'for videos without talking'}`}><NarrationSettings /></Fold>
        </Folds>
      </section>

      <section className="set-group">
        <h2>Posting</h2>
        <Folds>
          <Fold id="automation" title="When to post" meta={db.studio.autoPost ? `85 or more by itself, to ${times || 'nowhere yet'}` : 'Asks you every time'}>
            <AutomationSettings autoPost={db.studio.autoPost} platforms={db.studio.platforms} gapHours={db.studio.gapHours} maxParallel={db.studio.maxParallel} storageLimitGb={db.studio.storageLimitGb} />
          </Fold>
          <Fold id="mail" title="Email" meta={db.secrets.mail.appPassword ? `${db.secrets.mail.user} sends the alerts` : <span style={{ color: 'var(--warn)' }}>Needs an app password</span>}><MailSettings user={db.secrets.mail.user || ''} hasPassword={!!db.secrets.mail.appPassword} /></Fold>
        </Folds>
      </section>

      <section className="set-group">
        <h2>Advanced</h2>
        <Folds>
          <Fold id="youtube-links" title="YouTube downloads" meta="Only needed when YouTube blocks links"><YoutubeCookiesSettings /></Fold>
          <Fold id="helper" title="Helper on your PC" meta="Downloads videos YouTube blocks"><HelperSettings /></Fold>
          <Fold id="autopilot" title="Inbox folder" meta={db.autopilot.enabled ? 'On' : 'Off'}>
            <AutopilotSettings enabled={db.autopilot.enabled} platforms={db.autopilot.platforms} mode={db.autopilot.mode} gapHours={db.autopilot.gapHours} caption={db.autopilot.caption} deleteAfterPost={db.prefs.deleteAfterPost} inbox={INBOX_DIR} aiReady={!!db.secrets.gemini.apiKey} />
          </Fold>
        </Folds>
      </section>

      <div className="row wrap" style={{ justifyContent: 'space-between' }}><p className="muted" style={{ overflowWrap: 'anywhere' }}>Signed in as {session?.user ?? 'guest'}</p><SignOut /></div>
    </>
  );
}
