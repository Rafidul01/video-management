import { JobState } from '@prisma/client';
import { Router } from 'express';
import { env } from '../config/env.js';
import { prisma } from '../db/prisma.js';
import { checkBinaryAvailable } from '../services/downloader.service.js';

export const pipelineRouter = Router();

pipelineRouter.get('/status', async (_req, res) => {
  const [grouped, recentFailed, ytDlp, ffmpeg] = await Promise.all([
    prisma.pipelineJob.groupBy({
      by: ['state'],
      _count: { _all: true },
    }),
    prisma.pipelineJob.findMany({
      where: { state: JobState.FAILED },
      orderBy: { updatedAt: 'desc' },
      take: 10,
      select: {
        id: true,
        taskId: true,
        type: true,
        attempts: true,
        lastError: true,
        updatedAt: true,
      },
    }),
    checkBinaryAvailable(env.YT_DLP_PATH, ['--version']),
    checkBinaryAvailable(env.FFMPEG_PATH, ['-version']),
  ]);

  const counts: Record<JobState, number> = {
    PENDING: 0,
    RUNNING: 0,
    COMPLETED: 0,
    FAILED: 0,
  };

  for (const row of grouped) {
    counts[row.state] = row._count._all;
  }

  res.json({
    counts,
    binaries: {
      ytDlp,
      ffmpeg,
    },
    recentFailed,
  });
});
