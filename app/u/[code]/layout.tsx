import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Sumate al grupo',
  description:
    'Entrá con el link para ver el grupo, dividir gastos o participar en sorteos.',
  openGraph: {
    title: 'Sumate al grupo · SUM',
    description:
      'Entrá con el link para ver el grupo, dividir gastos o participar en sorteos.',
  },
  twitter: {
    title: 'Sumate al grupo · SUM',
    description:
      'Entrá con el link para ver el grupo, dividir gastos o participar en sorteos.',
  },
};

export default function InviteLayout({ children }: { children: ReactNode }) {
  return children;
}
