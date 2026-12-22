import { headers } from 'next/headers';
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
  const overview: { label: string; ok: boolean; text: string; href: string }[] = [
    { label: 'YouTube', ok: yc.connected, text: yc.connected ? yc.account || 'Connected' : 'Not connected', href: '#channels' },
    { label: 'Instagram', ok: ic.connected, text: ic.connected ? ic.account || 'Connected' : 'Not connected', href: '#channels' },
    { label: 'Gemini AI', ok: !!db.secrets.gemini.apiKey, text: db.secrets.gemini.apiKey ? 'Key saved' : 'Needs a key', href: '#ai' },
    { label: 'Email alerts', ok: !!db.secrets.mail.appPassword, text: db.secrets.mail.appPassword ? db.secrets.mail.user || 'On' : 'Needs app password', href: '#mail' },
    { label: 'Auto-post 85+', ok: db.studio.autoPost, text: db.studio.autoPost ? `On · ${db.studio.platforms.map((p) => (p === 'youtube' ? 'YouTube' : 'Instagram')).join(' + ')}` : 'Off', href: '#automation' },
    { label: 'Idea emails', ok: (db.agent.times || []).length > 0, text: (db.agent.times || []).length ? (db.agent.times || []).join(', ') : 'Off', href: '/ideas' },
  ];
  const tabs = [
    ['#channels', 'Channels'], ['#automation', 'Posting'], ['#ai', 'AI'], ['#mail', 'Email'], ['#youtube-links', 'YouTube links'], ['#drive', 'Google Drive'], ['#narration', 'Narrator'], ['#twitch', 'Twitch'], ['#advanced', 'Advanced'],
  ];

  return (
    <>
      <div className="page-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 className="display">Settings</h1>
          <p className="muted">Everything at a glance — tap a tile to jump to it.</p>
        </div>
      </div>

      {yt === 'connected' ? <div className="banner banner-ok" role="status">YouTube is connected. Waiting clips will start uploading within a minute.</div> : null}
      {yt === 'error' ? <div className="banner banner-warn" role="alert">{msg || 'Could not connect YouTube.'}</div> : null}
      {yt === 'nokeys' ? <div className="banner banner-warn" role="alert">Save your Client ID and secret first.</div> : null}

      <div className="set-overview">
        {overview.map((o) => (
          <a key={o.label} href={o.href} className="set-tile">
            <span className="set-tile-label">{o.label}</span>
            <span className={`chip ${o.ok ? 'chip-ok' : 'chip-warn'}`}>{o.ok ? '✓' : '!'} {o.text}</span>
          </a>
        ))}
      </div>

      <nav className="set-tabs" aria-label="Settings sections">
        {tabs.map(([href, label]) => <a key={href} href={href}>{label}</a>)}
      </nav>

      <section id="channels" className="set-section">
        <h2 className="set-h">Channels</h2>
        <div className="cols" style={{ gap: 20 }}>
          <div className="col-1" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <YoutubeSettings
              clientId={s.clientId || ''}
              hasSecret={!!s.clientSecret}
              connected={yc.connected}
              account={yc.account}
              redirect={redirectUri(origin)}
            />
            <details className="set-help">
              <summary>How to get your Google keys (free)</summary>
              <ol>
                <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud Console</a> and create a project.</li>
                <li>Turn on the <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noreferrer">YouTube Data API v3</a>.</li>
                <li>Google Auth Platform → Branding: app name, your email, home page; then Audience → <strong>Publish app</strong> (so it never logs out).</li>
                <li>Clients → create a <strong>Web application</strong> client with the redirect URI shown in the card.</li>
                <li>Paste the Client ID and secret, save, then press <strong>Connect YouTube</strong>.</li>
              </ol>
            </details>
          </div>
          <div id="instagram" className="col-1" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <InstagramSettings
              connected={ic.connected}
              account={ic.account}
              publicUrl={db.prefs.publicUrl || ''}
              expiresAt={db.secrets.instagram.expiresAt}
            />
            <details className="set-help">
              <summary>How to get your Instagram token (free)</summary>
              <ol>
                <li>Your Instagram must be a <strong>Professional</strong> account (Creator or Business).</li>
                <li>In <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">Meta for Developers</a>, open your app → Instagram API → API setup.</li>
                <li>Add your Instagram account (accept the tester invite in Instagram if asked), then <strong>Generate token</strong>.</li>
                <li>Paste the token here. Public address: <code>https://nova.129-225-74-22.sslip.io</code>.</li>
              </ol>
              <p className="hint">Instagram has no setting to hide like counts for apps: hide them per post in the Instagram app (post → ⋯ → Hide like count).</p>
            </details>
          </div>
        </div>
      </section>

      <section id="clipping" className="set-section">
        <h2 className="set-h">Clipping</h2>
        <ClippingSwitches studio={!db.pauses?.studio} songs={!db.pauses?.songs} clean={db.series ? db.series.clipping : true} />
      </section>

      <section id="automation" className="set-section">
        <h2 className="set-h">Posting</h2>
        <AutomationSettings
          autoPost={db.studio.autoPost}
          platforms={db.studio.platforms}
          gapHours={db.studio.gapHours}
          maxParallel={db.studio.maxParallel}
          storageLimitGb={db.studio.storageLimitGb}
        />
      </section>

      <section id="ai" className="set-section">
        <h2 className="set-h">AI</h2>
        <div className="cols" style={{ gap: 20 }}>
          <div className="col-1"><AiSettings hasKey={!!db.secrets.gemini.apiKey} model={db.secrets.gemini.model || ''} /></div>
          <div id="groq" className="col-1"><GroqSettings /></div>
          <div id="pictures" className="col-1"><PictureAiSettings /></div>
        </div>
      </section>

      <section id="mail" className="set-section">
        <h2 className="set-h">Email</h2>
        <div className="cols" style={{ gap: 20 }}>
          <div className="col-1"><MailSettings user={db.secrets.mail.user || ''} hasPassword={!!db.secrets.mail.appPassword} /></div>
          <section className="card col-1" style={{ gap: 10 }}>
            <h2 style={{ fontSize: 18 }}>Content idea emails</h2>
            <span className="muted" style={{ fontSize: 14 }}>
              {(db.agent.times || []).length ? `Sent at ${(db.agent.times || []).join(', ')} (India time).` : 'Off.'} Change the times, niche and region on the Ideas page.
            </span>
            <div><a className="btn btn-ghost" href="/ideas">Open Ideas</a></div>
          </section>
        </div>
      </section>

      <section id="youtube-links" className="set-section">
        <h2 className="set-h">YouTube links</h2>
        <YoutubeCookiesSettings />
        <div id="helper"><HelperSettings /></div>
      </section>

      <section id="drive" className="set-section">
        <h2 className="set-h">Google Drive</h2>
        <DriveSettings />
      </section>

      <section id="narration" className="set-section">
        <h2 className="set-h">AI narrator</h2>
        <NarrationSettings />
      </section>

      <section id="twitch" className="set-section">
        <h2 className="set-h">Twitch</h2>
        <TwitchSettings />
      </section>

      <details id="advanced" className="set-section set-advanced">
        <summary className="set-h">Advanced — Autopilot (inbox folder on the VM)</summary>
        <div id="autopilot">
          <AutopilotSettings
            enabled={db.autopilot.enabled}
            platforms={db.autopilot.platforms}
            mode={db.autopilot.mode}
            gapHours={db.autopilot.gapHours}
            caption={db.autopilot.caption}
            deleteAfterPost={db.prefs.deleteAfterPost}
            inbox={INBOX_DIR}
            aiReady={!!db.secrets.gemini.apiKey}
          />
        </div>
      </details>
    </>
  );
}
