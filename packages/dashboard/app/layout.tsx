import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { FaroInit } from '../components/faro-init';
import './globals.css';

export const metadata: Metadata = {
  title: 'streamtool',
  description: 'Control panel for your stream bot',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <FaroInit />
        {children}
      </body>
    </html>
  );
}
