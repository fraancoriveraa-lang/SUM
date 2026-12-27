import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Juegos',
};

export default function GamesLayout({ children }: { children: ReactNode }) {
  return children;
}
