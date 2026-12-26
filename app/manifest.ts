import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'SUM',
    short_name: 'SUM',
    description:
      'Organiza tu grupo en un link: divide gastos, haz sorteos y coordina planes sin planillas ni cuentas sueltas.',
    start_url: '/',
    display: 'standalone',
    background_color: '#151212',
    theme_color: '#151212',
    lang: 'es-AR',
    icons: [
      {
        src: '/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
    ],
  };
}
