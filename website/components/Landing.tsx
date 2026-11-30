'use client';

import { MotionConfig, motion, useScroll, useTransform } from 'framer-motion';
import Link from 'next/link';
import { useRef } from 'react';
import ThemeToggle from './ThemeToggle';
import { IconCalendar, IconInstagram, IconPlay, IconScissors, IconYouTube, NovaMark } from './Icons';

const clips = [
  { title: 'GTA 6 · 1v4 police chase escape', score: 94, where: 'Auto-posted · YouTube + Instagram', tone: 'ok' },
  { title: 'RDR 2 · Arthur’s last ride', score: 86, where: 'Auto-posting in 5 min', tone: 'ok' },
  { title: 'Forza · insane drift finish', score: 78, where: 'Reply “Confirm” to post', tone: 'accent' },
  { title: 'Spider-Man 2 · boss fail', score: 61, where: 'Waiting for approval', tone: 'warn' },
];

const features = [
  { icon: <IconScissors size={26} />, title: 'Long video in, clips out', text: 'Paste a YouTube link or upload a file. Nova finds the best moments and cuts vertical clips with captions and your watermark burned in.' },
  { icon: <IconPlay size={26} />, title: 'Viral + safety score', text: 'Every clip gets a viral score and a guidelines-and-copyright check before anything can be posted.' },
  { icon: <IconCalendar size={26} />, title: 'Posts itself, asks when unsure', text: '85+ goes out by itself, one every 5 minutes. 70–84 waits for your “Confirm” — even by email reply. 50–69 waits for approval.' },
  { icon: <IconInstagram size={26} />, title: 'YouTube + Instagram', text: 'Full-quality originals go to Shorts and Reels. Insights from both channels come back to your dashboard.' },
];

const steps = [
  { n: '01', title: 'Sign in and connect', text: 'Google sign-in, then connect YouTube and Instagram once.' },
  { n: '02', title: 'Drop a video', text: 'Pick a project (Gaming, Movies…), paste a link, choose how many clips — Nova shows how long it will take.' },
  { n: '03', title: 'Let it run', text: 'Clips land in your Library with scores. The best post themselves; the rest wait for one tap or one email reply.' },
];

const up = { hidden: { opacity: 0, y: 24 }, show: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.22, 1, 0.36, 1] as const } } };
const stagger = { hidden: {}, show: { transition: { staggerChildren: 0.08 } } };

