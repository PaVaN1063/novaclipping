import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Bricolage_Grotesque, Geist } from 'next/font/google';
import './globals.css';

const body = Geist({ subsets: ['latin'], variable: '--font-body', display: 'swap' });
const head = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-head', display: 'swap' });

export const metadata: Metadata = {
  title: 'Nova Clipping',
  description: 'One long video in, a week of clips out: cut, checked and posted for you.',
  appleWebApp: { capable: true, title: 'Nova Clipping', statusBarStyle: 'black-translucent' },
};

export const viewport: Viewport = { themeColor: '#0e0e12', width: 'device-width', initialScale: 1, viewportFit: 'cover' };

// Sets light/dark before the page paints, so there is no flash.
const themeScript = `(function(){try{var t=localStorage.getItem('nova-theme');if(t!=='light')t='dark';document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='dark'}try{if(sessionStorage.getItem('nova-splash')==='1')document.documentElement.dataset.splash='0'}catch(e){}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning className={`${body.variable} ${head.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
