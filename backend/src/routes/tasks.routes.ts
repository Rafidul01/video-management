import fs from 'node:fs/promises';
import path from 'node:path';
import { JobState, JobType, TaskStatus } from '@prisma/client';
import express, { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { AppError } from '../middleware/error.js';
import { AiRateLimitError, analyzeTaskWithAi } from '../services/ai.service.js';
import {
  buildDownloadFilename,
  downloadTikTokVideoToTemp,
  getManualDownloadFallback,
  saveUploadedVideo,
} from '../services/downloader.service.js';
import { captureFrameAtTimestamp } from '../services/frame.service.js';
import { enqueuePipelineJob, triggerJobRunner } from '../services/jobRunner.service.js';
import { deleteAndShiftTask } from '../services/queue.service.js';
import { assertSafeFilename, resolveVideoFilePath } from '../services/storage.service.js';

export const tasksRouter = Router();

const updateTaskSchema = z.object({
  status: z.nativeEnum(TaskStatus).optional(),
  tagline: z.string().nullable().optional(),
  caption: z.string().nullable().optional(),
  pin: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  selectedFramePath: z.string().nullable().optional(),
  isTitleConfirmed: z.boolean().optional(),
});

const captureFrameSchema = z.object({
  timestampSeconds: z.coerce.number().min(0).max(36_000),
});

tasksRouter.patch('/:id', async (req, res) => {
  const id = z.string().min(1).parse(req.params.id);
  const data = updateTaskSchema.parse(req.body);

  const existing = await prisma.videoTask.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError(404, 'Task not found');
  }

  if (data.selectedFramePath !== undefined && data.selectedFramePath !== null) {
    let safeFrame: string;
    try {
      safeFrame = assertSafeFilename(data.selectedFramePath);
    } catch {
      throw new AppError(400, 'Invalid selectedFramePath');
    }
    if (!existing.framePaths.includes(safeFrame)) {
      throw new AppError(400, 'selectedFramePath must be one of the task framePaths');
    }
    data.selectedFramePath = safeFrame;
  }

  const updated = await prisma.videoTask.update({
    where: { id },
    data,
  });

  res.json({ task: updated });
});

tasksRouter.delete('/:id', async (req, res) => {
  const id = z.string().min(1).parse(req.params.id);
  const result = await deleteAndShiftTask(id);
  res.json(result);
});

async function markDownloadedIfPending(taskId: string, currentStatus: TaskStatus) {
  if (currentStatus === TaskStatus.PENDING || currentStatus === TaskStatus.DOWNLOADING) {
    await prisma.videoTask.update({
      where: { id: taskId },
      data: {
        status: TaskStatus.DOWNLOADED,
        downloadError: null,
      },
    });
  }
}

tasksRouter.get('/:id/download-file', async (req, res, next) => {
  const id = z.string().min(1).parse(req.params.id);
  const existing = await prisma.videoTask.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError(404, 'Task not found');
  }

  // If the video is already cached in backend storage, stream it directly as a device download.
  if (existing.videoPath) {
    try {
      const existingFullPath = resolveVideoFilePath(existing.videoPath);
      await fs.access(existingFullPath);
      await markDownloadedIfPending(existing.id, existing.status);
      const ext = path.extname(existing.videoPath).replace(/^\./, '') || 'mp4';
      const downloadName = buildDownloadFilename({
        slotIndex: existing.slotIndex,
        pin: existing.pin,
        postUrl: existing.postUrl,
        ext,
      });
      res.download(existingFullPath, downloadName, (err) => {
        if (err && !res.headersSent) {
          next(err);
        }
      });
      return;
    } catch {
      // Fall through to temporary download if cached file is missing on disk.
    }
  }

  let temp: { fullPath: string; ext: string; cleanup: () => Promise<void> } | null = null;
  try {
    temp = await downloadTikTokVideoToTemp(existing.postUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to download video from TikTok';
    throw new AppError(502, message);
  }

  await markDownloadedIfPending(existing.id, existing.status);

  const downloadName = buildDownloadFilename({
    slotIndex: existing.slotIndex,
    pin: existing.pin,
    postUrl: existing.postUrl,
    ext: temp.ext,
  });

  let cleaned = false;
  const runCleanup = () => {
    if (cleaned || !temp) return;
    cleaned = true;
    void temp.cleanup();
  };

  res.on('close', runCleanup);
  res.download(temp.fullPath, downloadName, (err) => {
    runCleanup();
    if (err && !res.headersSent) {
      next(err);
    }
  });
});

