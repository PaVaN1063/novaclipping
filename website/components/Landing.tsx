'use client';

import { MotionConfig, motion } from 'framer-motion';
import Link from 'next/link';
import { Fold, Folds } from './Accordion';
import { IconMoon, IconSun, NovaMark } from './Icons';
import { useEffect, useState } from 'react';

const art = (n: string) => `/brand/art/${n}`;
// The film strip: the bright frames are the moments Nova keeps.
const STRIP: [string, number][] = [['desert', 0], ['desert', 0], ['city', 1], ['city', 1], ['city', 0], ['drive', 1], ['drive', 0], ['drive', 0], ['rain', 0], ['rain', 1], ['castle', 0], ['castle', 1]];
const CUT = [['desert', 86, 0], ['city', 91, 34], ['drive', 88, 10], ['rain', 74, 44], ['castle', 90, 18]] as const;
const MAKES = [
  { href: '/studio', title: 'Clips', text: 'From gameplay, streams and movies. The best moments, cut tall, with captions.', pics: ['city.svg', 'drive.svg', 'desert.svg'], pos: '50% 65%' },
  { href: '/songs', title: 'Song clips', text: 'Four parts from every song, with lyrics in Telugu, Hindi and English letters.', pics: ['song.svg', 'rain.svg'], pos: '50% 65%' },
  { href: '/scripts', title: 'Animated stories', text: 'Leo looks ordinary. Everyone laughs. Then they find out who he is.', pics: ['leo.jpg', 'victoria.jpg', 'brad.jpg'], pos: '50% 0%' },
];
const ASKED = [
  ['post', 'Does it post without asking me?', 'Only clips it is very sure about, with a score of 85 or more. For the rest it asks you, and you can answer by email.'],
  ['copyright', 'Does it check copyright?', 'Yes. Every clip gets a copyright and guidelines check before it can be posted.'],
  ['kept', 'Where are my videos kept?', 'On your own private server, not on this website. Your keys stay there too.'],
  ['who', 'Who can use it?', 'Only approved Google accounts can sign in.'],
] as const;

const ease = [0.2, 0.8, 0.2, 1] as const;

function ThemeLink() {
  const [light, setLight] = useState(false);
  useEffect(() => setLight(document.documentElement.dataset.theme === 'light'), []);
  function flip() {
    const next = light ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('nova-theme', next); } catch { /* ignore */ }
    setLight(!light);
  }
  return <button type="button" className="btn btn-text" onClick={flip} aria-label={light ? 'Switch to dark' : 'Switch to light'}>{light ? <IconMoon /> : <IconSun />}</button>;
}

export default function Landing({ user }: { user: string | null }) {
  const into = (href: string) => (user ? href : `/login?next=${href}`);
  return (
    <MotionConfig reducedMotion="user">
      <div className="land">
        <header className="land-wide land-top">
          <Link href="/" className="brand"><NovaMark size={34} /><span>Nova Clipping</span></Link>
          <nav className="row" aria-label="Main" style={{ gap: 4 }}>
            <a className="btn btn-text land-hide" href="#makes">What it makes</a>
            <a className="btn btn-text land-hide" href="#ask">Questions</a>
            <ThemeLink />
            <Link className="btn btn-ghost" href={user ? '/dashboard' : '/login'}>{user ? 'Open Nova' : 'Sign in'}</Link>
          </nav>
        </header>

        <main>
          <section className="land-wide land-hero">
            <h1>One long video.<br />A week of clips.</h1>
            <p className="muted">Nova finds the best moments, cuts them, adds captions, and posts them to YouTube and Instagram.</p>
            <Link className="btn btn-primary btn-lg" href={user ? '/dashboard' : '/login'}>{user ? 'Open Nova' : 'Sign in to start'}</Link>

            <div className="strip" aria-hidden="true">
              <div className="strip-frames">{STRIP.map(([n, keep], i) => <span key={i} style={{ opacity: keep ? 1 : 0.35 }}><img src={art(`${n}.svg`)} alt="" style={{ objectPosition: `50% ${55 + i * 2}%` }} /></span>)}</div>
              <motion.div className="strip-head" initial={{ left: '0%' }} animate={{ left: '72%' }} transition={{ duration: 2.4, ease, delay: 0.3 }} />
            </div>
            <div className="cuts" aria-hidden="true">
              {CUT.map(([n, score, top], i) => (
                <motion.div key={n} style={{ marginTop: top }} initial={{ opacity: 0, y: -40, scale: 0.92 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.7, ease, delay: 0.5 + i * 0.28 }}>
                  <span className="pic"><img src={art(`${n}.svg`)} alt="" /><span className="pic-score">{score}</span></span>
                </motion.div>
              ))}
            </div>
          </section>

          <section id="makes" className="land-wide land-part">
            <h2>It makes three things</h2>
            <div className="makes">
              {MAKES.map((m) => (
                <Link key={m.title} href={into(m.href)} className="make-card">
                  <span className="make-pics">{m.pics.map((x) => <img key={x} src={art(x)} alt="" loading="lazy" style={{ objectPosition: m.pos }} />)}</span>
                  <span className="make-text"><b>{m.title}</b><span className="muted">{m.text}</span></span>
                </Link>
              ))}
            </div>
          </section>

          <section id="ask" className="land-part land-ask">
            <h2>Questions</h2>
            <Folds>{ASKED.map(([id, q, a]) => <Fold key={id} id={`q-${id}`} title={q}><p className="muted">{a}</p></Fold>)}</Folds>
          </section>

          <section id="sponsor" className="land-wide land-part">
            <div className="card sponsor">
              <img src="/brand/pcwalkers.png" alt="PCWALKERS logo, an astronaut coding on a laptop" width={150} height={150} loading="lazy" />
              <div className="col grow" style={{ gap: 8, minWidth: 240 }}><p className="muted">Sponsored by</p><h2 style={{ fontSize: 38 }}>PCWALKERS</h2><p className="muted">A freelance dev team. Nova Clipping is designed by Pavan Kumar.</p></div>
              <a className="btn btn-ghost" href="https://pcwalkers.com" target="_blank" rel="noreferrer">Visit pcwalkers.com</a>
            </div>
          </section>
        </main>
        <footer className="land-wide land-foot"><span>Nova Clipping, part of the Nova family</span><span>novaclipping.netlify.app</span></footer>
      </div>
    </MotionConfig>
  );
}
