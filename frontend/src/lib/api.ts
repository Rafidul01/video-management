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

export type VideoTask = {
  id: string;
  sheetId: string;
  batchId: string;
  slotIndex: number;
  postUrl: string;
  normalizedUrl: string;
  status: TaskStatus;
  tagline: string | null;
  caption: string | null;
  pin: string | null;
  notes: string | null;
  isTitleConfirmed: boolean;
  aiCandidateTitle: string | null;
  aiCandidateYear: string | null;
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
    Pick<VideoTask, 'status' | 'tagline' | 'caption' | 'pin' | 'notes' | 'isTitleConfirmed'>
  >,
): Promise<{ task: VideoTask }> {
  return apiRequest<{ task: VideoTask }>(`/api/tasks/${taskId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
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
