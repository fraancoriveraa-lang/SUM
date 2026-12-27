import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Torneo',
};

export default function TournamentDetailLayout({
  children,
}: {
  children: ReactNode;
}) {
  return children;
}
