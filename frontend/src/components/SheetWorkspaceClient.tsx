'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  fetchSheetBatches,
  rebalanceSheet,
  TASK_STATUS_LIST,
  TASK_STATUS_META,
  type SheetBatchesResponse,
  type SheetCode,
  type TaskStatus,
} from '../lib/api';
import { AppShell } from './AppShell';
import { BatchTable } from './BatchTable';
import { BulkPasteModal } from './BulkPasteModal';

export function SheetWorkspaceClient({
  sheetCode,
  initialData,
  initialOnline,
}: {
  sheetCode: SheetCode;
  initialData: SheetBatchesResponse | null;
  initialOnline: boolean;
}) {
  const [data, setData] = useState<SheetBatchesResponse | null>(initialData);
  const [online, setOnline] = useState(initialOnline);
  const [modalOpen, setModalOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<TaskStatus | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [closedNotice, setClosedNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const next = await fetchSheetBatches(sheetCode);
      setData(next);
      setOnline(true);
    } catch {
      setOnline(false);
    } finally {
      setBusy(false);
    }
  }, [sheetCode]);

  const hasActiveJobs =
    (data?.analyzingTaskIds?.length ?? 0) > 0 ||
    (data?.batches.some((batch) =>
      batch.slots.some(
        (task) => task !== null && task.status === 'DOWNLOADING',
      ),
    ) ??
      false);

  useEffect(() => {
    if (!hasActiveJobs) return;
    const timer = setInterval(() => {
      void refresh();
    }, 3000);
    return () => clearInterval(timer);
  }, [hasActiveJobs, refresh]);

  async function handleRebalance() {
    setBusy(true);
    try {
      await rebalanceSheet(sheetCode);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  const quota =
    data?.sheet.dailyQuota ?? (sheetCode === 'B3' ? 10 : 20);

  return (
    <AppShell backendOnline={online}>
      <div className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-semibold tracking-tight text-white">
                Board {sheetCode}
              </h1>
              <span className="rounded-full bg-indigo-500/15 px-3 py-0.5 text-xs font-medium text-indigo-300 ring-1 ring-indigo-500/30">
                {quota} videos / day
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              Overflow automatically spills to future days. Deleting a faulty
              link shifts subsequent links up.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={refresh}
              disabled={busy}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              {busy ? 'Refreshing...' : hasActiveJobs ? 'Syncing Pipeline...' : 'Refresh'}
            </button>
            <Link
              href={`/history?sheet=${sheetCode}`}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              Completed History
            </Link>
            <button
              type="button"
              onClick={handleRebalance}
              disabled={busy || !online}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              Compact / Rebalance
            </button>
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
            >
              + Add / Bulk Paste Links
            </button>
          </div>
        </header>

        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search link, tagline, caption, or pin..."
            className="min-w-60 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
          />

          <select
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as TaskStatus | 'ALL')
            }
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="ALL">All statuses</option>
            {TASK_STATUS_LIST.map((status) => (
              <option key={status} value={status}>
                {TASK_STATUS_META[status].label}
              </option>
            ))}
          </select>
        </div>

        {closedNotice && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
            <span>
              Day sheet ({closedNotice}) closed and moved to{' '}
              <Link
                href={`/history?sheet=${sheetCode}`}
                className="font-semibold underline hover:text-white"
              >
                Completed History →
              </Link>
            </span>
            <button
              type="button"
              onClick={() => setClosedNotice(null)}
              className="text-emerald-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {!data ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-6 text-xs text-amber-200">
            Unable to load {sheetCode} batches. Ensure PostgreSQL is running,
            migrations/seed are applied, and the Express backend is listening on
            port 4000.
          </div>
        ) : data.batches.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center">
            <h2 className="text-sm font-semibold text-white">
              No active day sheets for {sheetCode}
            </h2>
            <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">
              Empty days without links are automatically removed. Paste TikTok
              links to start a new day batch, or review closed days in Completed
              History.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
              >
                + Add / Bulk Paste Links
              </button>
              <Link
                href={`/history?sheet=${sheetCode}`}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                View Completed History
              </Link>
            </div>
          </div>
        ) : (
          <BatchTable
            sheetCode={sheetCode}
            batches={data.batches}
            analyzingTaskIds={data.analyzingTaskIds ?? []}
            statusFilter={statusFilter}
            searchQuery={searchQuery}
            onMutated={refresh}
            onDayClosed={(batchDate) => {
              const formatted = new Date(batchDate).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                timeZone: 'UTC',
              });
              setClosedNotice(formatted);
            }}
          />
        )}
      </div>

      <BulkPasteModal
        open={modalOpen}
        defaultSheet={sheetCode}
        lockSheet
        onClose={() => setModalOpen(false)}
        onSuccess={() => {
          refresh();
        }}
      />
    </AppShell>
  );
}
