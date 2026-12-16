'use client';

import { useRef, useState } from 'react';
import {
  analyzeTask,
  analyzeTasksSequentially,
  closeBatch,
  deleteDayBatch,
  deleteTaskAndShift,
  downloadTasksSequentially,
  downloadTaskVideoToDevice,
  getMediaFrameUrl,
  retryTaskDownload,
  unlockBatch,
  updateTask,
  type DailyBatchWithSlots,
  type SheetCode,
  type TaskStatus,
  type VideoTask,
} from '../lib/api';
import { ConfirmModal } from './ConfirmModal';
import { CopyIconButton } from './CopyIconButton';
import { MediaPreviewModal } from './MediaPreviewModal';
import { StatusBadgeDropdown } from './StatusBadgeDropdown';
import { TaskReviewDrawer } from './TaskReviewDrawer';

function formatBatchDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function BatchTable({
  sheetCode,
  batches,
  analyzingTaskIds = [],
  statusFilter,
  searchQuery,
  onMutated,
  onDayClosed,
}: {
  sheetCode: SheetCode;
  batches: DailyBatchWithSlots[];
  analyzingTaskIds?: string[];
  statusFilter: TaskStatus | 'ALL';
  searchQuery: string;
  onMutated: () => void;
  onDayClosed?: (batchDate: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadAllState, setDownloadAllState] = useState<{
    batchId: string;
    current: number;
    total: number;
  } | null>(null);
  const [analyzeAllState, setAnalyzeAllState] = useState<{
    batchId: string;
    current: number;
    total: number;
  } | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [previewTask, setPreviewTask] = useState<VideoTask | null>(null);
  const [reviewTask, setReviewTask] = useState<VideoTask | null>(null);
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: 'task'; task: VideoTask }
    | { kind: 'day'; batch: DailyBatchWithSlots }
    | null
  >(null);
  const [editing, setEditing] = useState<{
    taskId: string;
    field: 'tagline' | 'caption' | 'pin';
    value: string;
  } | null>(null);

  async function handleStatusChange(taskId: string, status: TaskStatus) {
    setBusyId(taskId);
    try {
      await updateTask(taskId, { status });
      onMutated();
    } finally {
      setBusyId(null);
    }
  }

  async function saveInlineEdit() {
    if (!editing) return;
    setBusyId(editing.taskId);
    try {
      await updateTask(editing.taskId, {
        [editing.field]: editing.value.trim() || null,
      });
      setEditing(null);
      onMutated();
    } finally {
      setBusyId(null);
    }
  }

  async function handleRetryDownload(taskId: string) {
    setBusyId(taskId);
    try {
      await retryTaskDownload(taskId);
      onMutated();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDownloadToDevice(task: VideoTask) {
    setActionError(null);
    setDownloadingId(task.id);
    try {
      await downloadTaskVideoToDevice(task);
      onMutated();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to download video to device',
      );
    } finally {
      setDownloadingId(null);
    }
  }

  async function handleDownloadAll(batch: DailyBatchWithSlots) {
    const tasksToDownload = batch.slots.filter((t): t is VideoTask => t !== null);
    if (tasksToDownload.length === 0) return;

    downloadAbortRef.current?.abort();
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setActionError(null);

    const errors: string[] = [];
    await downloadTasksSequentially({
      tasks: tasksToDownload,
      signal: controller.signal,
      onTaskStart: (task, idx, total) => {
        setDownloadingId(task.id);
        setDownloadAllState({
          batchId: batch.id,
          current: idx + 1,
          total,
        });
      },
      onTaskSuccess: () => {
        onMutated();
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
      setActionError(`Some downloads failed (${errors.join('; ')})`);
    }
  }

  function handleStopDownloadAll() {
    downloadAbortRef.current?.abort();
  }

  async function handleAnalyzeTask(task: VideoTask) {
    setActionError(null);
    setAnalyzingId(task.id);
    try {
      const res = await analyzeTask(task.id);
      if (reviewTask?.id === task.id) {
        setReviewTask(res.task);
      }
      onMutated();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'AI analysis failed');
    } finally {
      setAnalyzingId(null);
    }
  }

  async function handleAnalyzeAll(batch: DailyBatchWithSlots) {
    const tasksToAnalyze = batch.slots.filter(
      (t): t is VideoTask =>
        t !== null &&
        t.status !== 'READY_FOR_REVIEW' &&
        t.status !== 'APPROVED' &&
        t.status !== 'SCHEDULED' &&
        t.status !== 'REJECTED',
    );
    if (tasksToAnalyze.length === 0) {
      setActionError('All clips in this day are already analyzed or finalized.');
      return;
    }

    analyzeAbortRef.current?.abort();
    const controller = new AbortController();
    analyzeAbortRef.current = controller;
    setActionError(null);

    const errors: string[] = [];
    await analyzeTasksSequentially({
      tasks: tasksToAnalyze,
      signal: controller.signal,
      onTaskStart: (task, idx, total) => {
        setAnalyzingId(task.id);
        setAnalyzeAllState({
          batchId: batch.id,
          current: idx + 1,
          total,
        });
      },
      onTaskSuccess: () => {
        onMutated();
      },
      onTaskError: (task, message) => {
        errors.push(`Slot #${task.slotIndex}: ${message}`);
      },
    });

    if (analyzeAbortRef.current === controller) {
      analyzeAbortRef.current = null;
    }
    setAnalyzingId(null);
    setAnalyzeAllState(null);

    if (errors.length > 0) {
      setActionError(`Some analyses failed (${errors.join('; ')})`);
    }
  }

  function handleStopAnalyzeAll() {
    analyzeAbortRef.current?.abort();
  }

  function requestDeleteTask(task: VideoTask) {
    setDeleteError(null);
    setPendingDelete({ kind: 'task', task });
  }

  function requestDeleteDay(batch: DailyBatchWithSlots) {
    setDeleteError(null);
    setPendingDelete({ kind: 'day', batch });
  }

  async function confirmDelete() {
    if (!pendingDelete) return;

    const targetId =
      pendingDelete.kind === 'task' ? pendingDelete.task.id : pendingDelete.batch.id;
    setBusyId(targetId);
    setDeleteError(null);

    try {
      if (pendingDelete.kind === 'task') {
        await deleteTaskAndShift(pendingDelete.task.id);
      } else {
        await deleteDayBatch(sheetCode, pendingDelete.batch.id);
      }
      setPendingDelete(null);
      onMutated();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusyId(null);
    }
  }

  async function handleCloseDay(batch: DailyBatchWithSlots) {
    const confirmed = window.confirm(
      `Close ${formatBatchDate(batch.batchDate)} and move it to Completed History?\n\nTasks in a closed batch are locked and will no longer shift when future tasks are edited.`,
    );
    if (!confirmed) return;

    setBusyId(batch.id);
    try {
      await closeBatch(sheetCode, batch.id);
      onDayClosed?.(batch.batchDate);
      onMutated();
    } finally {
      setBusyId(null);
    }
  }

  async function handleUnlockDay(batchId: string) {
    const confirmed = window.confirm(
      'Unlock this day batch? Tasks in this batch can be edited or deleted (with cascading shift) again.',
    );
    if (!confirmed) return;

    setBusyId(batchId);
    try {
      await unlockBatch(sheetCode, batchId);
      onMutated();
    } finally {
      setBusyId(null);
    }
  }

  const normalizedQuery = searchQuery.trim().toLowerCase();

  return (
    <div className="space-y-6">
      {actionError && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="shrink-0 text-rose-300 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}
      {batches.map((batch, batchIdx) => {
        const visibleSlots = batch.slots.map((task, idx) => ({
          slotNumber: idx + 1,
          task,
        }));

        const filteredSlots = visibleSlots.filter(({ task }) => {
          if (!task) {
            return statusFilter === 'ALL' && !normalizedQuery;
          }
          if (statusFilter !== 'ALL' && task.status !== statusFilter) {
            return false;
          }
          if (normalizedQuery) {
            const haystack = [
              task.postUrl,
              task.tagline ?? '',
              task.caption ?? '',
              task.pin ?? '',
            ]
              .join(' ')
              .toLowerCase();
            return haystack.includes(normalizedQuery);
          }
          return true;
        });

        return (
          <section
            key={batch.id}
            className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-4 py-3">
              <div className="flex items-center gap-3">
                <span className="text-sm font-semibold text-white">
                  {batchIdx === 0 ? 'Active Day' : `Day ${batchIdx + 1}`} —{' '}
                  {formatBatchDate(batch.batchDate)}
                </span>
                <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-medium text-slate-300">
                  {batch.filledCount} / {batch.dailyQuota} slots
                </span>
                {batch.isClosed && (
                  <span className="rounded-full bg-slate-700 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                    Closed
                  </span>
                )}
              </div>

              {batch.isClosed ? (
                <button
                  type="button"
                  disabled={busyId === batch.id}
                  onClick={() => handleUnlockDay(batch.id)}
                  className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                >
                  Unlock Day
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {batch.filledCount > 0 &&
                    (downloadAllState?.batchId === batch.id ? (
                      <button
                        type="button"
                        onClick={handleStopDownloadAll}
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
                  {batch.filledCount > 0 && (() => {
                    const batchHasQueuedAi = batch.slots.some(
                      (slotTask) => slotTask !== null && analyzingTaskIds.includes(slotTask.id),
                    );
                    if (analyzeAllState?.batchId === batch.id) {
                      return (
                        <button
                          type="button"
                          onClick={handleStopAnalyzeAll}
                          className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/25"
                        >
                          Stop Analyze ({analyzeAllState.current}/{analyzeAllState.total})
                        </button>
                      );
                    }
                    return (
                      <button
                        type="button"
                        disabled={
                          busyId === batch.id ||
                          analyzeAllState !== null ||
                          analyzingId !== null ||
                          batchHasQueuedAi
                        }
                        onClick={() => handleAnalyzeAll(batch)}
                        title="Analyze all pending clips in this day one by one (1, then 2, ...)"
                        className="rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-xs font-medium text-indigo-300 hover:bg-indigo-500/25 disabled:opacity-50"
                      >
                        {batchHasQueuedAi ? 'Analyzing Day...' : 'Analyze All'}
                      </button>
                    );
                  })()}
                  {batch.filledCount > 0 && (
                    <button
                      type="button"
                      disabled={busyId === batch.id}
                      onClick={() => handleCloseDay(batch)}
                      className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-50"
                    >
                      Close Day
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyId === batch.id}
                    onClick={() => requestDeleteDay(batch)}
                    className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    Delete Day
                  </button>
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[920px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-rose-950/40 text-[11px] font-semibold tracking-wider text-rose-200 uppercase">
                    <th className="w-12 px-3 py-2.5">#</th>
                    <th className="w-64 px-3 py-2.5">Post Links</th>
                    <th className="px-3 py-2.5">taglines</th>
                    <th className="px-3 py-2.5">Caption</th>
                    <th className="w-48 px-3 py-2.5">pin</th>
                    <th className="w-44 px-3 py-2.5">Status</th>
                    <th className="w-64 px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredSlots.map(({ slotNumber, task }) => {
                    if (!task) {
                      return (
                        <tr
                          key={`empty-${batch.id}-${slotNumber}`}
                          className="bg-slate-950/30 text-slate-600"
                        >
                          <td className="px-3 py-2.5 font-mono">{slotNumber}</td>
                          <td colSpan={6} className="px-3 py-2.5 italic">
                            Empty quota slot
                          </td>
                        </tr>
                      );
                    }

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
                          {slotNumber}
                        </td>

                        <td className="max-w-64 px-3 py-2.5">
                          <div className="flex items-center gap-2">
                            {task.selectedFramePath && (
                              <button
                                type="button"
                                onClick={() => setPreviewTask(task)}
                                title="Preview video & frames"
                                className="shrink-0 overflow-hidden rounded border border-slate-700 hover:border-indigo-400"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={getMediaFrameUrl(task.selectedFramePath)}
                                  alt="Frame preview"
                                  className="h-7 w-7 object-cover"
                                />
                              </button>
                            )}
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
                          {task.downloadError && (
                            <div className="mt-1 flex items-center gap-2 text-[10px] text-rose-300">
                              <span className="truncate" title={task.downloadError}>
                                {task.downloadError}
                              </span>
                              <button
                                type="button"
                                disabled={busyId === task.id}
                                onClick={() => handleRetryDownload(task.id)}
                                className="shrink-0 rounded bg-rose-500/20 px-1.5 py-0.5 font-medium text-rose-200 hover:bg-rose-500/30"
                              >
                                Retry
                              </button>
                            </div>
                          )}
                        </td>

                        {(['tagline', 'caption', 'pin'] as const).map((field) => {
                          const isEditingThis =
                            editing?.taskId === task.id && editing.field === field;
                          const val = task[field];

                          return (
                            <td key={field} className="px-3 py-2.5 align-top">
                              {isEditingThis ? (
                                <div className="flex items-center gap-1.5">
                                  <input
                                    autoFocus
                                    value={editing.value}
                                    onChange={(e) =>
                                      setEditing({ ...editing, value: e.target.value })
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') saveInlineEdit();
                                      if (e.key === 'Escape') setEditing(null);
                                    }}
                                    className="w-full rounded border border-indigo-500 bg-slate-950 px-2 py-1 text-xs text-white outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={saveInlineEdit}
                                    className="rounded bg-indigo-600 px-2 py-1 text-[10px] text-white"
                                  >
                                    Save
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-start gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditing({
                                        taskId: task.id,
                                        field,
                                        value: val ?? '',
                                      })
                                    }
                                    className="min-w-0 flex-1 rounded px-1 py-0.5 text-left hover:bg-slate-800/70"
                                  >
                                    {val ? (
                                      <span className="line-clamp-2 text-slate-200">
                                        {val}
                                      </span>
                                    ) : (
                                      <span className="text-slate-600 italic">
                                        Click to add {field}
                                      </span>
                                    )}
                                  </button>
                                  {val && (
                                    <CopyIconButton
                                      text={val}
                                      label={`Copy ${field === 'pin' ? 'title (pin)' : field}`}
                                    />
                                  )}
                                </div>
                              )}
                            </td>
                          );
                        })}

                        <td className="px-3 py-2.5">
                          <StatusBadgeDropdown
                            value={task.status}
                            disabled={busyId === task.id}
                            onChange={(nextStatus) =>
                              handleStatusChange(task.id, nextStatus)
                            }
                          />
                          {task.aiRawResponse?.needsContext && (
                            <button
                              type="button"
                              onClick={() => setReviewTask(task)}
                              className="mt-1 block text-[10px] font-medium text-amber-300 hover:underline"
                            >
                              Needs scene/title hint
                            </button>
                          )}
                        </td>

                        <td className="px-3 py-2.5 text-right">
                          {(() => {
                            const isAnalyzing =
                              analyzingId === task.id || analyzingTaskIds.includes(task.id);
                            return (
                              <div className="flex flex-wrap items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  disabled={isAnalyzing}
                                  onClick={() => handleAnalyzeTask(task)}
                                  title="Identify Movie/TV and generate tagline, caption, and pin"
                                  className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-[11px] font-medium text-indigo-300 hover:bg-indigo-500/25 disabled:opacity-50"
                                >
                                  {isAnalyzing ? 'Analyzing...' : 'Analyze'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setReviewTask(task)}
                                  title="Review AI options, edit copy, and confirm pin"
                                  className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
                                >
                                  Review
                                </button>
                                <button
                                  type="button"
                                  disabled={downloadingId === task.id}
                                  onClick={() => handleDownloadToDevice(task)}
                                  title="Download MP4 to your device"
                                  className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                                >
                                  {downloadingId === task.id ? 'Downloading...' : 'Download'}
                                </button>
                                {!batch.isClosed && (
                                  <button
                                    type="button"
                                    disabled={busyId === task.id}
                                    onClick={() => requestDeleteTask(task)}
                                    className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                                  >
                                    Delete
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}

      <ConfirmModal
        open={pendingDelete !== null}
        title={
          pendingDelete?.kind === 'task'
            ? `Delete link at slot #${pendingDelete.task.slotIndex}?`
            : pendingDelete
              ? `Delete ${formatBatchDate(pendingDelete.batch.batchDate)}?`
              : ''
        }
        description={
          pendingDelete?.kind === 'task'
            ? "All subsequent links (and the next day's first link) will automatically shift up to fill this slot."
            : pendingDelete
              ? `This will permanently delete all ${pendingDelete.batch.filledCount} link(s) in this day sheet at once and remove the day.`
              : ''
        }
        details={
          pendingDelete?.kind === 'task' ? pendingDelete.task.postUrl : undefined
        }
        confirmLabel={pendingDelete?.kind === 'task' ? 'Delete Link' : 'Delete Day'}
        variant="danger"
        busy={
          pendingDelete !== null &&
          busyId ===
            (pendingDelete.kind === 'task'
              ? pendingDelete.task.id
              : pendingDelete.batch.id)
        }
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => {
          setPendingDelete(null);
          setDeleteError(null);
        }}
      />

      <MediaPreviewModal
        task={previewTask}
        onClose={() => setPreviewTask(null)}
        onUpdated={(updated) => {
          setPreviewTask(updated);
          onMutated();
        }}
      />

      <TaskReviewDrawer
        task={reviewTask}
        onClose={() => setReviewTask(null)}
        onUpdated={(updated) => {
          setReviewTask(updated);
          onMutated();
        }}
      />
    </div>
  );
}
