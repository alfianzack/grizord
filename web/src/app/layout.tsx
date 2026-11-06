import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from './providers';

export const metadata = { title: 'Grid Agent', description: 'Agent session control room' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <main className="px-6 py-5">{children}</main>
        </Providers>
      </body>
    </html>
  );
}
