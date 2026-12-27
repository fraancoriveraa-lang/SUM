import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Evento',
};

export default function EventDetailLayout({
  children,
}: {
  children: ReactNode;
}) {
  return children;
}
