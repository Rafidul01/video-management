export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export type SheetCode = 'B1' | 'B2' | 'B3';

export type TaskStatus =
  | 'PENDING'
  | 'DOWNLOADING'
  | 'DOWNLOADED'
  | 'READY_FOR_REVIEW'
  | 'NEED_ADJUSTMENT'
  | 'REJECTED'
  | 'APPROVED'
  | 'SCHEDULED';

export const TASK_STATUS_LIST: TaskStatus[] = [
  'PENDING',
  'DOWNLOADING',
  'DOWNLOADED',
  'READY_FOR_REVIEW',
  'NEED_ADJUSTMENT',
  'REJECTED',
  'APPROVED',
  'SCHEDULED',
];

export const TASK_STATUS_META: Record<
  TaskStatus,
  { label: string; badgeClass: string }
> = {
  PENDING: {
    label: 'pending',
    badgeClass: 'bg-slate-700/60 text-slate-200 ring-1 ring-slate-600/60',
  },
  DOWNLOADING: {
    label: 'downloading',
    badgeClass: 'bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30',
  },
  DOWNLOADED: {
    label: 'downloaded',
    badgeClass: 'bg-lime-500/20 text-lime-300 ring-1 ring-lime-500/40',
  },
  READY_FOR_REVIEW: {
    label: 'ready for review',
    badgeClass: 'bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-500/30',
  },
  NEED_ADJUSTMENT: {
    label: 'need adjustment',
    badgeClass: 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30',
  },
  REJECTED: {
    label: 'rejected',
    badgeClass: 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40',
  },
  APPROVED: {
    label: 'approved',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40',
  },
  SCHEDULED: {
    label: 'scheduled',
    badgeClass: 'bg-violet-500/20 text-violet-300 ring-1 ring-violet-500/40',
  },
};

export type AiCaptionOption = {
  text: string;
  approach: string;
  isBest: boolean;
  isTagline?: boolean;
};

export type AiAnalysisData = {
  title: string;
  mediaType: 'movie' | 'tv' | 'unknown';
  years: string;
  pin: string;
  confidence: number;
  needsContext: boolean;
  clarificationQuestion: string | null;
  detectedScene: string;
  detectedDialogue: string | null;
  tagline: string;
  captions: AiCaptionOption[];
  model: string;
  analyzedAt: string;
  tiktokTitle?: string | null;
};

export type VideoTask = {
  id: string;
  sheetId: string;
  batchId: string;
  slotIndex: number;
  postUrl: string;
  normalizedUrl: string;
  status: TaskStatus;
  videoPath: string | null;
  framePaths: string[];
  selectedFramePath: string | null;
  downloadError: string | null;
  tagline: string | null;
  caption: string | null;
  pin: string | null;
  notes: string | null;
  isTitleConfirmed: boolean;
  aiCandidateTitle: string | null;
  aiCandidateYear: string | null;
  aiConfidence: number | null;
  aiRawResponse: AiAnalysisData | null;
  createdAt: string;
  updatedAt: string;
};

export type DailyBatchWithSlots = {
  id: string;
  batchDate: string;
  isClosed: boolean;
  closedAt?: string | null;
  filledCount: number;
  dailyQuota: number;
  slots: Array<VideoTask | null>;
};

export type HistoryBatch = {
  id: string;
  sheet: SheetInfo;
  batchDate: string;
  isClosed: boolean;
  closedAt: string | null;
  filledCount: number;
  dailyQuota: number;
  tasks: VideoTask[];
};

export type CompletedHistoryResponse = {
  batches: HistoryBatch[];
};

export type SheetInfo = {
  id: string;
  code: SheetCode;
  name: string;
  dailyQuota: number;
};

export type SheetBatchesResponse = {
  sheet: SheetInfo;
  analyzingTaskIds?: string[];
  batches: DailyBatchWithSlots[];
};

export type DashboardSheetSummary = {
  id: string;
  code: SheetCode;
  name: string;
  dailyQuota: number;
  todayFilled: number;
  todayDate: string;
  totalQueued: number;
  openBatchesCount: number;
  statusCounts: Record<TaskStatus, number>;
};

export type AttentionTask = VideoTask & {
  sheet: { code: SheetCode };
  batch: { batchDate: string };
};

export type DashboardOverview = {
  today: string;
  totals: {
    dailyTarget: number;
    todayFilled: number;
    totalQueued: number;
    readyForReview: number;
    needAdjustment: number;
    rejected: number;
    approvedAndScheduled: number;
  };
  sheets: DashboardSheetSummary[];
  attentionTasks: AttentionTask[];
};

