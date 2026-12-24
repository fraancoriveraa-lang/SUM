import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Gastos',
};

export default function ExpensesLayout({ children }: { children: ReactNode }) {
  return children;
}
