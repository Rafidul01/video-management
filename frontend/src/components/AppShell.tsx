'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import type { SheetCode } from '../lib/api';

const SHEET_NAV: Array<{ code: SheetCode; quota: number; label: string }> = [
  { code: 'B1', quota: 20, label: 'Board B1' },
  { code: 'B2', quota: 20, label: 'Board B2' },
  { code: 'B3', quota: 10, label: 'Board B3' },
];

export function AppShell({
  children,
  backendOnline = true,
}: {
  children: ReactNode;
  backendOnline?: boolean;
}) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 lg:flex">
      <aside className="border-b border-slate-800/80 bg-slate-900/60 lg:min-h-screen lg:w-64 lg:shrink-0 lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between px-5 py-5 lg:block">
          <div>
            <Link href="/" className="text-lg font-semibold tracking-tight text-white">
              ClipsManager
            </Link>
            <p className="mt-0.5 text-xs text-slate-400">
              Daily Quota: 50 videos / day
            </p>
          </div>
          <span
            className={`mt-0 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium lg:mt-3 ${
              backendOnline
                ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
                : 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                backendOnline ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            {backendOnline ? 'API Connected' : 'API / DB Offline'}
          </span>
        </div>

        <nav className="flex gap-1 overflow-x-auto px-3 pb-3 lg:flex-col lg:gap-1 lg:px-3 lg:py-2">
          <Link
            href="/"
            className={`flex shrink-0 items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition ${
              pathname === '/'
                ? 'bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-500/30'
                : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
            }`}
          >
            <span>Dashboard</span>
            <span className="text-xs text-slate-500">All</span>
          </Link>

          <Link
            href="/history"
            className={`flex shrink-0 items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition ${
              pathname === '/history'
                ? 'bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-500/30'
                : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
            }`}
          >
            <span>Completed History</span>
            <span className="text-xs text-slate-500">Closed</span>
          </Link>

          <div className="hidden px-3 pt-4 pb-1 text-[11px] font-semibold tracking-wider text-slate-500 uppercase lg:block">
            Delivery Sheets
          </div>

          {SHEET_NAV.map((item) => {
            const href = `/sheets/${item.code}`;
            const active = pathname === href;
            return (
              <Link
                key={item.code}
                href={href}
                className={`flex shrink-0 items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition ${
                  active
                    ? 'bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-500/30'
                    : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                }`}
              >
                <span>{item.label}</span>
                <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-400">
                  {item.quota}/day
                </span>
              </Link>
            );
          })}
        </nav>
      </aside>

      <main className="min-w-0 flex-1 px-4 py-6 sm:px-8 lg:py-8">{children}</main>
    </div>
  );
}
