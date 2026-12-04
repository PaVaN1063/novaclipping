import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Inter, Space_Grotesk } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const grotesk = Space_Grotesk({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-grotesk',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Nova Clipping',
  description: 'Upload batches of clips to YouTube and Instagram — as drafts or on a schedule.',
  appleWebApp: { capable: true, title: 'Nova Clipping', statusBarStyle: 'black-translucent' },
};

export const viewport: Viewport = { themeColor: '#0b0d12', width: 'device-width', initialScale: 1, viewportFit: 'cover' };

// Sets light/dark before the page paints, so there is no flash.
const themeScript = `(function(){try{var t=localStorage.getItem('nova-theme');if(t!=='light'&&t!=='dark'){t=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'}document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='dark'}try{if(sessionStorage.getItem('nova-splash')==='1')document.documentElement.dataset.splash='0'}catch(e){}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning className={`${inter.variable} ${grotesk.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