tasksRouter.post('/:id/download', async (req, res) => {
  const id = z.string().min(1).parse(req.params.id);

  const existing = await prisma.videoTask.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError(404, 'Task not found');
  }

  const nextStatus =
    existing.status === TaskStatus.APPROVED || existing.status === TaskStatus.SCHEDULED
      ? existing.status
      : TaskStatus.PENDING;

  const { task, job } = await prisma.$transaction(async (tx) => {
    await tx.pipelineJob.deleteMany({
      where: {
        taskId: id,
        type: { in: [JobType.DOWNLOAD_VIDEO, JobType.EXTRACT_FRAMES] },
        state: { in: [JobState.PENDING, JobState.FAILED] },
      },
    });

    const updatedTask = await tx.videoTask.update({
      where: { id },
      data: {
        downloadError: null,
        status: nextStatus,
      },
    });

    const createdJob = await enqueuePipelineJob(tx, id, JobType.DOWNLOAD_VIDEO);
    return { task: updatedTask, job: createdJob };
  });

  triggerJobRunner();

  res.status(202).json({
    task,
    job,
    manualFallback: getManualDownloadFallback(existing.postUrl),
  });
});

tasksRouter.post('/:id/capture-frame', async (req, res) => {
  const id = z.string().min(1).parse(req.params.id);
  const { timestampSeconds } = captureFrameSchema.parse(req.body);

  const existing = await prisma.videoTask.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError(404, 'Task not found');
  }
  if (!existing.videoPath) {
    throw new AppError(400, 'Video has not been downloaded yet for this task');
  }

  const { frameFilename, durationSeconds } = await captureFrameAtTimestamp(
    existing.id,
    existing.videoPath,
    timestampSeconds,
  );

  const updated = await prisma.videoTask.update({
    where: { id },
    data: {
      framePaths: [...existing.framePaths, frameFilename],
      selectedFramePath: frameFilename,
    },
  });

  res.json({
    task: updated,
    capturedFramePath: frameFilename,
    durationSeconds,
  });
});

tasksRouter.post(
  '/:id/upload-video',
  express.raw({
    type: ['video/mp4', 'video/quicktime', 'video/webm', 'application/octet-stream'],
    limit: '150mb',
  }),
  async (req, res) => {
    const id = z.string().min(1).parse(req.params.id);
    const existing = await prisma.videoTask.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError(404, 'Task not found');
    }

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new AppError(400, 'Request body must contain a non-empty MP4/video file');
    }

    const contentType = req.header('content-type') ?? '';
    const rawExt =
      typeof req.query.ext === 'string'
        ? req.query.ext
        : contentType.includes('quicktime')
          ? 'mov'
          : contentType.includes('webm')
            ? 'webm'
            : 'mp4';

    const { videoFilename } = await saveUploadedVideo(existing.id, req.body, rawExt);

    const nextStatus =
      existing.status === TaskStatus.PENDING || existing.status === TaskStatus.DOWNLOADING
        ? TaskStatus.DOWNLOADING
        : existing.status;

    const { task, job } = await prisma.$transaction(async (tx) => {
      await tx.pipelineJob.deleteMany({
        where: {
          taskId: id,
          type: { in: [JobType.DOWNLOAD_VIDEO, JobType.EXTRACT_FRAMES] },
          state: { in: [JobState.PENDING, JobState.FAILED] },
        },
      });

      const updatedTask = await tx.videoTask.update({
        where: { id },
        data: {
          videoPath: videoFilename,
          downloadError: null,
          status: nextStatus,
        },
      });

      const createdJob = await enqueuePipelineJob(tx, id, JobType.EXTRACT_FRAMES);
      return { task: updatedTask, job: createdJob };
    });

    triggerJobRunner();

    res.status(202).json({ task, job });
  },
);

const analyzeTaskSchema = z.object({
  pinOverride: z.string().trim().optional(),
  sceneHint: z.string().trim().optional(),
  dialogueHint: z.string().trim().optional(),
  regenerate: z.boolean().optional().default(false),
});

const confirmGenerateSchema = z.object({
  pin: z.string().trim().min(1, 'Confirmed Movie/TV pin is required'),
  sceneHint: z.string().trim().optional(),
  dialogueHint: z.string().trim().optional(),
});

tasksRouter.post('/:id/analyze', async (req, res) => {
  const id = z.string().min(1).parse(req.params.id);
  const body = analyzeTaskSchema.parse(req.body ?? {});

  try {
    const result = await analyzeTaskWithAi(id, {
      pinOverride: body.pinOverride,
      sceneHint: body.sceneHint,
      dialogueHint: body.dialogueHint,
      regenerate: body.regenerate,
    });
    res.json(result);
  } catch (err) {
    if (err instanceof AiRateLimitError) {
      throw new AppError(429, `Gemini rate limit reached: ${err.message}`);
    }
    throw err;
  }
});

tasksRouter.post('/:id/confirm-generate', async (req, res) => {
  const id = z.string().min(1).parse(req.params.id);
  const body = confirmGenerateSchema.parse(req.body);

  try {
    const result = await analyzeTaskWithAi(id, {
      pinOverride: body.pin,
      sceneHint: body.sceneHint,
      dialogueHint: body.dialogueHint,
      confirmPin: true,
      regenerate: true,
    });
    res.json(result);
  } catch (err) {
    if (err instanceof AiRateLimitError) {
      throw new AppError(429, `Gemini rate limit reached: ${err.message}`);
    }
    throw err;
  }
});
