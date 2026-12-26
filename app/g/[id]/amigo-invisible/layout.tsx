import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Amigo Invisible',
};

export default function SecretSantaLayout({
  children,
}: {
  children: ReactNode;
}) {
  return children;
}