export default function Landing({ user }: { user: string | null }) {
  const hero = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: hero, offset: ['start start', 'end start'] });
  const drift = useTransform(scrollYProgress, [0, 1], [0, 80]);
  const first = user ? user.split(/[@\s]/)[0] : null;

  return (
    <MotionConfig reducedMotion="user">
      <div className="land">
        <div className="stars" aria-hidden="true" />
        <div className="container">
          <motion.header className="site-header" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
            <Link href="/" className="brand"><NovaMark size={28} /><span>Nova Clipping</span></Link>
            <nav className="site-nav" aria-label="Main">
              <a href="#features">Features</a>
              <a href="#how">How it works</a>
              <a href="#sponsor">Sponsor</a>
              <ThemeToggle />
              {user ? (
                <Link href="/dashboard" className="me-pill" title={`Signed in as ${user}`}>
                  <span className="me-dot" />
                  <span>Signed in{first ? ` · ${first}` : ''}</span>
                  <span className="me-go">Dashboard →</span>
                </Link>
              ) : (
                <Link href="/login" className="btn btn-primary">Sign in</Link>
              )}
            </nav>
          </motion.header>

          <section className="hero" ref={hero}>
            <motion.div className="hero-copy" variants={stagger} initial="hidden" animate="show">
              <motion.span variants={up} className="pill">Part of the Nova family · sponsored by PCWALKERS</motion.span>
              <motion.h1 variants={up} className="display">Long videos in.<br /><span className="grad">Viral clips out.</span></motion.h1>
              <motion.p variants={up}>Nova Clipping cuts your gameplay into short clips, scores how viral and how safe each one is, and posts the best to YouTube and Instagram — by itself, or with one “Confirm” from you.</motion.p>
              <motion.div variants={up} style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                {user ? (
                  <>
                    <Link href="/dashboard" className="btn btn-primary btn-lg">Open dashboard</Link>
                    <Link href="/studio" className="btn btn-ghost btn-lg"><IconScissors /> Studio</Link>
                  </>
                ) : (
                  <>
                    <Link href="/login" className="btn btn-primary btn-lg">Sign in to start</Link>
                    <a href="#how" className="btn btn-ghost btn-lg">How it works</a>
                  </>
                )}
              </motion.div>
            </motion.div>

            <motion.div className="hero-stage" style={{ y: drift }}>
              <motion.div className="orbit" animate={{ rotate: 360 }} transition={{ duration: 60, repeat: Infinity, ease: 'linear' }} aria-hidden="true" />
              <motion.div className="hero-card" initial={{ opacity: 0, scale: 0.94, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.2, ease: [0.22, 1, 0.36, 1] }}>
                <div className="hero-card-head">
                  <span className="display">Gaming · 4 new clips</span>
                  <span className="chip chip-ok">Clipped</span>
                </div>
                {clips.map((c, i) => (
                  <motion.div className="row-item" key={c.title} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.45 + i * 0.1, duration: 0.45 }}>
                    <div className="thumb"><IconPlay /></div>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span className="truncate" style={{ fontSize: 14, fontWeight: 500 }}>{c.title}</span>
                      <span className="muted" style={{ fontSize: 13 }}>{c.where}</span>
                    </div>
                    <span className={`chip chip-${c.tone}`}>{c.score}</span>
                  </motion.div>
                ))}
              </motion.div>
              <motion.div className="float-chip yt" animate={{ y: [0, -10, 0] }} transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }}><IconYouTube size={18} /> Shorts</motion.div>
              <motion.div className="float-chip ig" animate={{ y: [0, 10, 0] }} transition={{ duration: 5, repeat: Infinity, ease: 'easeInOut' }}><IconInstagram size={18} /> Reels</motion.div>
            </motion.div>
          </section>

          <motion.div className="strip" variants={stagger} initial="hidden" whileInView="show" viewport={{ once: true, margin: '-60px' }}>
            {[['85+', 'posts by itself'], ['5 min', 'between posts'], ['2', 'checks: viral + safety'], ['1 tap', 'or one email reply']].map(([v, k]) => (
              <motion.div key={k} variants={up} className="strip-item"><span className="strip-v">{v}</span><span className="strip-k">{k}</span></motion.div>
            ))}
          </motion.div>

          <section id="features" className="section">
            <motion.h2 className="display" initial={{ opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.5 }}>From one video to a week of posts</motion.h2>
            <motion.div className="feat-grid" variants={stagger} initial="hidden" whileInView="show" viewport={{ once: true, margin: '-80px' }}>
              {features.map((f) => (
                <motion.div className="feat" key={f.title} variants={up} whileHover={{ y: -4 }}>
                  <span className="feat-ico">{f.icon}</span>
                  <h3>{f.title}</h3>
                  <p>{f.text}</p>
                </motion.div>
              ))}
            </motion.div>
          </section>

          <section id="how" className="section">
            <motion.h2 className="display" initial={{ opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.5 }}>How it works</motion.h2>
            <motion.div className="timeline" variants={stagger} initial="hidden" whileInView="show" viewport={{ once: true, margin: '-80px' }}>
              {steps.map((s) => (
                <motion.div className="tl-step" key={s.n} variants={up}>
                  <span className="tl-num">{s.n}</span>
                  <div><h3>{s.title}</h3><p className="body">{s.text}</p></div>
                </motion.div>
              ))}
            </motion.div>
          </section>

          <section id="sponsor" className="section">
            <motion.div className="sponsor" initial={{ opacity: 0, y: 30 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: '-80px' }} transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}>
              <motion.img src="/brand/pcwalkers.png" alt="PCWALKERS logo: an astronaut coding on a laptop in front of the Earth" width={260} height={260} className="sponsor-logo"
                animate={{ y: [0, -12, 0], rotate: [0, 1.5, 0] }} transition={{ duration: 6, repeat: Infinity, ease: 'easeInOut' }} />
              <div className="sponsor-copy">
                <span className="sponsor-k">Proudly sponsored by</span>
                <h2 className="display sponsor-name">PCWALKERS</h2>
                <p className="body">Nova Clipping is designed by Pavan Kumar and sponsored by PCWALKERS, a freelance dev team.</p>
                <a href="https://pcwalkers.com" target="_blank" rel="noreferrer" className="btn btn-ghost">Visit pcwalkers.com</a>
              </div>
            </motion.div>
          </section>

          <section style={{ padding: '24px 0 72px' }}>
            <motion.div className="card cta" initial={{ opacity: 0, scale: 0.97 }} whileInView={{ opacity: 1, scale: 1 }} viewport={{ once: true }} transition={{ duration: 0.5 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: '1 1 360px' }}>
                <h2 className="display" style={{ fontSize: 34 }}>Your next viral clip is in a video you already have.</h2>
                <p className="body">Private to you: sign in with Google. Clipping and your keys stay on your own server.</p>
              </div>
              <Link href={user ? '/dashboard' : '/login'} className="btn btn-primary btn-lg">{user ? 'Open dashboard' : 'Sign in'}</Link>
            </motion.div>
          </section>

          <footer className="site-footer">
            <span>Nova Clipping · designed by Pavan Kumar · sponsored by <b>PCWALKERS</b></span>
            <span>novaclipping.netlify.app</span>
          </footer>
        </div>
      </div>
    </MotionConfig>
  );
}
