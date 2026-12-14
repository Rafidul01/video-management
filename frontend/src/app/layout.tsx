import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Video Manage',
  description: 'Daily TikTok video queue, AI identification, and delivery sheets (B1, B2, B3)',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-950 text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}
