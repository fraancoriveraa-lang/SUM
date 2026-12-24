import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Sorteos',
};

export default function DrawsLayout({ children }: { children: ReactNode }) {
  return children;
}
