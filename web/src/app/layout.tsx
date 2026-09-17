import type { ReactNode } from 'react';
import Link from 'next/link';
import './globals.css';
import { Providers } from './providers';

export const metadata = { title: 'Rowan', description: 'Agent session control room' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <header className="flex items-center gap-4 border-b border-[var(--color-border)] px-6 py-3">
            <Link href="/" className="font-semibold tracking-tight">rowan</Link>
            <nav className="flex gap-4 text-sm text-[var(--color-muted)]">
              <Link href="/">Dashboard</Link>
              <Link href="/agents">Agents</Link>
            </nav>
            <Link
              href="/sessions/new"
              className="ml-auto rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-black"
            >
              + New session
            </Link>
          </header>
          <main className="px-6 py-5">{children}</main>
        </Providers>
      </body>
    </html>
  );
}