export type EnqueueLinksResponse = {
  previewOnly: boolean;
  sheetCode: SheetCode;
  dailyQuota: number;
  acceptedCount: number;
  currentOpenCount?: number;
  totalDaysSpanned?: number;
  invalidItems: Array<{ raw: string; reason: string }>;
  duplicateInInput: string[];
  duplicatesInSheet: string[];
  createdTasks: VideoTask[];
};

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    cache: 'no-store',
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody.error) message = errBody.error;
    } catch {
      // Ignore JSON parse failure
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export function fetchDashboardOverview(): Promise<DashboardOverview> {
  return apiRequest<DashboardOverview>('/api/sheets/dashboard');
}

export function fetchSheetBatches(
  code: SheetCode,
  days = 14,
): Promise<SheetBatchesResponse> {
  return apiRequest<SheetBatchesResponse>(`/api/sheets/${code}/batches?days=${days}`);
}

export function fetchCompletedHistory(
  sheetCode?: SheetCode | 'ALL',
  limit = 50,
): Promise<CompletedHistoryResponse> {
  const params = new URLSearchParams();
  if (sheetCode && sheetCode !== 'ALL') {
    params.set('sheet', sheetCode);
  }
  params.set('limit', String(limit));
  return apiRequest<CompletedHistoryResponse>(`/api/sheets/history?${params.toString()}`);
}

export function enqueueSheetLinks(
  code: SheetCode,
  payload: { urls: string; allowDuplicates?: boolean; previewOnly?: boolean },
): Promise<EnqueueLinksResponse> {
  return apiRequest<EnqueueLinksResponse>(`/api/sheets/${code}/tasks`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateTask(
  taskId: string,
  payload: Partial<
    Pick<
      VideoTask,
      'status' | 'tagline' | 'caption' | 'pin' | 'notes' | 'selectedFramePath' | 'isTitleConfirmed'
    >
  >,
): Promise<{ task: VideoTask }> {
  return apiRequest<{ task: VideoTask }>(`/api/tasks/${taskId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function getMediaVideoUrl(filename: string): string {
  return `${API_BASE_URL}/api/media/videos/${encodeURIComponent(filename)}`;
}

export function getMediaFrameUrl(filename: string): string {
  return `${API_BASE_URL}/api/media/frames/${encodeURIComponent(filename)}`;
}

export function retryTaskDownload(taskId: string): Promise<{ task: VideoTask }> {
  return apiRequest<{ task: VideoTask }>(`/api/tasks/${taskId}/download`, {
    method: 'POST',
  });
}

function parseFilenameFromContentDisposition(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].replace(/["']/g, ''));
    } catch {
      return utf8Match[1].replace(/["']/g, '');
    }
  }
  const plainMatch = header.match(/filename="?([^";]+)"?/i);
  return plainMatch?.[1] ?? null;
}

export async function downloadTaskVideoToDevice(
  task: Pick<VideoTask, 'id' | 'slotIndex'>,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/api/tasks/${task.id}/download-file`, {
    method: 'GET',
    cache: 'no-store',
    signal,
  });

  if (!res.ok) {
    let message = `Download failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody.error) message = errBody.error;
    } catch {
      // Ignore JSON parse failure
    }
    throw new Error(message);
  }

  const blob = await res.blob();
  const filename =
    parseFilenameFromContentDisposition(res.headers.get('content-disposition')) ??
    `slot-${task.slotIndex}.mp4`;

  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

type SequentialTaskHandlers<T extends Pick<VideoTask, 'id' | 'slotIndex'>> = {
  tasks: T[];
  signal?: AbortSignal;
  delayBetweenMs?: number;
  onTaskStart?: (task: T, index: number, total: number) => void;
  onTaskSuccess?: (task: T, index: number, total: number) => void | Promise<void>;
  onTaskError?: (task: T, error: string) => void;
};

async function runTasksSequentially<T extends Pick<VideoTask, 'id' | 'slotIndex'>>(
  params: SequentialTaskHandlers<T>,
  runner: (task: T, signal?: AbortSignal) => Promise<void>,
  fallbackError: string,
): Promise<{ completed: number; failed: number; cancelled: boolean }> {
  const ordered = [...params.tasks].sort((a, b) => a.slotIndex - b.slotIndex);
  let completed = 0;
  let failed = 0;
  const pauseMs = params.delayBetweenMs ?? 450;

  for (let i = 0; i < ordered.length; i++) {
    if (params.signal?.aborted) {
      return { completed, failed, cancelled: true };
    }

    const task = ordered[i];
    params.onTaskStart?.(task, i, ordered.length);

    try {
      await runner(task, params.signal);
      completed += 1;
      await params.onTaskSuccess?.(task, i, ordered.length);
    } catch (err) {
      if (
        params.signal?.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return { completed, failed, cancelled: true };
      }
      failed += 1;
      params.onTaskError?.(
        task,
        err instanceof Error ? err.message : fallbackError,
      );
    }

    if (i < ordered.length - 1 && pauseMs > 0 && !params.signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }

  return { completed, failed, cancelled: false };
}

export function downloadTasksSequentially(
  params: SequentialTaskHandlers<Pick<VideoTask, 'id' | 'slotIndex'>>,
): Promise<{ completed: number; failed: number; cancelled: boolean }> {
  return runTasksSequentially(params, downloadTaskVideoToDevice, 'Download failed');
}

export function analyzeTasksSequentially(
  params: SequentialTaskHandlers<Pick<VideoTask, 'id' | 'slotIndex'>>,
): Promise<{ completed: number; failed: number; cancelled: boolean }> {
  return runTasksSequentially(
    { delayBetweenMs: 1200, ...params },
    async (task, signal) => {
      await analyzeTask(task.id, undefined, signal);
    },
    'AI analysis failed',
  );
}

export function captureTaskFrame(
  taskId: string,
  timestampSeconds: number,
): Promise<{ task: VideoTask; capturedFramePath: string; durationSeconds: number | null }> {
  return apiRequest(`/api/tasks/${taskId}/capture-frame`, {
    method: 'POST',
    body: JSON.stringify({ timestampSeconds }),
  });
}

export async function uploadTaskVideo(
  taskId: string,
  file: File,
): Promise<{ task: VideoTask }> {
  const extMatch = file.name.match(/\.([a-zA-Z0-9]+)$/);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'mp4';
  const res = await fetch(
    `${API_BASE_URL}/api/tasks/${taskId}/upload-video?ext=${encodeURIComponent(ext)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'video/mp4',
      },
      body: file,
    },
  );

  if (!res.ok) {
    let message = `Upload failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody.error) message = errBody.error;
    } catch {
      // Ignore JSON parse failure
    }
    throw new Error(message);
  }

  return (await res.json()) as { task: VideoTask };
}

export function deleteTaskAndShift(taskId: string): Promise<{
  deletedTaskId: string;
  sheetCode: SheetCode;
  removedUrl: string;
}> {
  return apiRequest(`/api/tasks/${taskId}`, {
    method: 'DELETE',
  });
}

export function closeBatch(code: SheetCode, batchId: string) {
  return apiRequest(`/api/sheets/${code}/batches/${batchId}/close`, {
    method: 'POST',
  });
}

export function unlockBatch(code: SheetCode, batchId: string) {
  return apiRequest(`/api/sheets/${code}/batches/${batchId}/unlock`, {
    method: 'POST',
  });
}

export function deleteDayBatch(
  code: SheetCode,
  batchId: string,
): Promise<{
  deletedBatchId: string;
  sheetCode: SheetCode;
  batchDate: string;
  deletedTasksCount: number;
}> {
  return apiRequest(`/api/sheets/${code}/batches/${batchId}`, {
    method: 'DELETE',
  });
}

export function rebalanceSheet(code: SheetCode) {
  return apiRequest(`/api/sheets/${code}/rebalance`, {
    method: 'POST',
  });
}

export function analyzeTask(
  taskId: string,
  payload?: {
    pinOverride?: string;
    sceneHint?: string;
    dialogueHint?: string;
    regenerate?: boolean;
  },
  signal?: AbortSignal,
): Promise<{ task: VideoTask; analysis: AiAnalysisData }> {
  return apiRequest(`/api/tasks/${taskId}/analyze`, {
    method: 'POST',
    body: JSON.stringify(payload ?? {}),
    signal,
  });
}

export function confirmGenerateTask(
  taskId: string,
  payload: {
    pin: string;
    sceneHint?: string;
    dialogueHint?: string;
  },
): Promise<{ task: VideoTask; analysis: AiAnalysisData }> {
  return apiRequest(`/api/tasks/${taskId}/confirm-generate`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function analyzeDayBatch(
  code: SheetCode,
  batchId: string,
  force = false,
): Promise<{ ok: boolean; queuedCount: number; batchId: string }> {
  return apiRequest(`/api/sheets/${code}/batches/${batchId}/analyze`, {
    method: 'POST',
    body: JSON.stringify({ force }),
  });
}
