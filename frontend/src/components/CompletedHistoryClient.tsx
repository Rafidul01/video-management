'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import {
  downloadTasksSequentially,
  downloadTaskVideoToDevice,
  fetchCompletedHistory,
  TASK_STATUS_META,
  unlockBatch,
  type CompletedHistoryResponse,
  type HistoryBatch,
  type SheetCode,
  type VideoTask,
} from '../lib/api';
import { AppShell } from './AppShell';
import { CopyIconButton } from './CopyIconButton';

const FILTER_OPTIONS: Array<SheetCode | 'ALL'> = ['ALL', 'B1', 'B2', 'B3'];

function formatBatchDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatClosedAt(iso: string | null) {
  if (!iso) return 'Closed';
  return `Closed ${new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })}`;
}

export function CompletedHistoryClient({
  initialSheetFilter,
  initialData,
  initialOnline,
}: {
  initialSheetFilter: SheetCode | 'ALL';
  initialData: CompletedHistoryResponse | null;
  initialOnline: boolean;
}) {
  const router = useRouter();
  const [sheetFilter, setSheetFilter] = useState<SheetCode | 'ALL'>(initialSheetFilter);
  const [data, setData] = useState<CompletedHistoryResponse | null>(initialData);
  const [online, setOnline] = useState(initialOnline);
  const [searchQuery, setSearchQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadAllState, setDownloadAllState] = useState<{
    batchId: string;
    current: number;
    total: number;
  } | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  async function loadHistory(nextFilter: SheetCode | 'ALL') {
    setRefreshing(true);
    try {
      const next = await fetchCompletedHistory(nextFilter);
      setData(next);
      setOnline(true);
    } catch {
      setOnline(false);
    } finally {
      setRefreshing(false);
    }
  }

  function handleFilterChange(nextFilter: SheetCode | 'ALL') {
    setSheetFilter(nextFilter);
    const href = nextFilter === 'ALL' ? '/history' : `/history?sheet=${nextFilter}`;
    router.replace(href);
    void loadHistory(nextFilter);
  }

  async function handleUnlock(batch: HistoryBatch) {
    const confirmed = window.confirm(
      `Unlock ${batch.sheet.code} — ${formatBatchDate(batch.batchDate)} and move it back to the active sheet?`,
    );
    if (!confirmed) return;

    setBusyId(batch.id);
    try {
      await unlockBatch(batch.sheet.code, batch.id);
      await loadHistory(sheetFilter);
    } finally {
      setBusyId(null);
    }
  }

  async function handleDownloadToDevice(task: VideoTask) {
    setDownloadError(null);
    setDownloadingId(task.id);
    try {
      await downloadTaskVideoToDevice(task);
      await loadHistory(sheetFilter);
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : 'Failed to download video to device',
      );
    } finally {
      setDownloadingId(null);
    }
  }

  async function handleDownloadAll(batch: HistoryBatch) {
    if (batch.tasks.length === 0) return;

    downloadAbortRef.current?.abort();
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setDownloadError(null);

    const errors: string[] = [];
    await downloadTasksSequentially({
      tasks: batch.tasks,
      signal: controller.signal,
      onTaskStart: (task, idx, total) => {
        setDownloadingId(task.id);
        setDownloadAllState({
          batchId: batch.id,
          current: idx + 1,
          total,
        });
      },
      onTaskSuccess: async () => {
        await loadHistory(sheetFilter);
      },
      onTaskError: (task, message) => {
        errors.push(`Slot #${task.slotIndex}: ${message}`);
      },
    });

    if (downloadAbortRef.current === controller) {
      downloadAbortRef.current = null;
    }
    setDownloadingId(null);
    setDownloadAllState(null);

    if (errors.length > 0) {
      setDownloadError(`Some downloads failed (${errors.join('; ')})`);
    }
  }

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredBatches = (data?.batches ?? []).filter((batch) => {
    if (!normalizedQuery) return true;
    const dateLabel = formatBatchDate(batch.batchDate).toLowerCase();
    if (dateLabel.includes(normalizedQuery) || batch.sheet.code.toLowerCase().includes(normalizedQuery)) {
      return true;
    }
    return batch.tasks.some((task) =>
      [task.postUrl, task.tagline ?? '', task.caption ?? '', task.pin ?? '']
        .join(' ')
        .toLowerCase()
        .includes(normalizedQuery),
    );
  });

  return (
    <AppShell backendOnline={online}>
      <div className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-white">
              Completed History
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Closed day sheets ordered by most recently closed first.
            </p>
          </div>

          <button
            type="button"
            onClick={() => loadHistory(sheetFilter)}
            disabled={refreshing}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </header>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {FILTER_OPTIONS.map((option) => {
              const active = sheetFilter === option;
              return (
                <button
                  key={option}
                  type="button"
                  onClick={() => handleFilterChange(option)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-950 text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  {option === 'ALL' ? 'All Sheets' : `Board ${option}`}
                </button>
              );
            })}
          </div>

          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search date, link, tagline, caption, or pin..."
            className="min-w-64 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none sm:max-w-sm"
          />
        </div>

        {downloadError && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            <span>Download failed: {downloadError}</span>
            <button
              type="button"
              onClick={() => setDownloadError(null)}
              className="shrink-0 text-rose-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {!data ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-6 text-xs text-amber-200">
            Unable to load completed history. Ensure PostgreSQL is running and the Express backend is listening on port 4000.
          </div>
        ) : filteredBatches.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center">
            <h2 className="text-sm font-semibold text-white">
              No closed day sheets yet
            </h2>
            <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">
              When you close a day sheet from B1, B2, or B3, it moves here automatically with the most recently closed day at the top.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {filteredBatches.map((batch) => (
              <section
                key={batch.id}
                className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="rounded-md bg-indigo-500/15 px-2 py-0.5 text-xs font-semibold text-indigo-300 ring-1 ring-indigo-500/30">
                      {batch.sheet.code}
                    </span>
                    <span className="text-sm font-semibold text-white">
                      {formatBatchDate(batch.batchDate)}
                    </span>
                    <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-medium text-slate-300">
                      {batch.filledCount} / {batch.dailyQuota} slots
                    </span>
                    <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 ring-1 ring-emerald-500/30">
                      {formatClosedAt(batch.closedAt)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {batch.tasks.length > 0 &&
                      (downloadAllState?.batchId === batch.id ? (
                        <button
                          type="button"
                          onClick={() => downloadAbortRef.current?.abort()}
                          className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/25"
                        >
                          Stop Download ({downloadAllState.current}/{downloadAllState.total})
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={downloadAllState !== null || downloadingId !== null}
                          onClick={() => handleDownloadAll(batch)}
                          title="Download all videos in this day one by one (1, then 2, ...)"
                          className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
                        >
                          Download All
                        </button>
                      ))}
                    <Link
                      href={`/sheets/${batch.sheet.code}`}
                      className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
                    >
                      Open {batch.sheet.code}
                    </Link>
                    <button
                      type="button"
                      disabled={busyId === batch.id}
                      onClick={() => handleUnlock(batch)}
                      className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                    >
                      Unlock to Active
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[840px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 bg-rose-950/40 text-[11px] font-semibold tracking-wider text-rose-200 uppercase">
                        <th className="w-12 px-3 py-2.5">#</th>
                        <th className="w-64 px-3 py-2.5">Post Links</th>
                        <th className="px-3 py-2.5">taglines</th>
                        <th className="px-3 py-2.5">Caption</th>
                        <th className="w-48 px-3 py-2.5">pin</th>
                        <th className="w-40 px-3 py-2.5">Status</th>
                        <th className="w-28 px-3 py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {batch.tasks.map((task) => {
                        const isFaulty = task.status === 'REJECTED';
                        return (
                          <tr
                            key={task.id}
                            className={`transition ${
                              isFaulty
                                ? 'bg-rose-950/45 hover:bg-rose-950/60'
                                : 'hover:bg-slate-800/40'
                            }`}
                          >
                            <td className="px-3 py-2.5 font-mono text-slate-400">
                              {task.slotIndex}
                            </td>
                            <td className="max-w-64 px-3 py-2.5">
                              <div className="flex items-center gap-2">
                                <a
                                  href={task.postUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={task.postUrl}
                                  className="truncate text-sky-400 hover:underline"
                                >
                                  {task.postUrl}
                                </a>
                                <CopyIconButton text={task.postUrl} label="Copy link" />
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-slate-200">
                              <div className="flex items-start justify-between gap-1.5">
                                <span>
                                  {task.tagline ?? <span className="text-slate-600 italic">—</span>}
                                </span>
                                {task.tagline && (
                                  <CopyIconButton text={task.tagline} label="Copy tagline" />
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-slate-200">
                              <div className="flex items-start justify-between gap-1.5">
                                <span>
                                  {task.caption ?? <span className="text-slate-600 italic">—</span>}
                                </span>
                                {task.caption && (
                                  <CopyIconButton text={task.caption} label="Copy caption" />
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-slate-200">
                              <div className="flex items-start justify-between gap-1.5">
                                <span>
                                  {task.pin ?? <span className="text-slate-600 italic">—</span>}
                                </span>
                                {task.pin && (
                                  <CopyIconButton text={task.pin} label="Copy title (pin)" />
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              <span
                                className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-medium capitalize ${TASK_STATUS_META[task.status].badgeClass}`}
                              >
                                {TASK_STATUS_META[task.status].label}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <button
                                type="button"
                                disabled={downloadingId === task.id}
                                onClick={() => handleDownloadToDevice(task)}
                                className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                              >
                                {downloadingId === task.id ? 'Downloading...' : 'Download'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}
