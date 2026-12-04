import type { MetadataRoute } from 'next';

// Lets a phone add Nova Clipping to the home screen with its own icon and start screen.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Nova Clipping',
    short_name: 'Nova',
    description: 'Long videos in, viral clips out.',
    start_url: '/studio',
    display: 'standalone',
    background_color: '#0b0d12',
    theme_color: '#0b0d12',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  };
}
