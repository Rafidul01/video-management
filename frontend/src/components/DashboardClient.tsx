'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  fetchDashboardOverview,
  TASK_STATUS_LIST,
  TASK_STATUS_META,
  type DashboardOverview,
  type SheetCode,
} from '../lib/api';
import { AppShell } from './AppShell';
import { BulkPasteModal } from './BulkPasteModal';

const EMPTY_OVERVIEW: DashboardOverview = {
  today: new Date().toISOString(),
  totals: {
    dailyTarget: 50,
    todayFilled: 0,
    totalQueued: 0,
    readyForReview: 0,
    needAdjustment: 0,
    rejected: 0,
    approvedAndScheduled: 0,
  },
  sheets: [
    {
      id: 'B1',
      code: 'B1',
      name: 'Board B1',
      dailyQuota: 20,
      todayFilled: 0,
      todayDate: new Date().toISOString(),
      totalQueued: 0,
      openBatchesCount: 0,
      statusCounts: {
        PENDING: 0,
        DOWNLOADING: 0,
        DOWNLOADED: 0,
        READY_FOR_REVIEW: 0,
        NEED_ADJUSTMENT: 0,
        REJECTED: 0,
        APPROVED: 0,
        SCHEDULED: 0,
      },
    },
    {
      id: 'B2',
      code: 'B2',
      name: 'Board B2',
      dailyQuota: 20,
      todayFilled: 0,
      todayDate: new Date().toISOString(),
      totalQueued: 0,
      openBatchesCount: 0,
      statusCounts: {
        PENDING: 0,
        DOWNLOADING: 0,
        DOWNLOADED: 0,
        READY_FOR_REVIEW: 0,
        NEED_ADJUSTMENT: 0,
        REJECTED: 0,
        APPROVED: 0,
        SCHEDULED: 0,
      },
    },
    {
      id: 'B3',
      code: 'B3',
      name: 'Board B3',
      dailyQuota: 10,
      todayFilled: 0,
      todayDate: new Date().toISOString(),
      totalQueued: 0,
      openBatchesCount: 0,
      statusCounts: {
        PENDING: 0,
        DOWNLOADING: 0,
        DOWNLOADED: 0,
        READY_FOR_REVIEW: 0,
        NEED_ADJUSTMENT: 0,
        REJECTED: 0,
        APPROVED: 0,
        SCHEDULED: 0,
      },
    },
  ],
  attentionTasks: [],
};

