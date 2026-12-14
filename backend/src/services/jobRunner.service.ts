import { JobState, JobType, Prisma, TaskStatus } from '@prisma/client';
import { env } from '../config/env.js';
import { prisma } from '../db/prisma.js';
import { AppError } from '../middleware/error.js';
import { AiRateLimitError, analyzeTaskWithAi } from './ai.service.js';
import {
  downloadTikTokVideo,
  PermanentDownloadError,
} from './downloader.service.js';
import { extractKeyframes } from './frame.service.js';
import { cleanupTaskMediaFiles } from './storage.service.js';

const MAX_ATTEMPTS = 3;

let pollTimer: NodeJS.Timeout | null = null;
let running = false;
let activeWorkers = 0;

type ClaimedJob = {
  id: string;
  taskId: string;
  type: JobType;
  attempts: number;
};

export async function enqueuePipelineJob(
  client: Prisma.TransactionClient | typeof prisma,
  taskId: string,
  type: JobType,
) {
  return client.pipelineJob.create({
    data: {
      taskId,
      type,
      state: JobState.PENDING,
    },
  });
}

async function claimNextJob(): Promise<ClaimedJob | null> {
  const rows = await prisma.$queryRaw<ClaimedJob[]>`
    WITH next_job AS (
      SELECT id
      FROM "PipelineJob"
      WHERE state = 'PENDING'::"JobState"
        AND "runAfter" <= NOW()
      ORDER BY "createdAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "PipelineJob" j
    SET state = 'RUNNING'::"JobState",
        attempts = j.attempts + 1,
        "updatedAt" = NOW()
    FROM next_job
    WHERE j.id = next_job.id
    RETURNING j.id, j."taskId", j.type, j.attempts
  `;

  return rows[0] ?? null;
}

async function processJob(job: ClaimedJob): Promise<void> {
  const task = await prisma.videoTask.findUnique({
    where: { id: job.taskId },
  });

  if (!task) {
    await prisma.pipelineJob.update({
      where: { id: job.id },
      data: { state: JobState.COMPLETED, lastError: null },
    });
    return;
  }

  if (job.type === JobType.DOWNLOAD_VIDEO) {
    if (task.status === TaskStatus.PENDING) {
      await prisma.videoTask.update({
        where: { id: task.id },
        data: {
          status: TaskStatus.DOWNLOADING,
          downloadError: null,
        },
      });
    } else {
      await prisma.videoTask.update({
        where: { id: task.id },
        data: { downloadError: null },
      });
    }

    const { videoFilename } = await downloadTikTokVideo(task.id, task.postUrl);

    const stillExists = await prisma.videoTask.findUnique({
      where: { id: task.id },
      select: { id: true },
    });

    if (!stillExists) {
      await cleanupTaskMediaFiles({ videoPath: videoFilename });
      await prisma.pipelineJob.update({
        where: { id: job.id },
        data: { state: JobState.COMPLETED, lastError: null },
      });
      return;
    }

    await prisma.$transaction(async (tx) => {
      await tx.videoTask.update({
        where: { id: task.id },
        data: {
          videoPath: videoFilename,
          downloadError: null,
        },
      });

      await tx.pipelineJob.update({
        where: { id: job.id },
        data: { state: JobState.COMPLETED, lastError: null },
      });

      await enqueuePipelineJob(tx, task.id, JobType.EXTRACT_FRAMES);
    });

    triggerJobRunner();
    return;
  }

  if (job.type === JobType.EXTRACT_FRAMES) {
    if (!task.videoPath) {
      throw new PermanentDownloadError('Cannot extract frames: videoPath is missing');
    }

    const { framePaths, selectedFramePath } = await extractKeyframes(
      task.id,
      task.videoPath,
      3,
    );

    const stillExists = await prisma.videoTask.findUnique({
      where: { id: task.id },
      select: { id: true, status: true },
    });

    if (!stillExists) {
      await cleanupTaskMediaFiles({ framePaths });
      await prisma.pipelineJob.update({
        where: { id: job.id },
        data: { state: JobState.COMPLETED, lastError: null },
      });
      return;
    }

    const nextStatus =
      stillExists.status === TaskStatus.PENDING ||
      stillExists.status === TaskStatus.DOWNLOADING
        ? TaskStatus.DOWNLOADED
        : stillExists.status;

    await prisma.$transaction(async (tx) => {
      await tx.videoTask.update({
        where: { id: task.id },
        data: {
          framePaths,
          selectedFramePath,
          downloadError: null,
          status: nextStatus,
        },
      });

      await tx.pipelineJob.update({
        where: { id: job.id },
        data: { state: JobState.COMPLETED, lastError: null },
      });
    });

    return;
  }

  if (job.type === JobType.IDENTIFY_MEDIA) {
    await analyzeTaskWithAi(task.id);
    await prisma.pipelineJob.update({
      where: { id: job.id },
      data: { state: JobState.COMPLETED, lastError: null },
    });
    return;
  }

  throw new PermanentDownloadError(`Job type ${job.type} is not yet implemented`);
}