export function DashboardClient({
  initialData,
  initialOnline,
}: {
  initialData: DashboardOverview | null;
  initialOnline: boolean;
}) {
  const [data, setData] = useState<DashboardOverview>(
    initialData ?? EMPTY_OVERVIEW,
  );
  const [online, setOnline] = useState(initialOnline);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalSheet, setModalSheet] = useState<SheetCode>('B1');
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    try {
      const next = await fetchDashboardOverview();
      setData(next);
      setOnline(true);
    } catch {
      setOnline(false);
    } finally {
      setRefreshing(false);
    }
  }

  function openAddModal(code: SheetCode) {
    setModalSheet(code);
    setModalOpen(true);
  }

  const todayPercent =
    data.totals.dailyTarget > 0
      ? Math.min(
          100,
          Math.round((data.totals.todayFilled / data.totals.dailyTarget) * 100),
        )
      : 0;

  return (
    <AppShell backendOnline={online}>
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-white">
              Operations Dashboard
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Monitor daily delivery quotas across B1 (20), B2 (20), and B3 (10)
              and queue incoming TikTok clips.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={refresh}
              disabled={refreshing}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              {refreshing ? 'Refreshing...' : 'Refresh'}
            </button>
            <button
              type="button"
              onClick={() => openAddModal('B1')}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
            >
              + Bulk Paste Links
            </button>
          </div>
        </header>

        {!online && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            Backend API or PostgreSQL is offline. Start PostgreSQL, run{' '}
            <code className="rounded bg-black/30 px-1.5 py-0.5">
              npx prisma migrate dev
            </code>{' '}
            and{' '}
            <code className="rounded bg-black/30 px-1.5 py-0.5">
              npm run prisma:seed
            </code>
            , then start Express on port 4000.
          </div>
        )}

        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs font-medium text-slate-400">
              Today&apos;s Delivery Fill
            </p>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-semibold text-white">
                {data.totals.todayFilled} / {data.totals.dailyTarget}
              </span>
              <span className="text-xs font-medium text-indigo-300">
                {todayPercent}%
              </span>
            </div>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-indigo-500 transition-all"
                style={{ width: `${todayPercent}%` }}
              />
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs font-medium text-slate-400">
              Total Active Queue
            </p>
            <p className="mt-2 text-2xl font-semibold text-white">
              {data.totals.totalQueued}
            </p>
            <p className="mt-2 text-xs text-slate-500">
              Links scheduled across active days
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs font-medium text-slate-400">
              Ready / Needs Adjustment
            </p>
            <p className="mt-2 text-2xl font-semibold text-amber-300">
              {data.totals.readyForReview + data.totals.needAdjustment}
            </p>
            <p className="mt-2 text-xs text-slate-500">
              {data.totals.readyForReview} review • {data.totals.needAdjustment}{' '}
              adjust • {data.totals.rejected} rejected
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs font-medium text-slate-400">
              Approved &amp; Scheduled
            </p>
            <p className="mt-2 text-2xl font-semibold text-emerald-300">
              {data.totals.approvedAndScheduled}
            </p>
            <p className="mt-2 text-xs text-slate-500">
              Cleared for daily publishing
            </p>
          </div>
        </section>

        <section className="grid gap-4 lg:grid-cols-3">
          {data.sheets.map((sheet) => {
            const pct =
              sheet.dailyQuota > 0
                ? Math.min(
                    100,
                    Math.round((sheet.todayFilled / sheet.dailyQuota) * 100),
                  )
                : 0;

            return (
              <div
                key={sheet.code}
                className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-5"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="text-lg font-semibold text-white">
                        {sheet.code}
                      </h2>
                      <p className="text-xs text-slate-400">{sheet.name}</p>
                    </div>
                    <span className="rounded-md bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200">
                      {sheet.dailyQuota} / day
                    </span>
                  </div>

                  <div className="mt-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400">Today&apos;s batch</span>
                      <span className="font-medium text-slate-200">
                        {sheet.todayFilled} / {sheet.dailyQuota} slots
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <p className="mt-2 text-xs text-slate-500">
                      {sheet.totalQueued} total queued across{' '}
                      {sheet.openBatchesCount} open day(s)
                    </p>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {TASK_STATUS_LIST.map((status) => {
                      const count = sheet.statusCounts[status];
                      if (!count) return null;
                      return (
                        <span
                          key={status}
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium capitalize ${TASK_STATUS_META[status].badgeClass}`}
                        >
                          {TASK_STATUS_META[status].label}: {count}
                        </span>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-5 flex items-center gap-2 border-t border-slate-800 pt-4">
                  <Link
                    href={`/sheets/${sheet.code}`}
                    className="flex-1 rounded-lg bg-slate-800 px-3 py-2 text-center text-xs font-medium text-white hover:bg-slate-700"
                  >
                    Open Sheet
                  </Link>
                  <button
                    type="button"
                    onClick={() => openAddModal(sheet.code)}
                    className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-2 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20"
                  >
                    + Add Links
                  </button>
                </div>
              </div>
            );
          })}
        </section>

        <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
          <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Review &amp; Faulty Link Queue
              </h2>
              <p className="text-xs text-slate-400">
                Tasks in Ready for Review, Need Adjustment, or Rejected across
                all sheets.
              </p>
            </div>
          </div>

          {data.attentionTasks.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-slate-500">
              No pending items needing review or adjustment right now.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/50 text-[11px] font-semibold text-slate-400 uppercase">
                    <th className="px-4 py-2.5">Sheet</th>
                    <th className="px-4 py-2.5">Slot</th>
                    <th className="px-4 py-2.5">Post Link</th>
                    <th className="px-4 py-2.5">pin</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Go</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {data.attentionTasks.map((task) => (
                    <tr key={task.id} className="hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-semibold text-white">
                        {task.sheet.code}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-400">
                        #{task.slotIndex}
                      </td>
                      <td className="max-w-72 truncate px-4 py-2.5 text-sky-400">
                        <a href={task.postUrl} target="_blank" rel="noreferrer">
                          {task.postUrl}
                        </a>
                      </td>
                      <td className="px-4 py-2.5 text-slate-300">
                        {task.pin ?? (
                          <span className="text-slate-600 italic">Unpinned</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium capitalize ${TASK_STATUS_META[task.status].badgeClass}`}
                        >
                          {TASK_STATUS_META[task.status].label}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Link
                          href={`/sheets/${task.sheet.code}`}
                          className="text-indigo-400 hover:underline"
                        >
                          Open {task.sheet.code} →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <BulkPasteModal
        key={modalSheet}
        open={modalOpen}
        defaultSheet={modalSheet}
        onClose={() => setModalOpen(false)}
        onSuccess={() => {
          refresh();
        }}
      />
    </AppShell>
  );
}