async function handleJobFailure(job: ClaimedJob, err: unknown): Promise<void> {
  const message =
    err instanceof Error ? err.message : 'Unknown background job failure';
  const permanent =
    err instanceof PermanentDownloadError ||
    (err instanceof AppError && err.statusCode >= 400 && err.statusCode < 500);
  const shouldRetry = !permanent && job.attempts < MAX_ATTEMPTS;

  try {
    if (shouldRetry) {
      const backoffMs =
        err instanceof AiRateLimitError ? 45_000 * job.attempts : 15_000 * job.attempts;
      await prisma.pipelineJob.update({
        where: { id: job.id },
        data: {
          state: JobState.PENDING,
          lastError: message,
          runAfter: new Date(Date.now() + backoffMs),
        },
      });
    } else {
      await prisma.pipelineJob.update({
        where: { id: job.id },
        data: {
          state: JobState.FAILED,
          lastError: message,
        },
      });

      const task = await prisma.videoTask.findUnique({
        where: { id: job.taskId },
        select: { id: true, status: true },
      });

      if (task) {
        const resetStatus =
          task.status === TaskStatus.DOWNLOADING ? TaskStatus.PENDING : task.status;
        await prisma.videoTask.update({
          where: { id: task.id },
          data: {
            status: resetStatus,
            downloadError: message,
          },
        });
      }
    }
  } catch (updateErr) {
    console.error('Failed to record job failure state:', updateErr);
  }
}

async function runWorkerLoop(): Promise<void> {
  while (running) {
    let job: ClaimedJob | null = null;
    try {
      job = await claimNextJob();
    } catch (err) {
      console.error('Failed to claim pipeline job:', err);
      return;
    }

    if (!job) {
      return;
    }

    try {
      await processJob(job);
    } catch (err) {
      await handleJobFailure(job, err);
    }
  }
}

function pumpWorkers(): void {
  if (!running) return;

  while (activeWorkers < env.JOB_CONCURRENCY) {
    activeWorkers += 1;
    void runWorkerLoop()
      .catch((err) => {
        console.error('Job worker loop error:', err);
      })
      .finally(() => {
        activeWorkers -= 1;
      });
  }
}

export function triggerJobRunner(): void {
  if (!running) return;
  queueMicrotask(pumpWorkers);
}

export async function startJobRunner(): Promise<void> {
  if (running) return;
  const enabled = env.ENABLE_JOB_RUNNER ?? env.NODE_ENV !== 'test';
  if (!enabled) return;

  running = true;

  // Recover jobs left in RUNNING if the process restarted mid-execution.
  try {
    await prisma.pipelineJob.updateMany({
      where: { state: JobState.RUNNING },
      data: {
        state: JobState.PENDING,
        runAfter: new Date(),
      },
    });
  } catch (err) {
    console.error('Failed to recover stale RUNNING pipeline jobs:', err);
  }

  pumpWorkers();
  pollTimer = setInterval(pumpWorkers, env.JOB_POLL_INTERVAL_MS);
}

export function stopJobRunner(): void {
  running = false;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
