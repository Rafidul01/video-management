import { SheetCode } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { AppError } from '../middleware/error.js';
import { enqueueBatchAiAnalysis } from '../services/ai.service.js';
import { triggerJobRunner } from '../services/jobRunner.service.js';
import { toUtcDateOnly } from '../services/queue.math.js';
import {
  deleteDayBatch,
  enqueueLinks,
  getCompletedHistory,
  getDashboardOverview,
  getSheetBatchesWithSlots,
  rebalanceSheetQueue,
} from '../services/queue.service.js';

export const sheetsRouter = Router();

const sheetCodeSchema = z.nativeEnum(SheetCode);

const enqueueBodySchema = z.object({
  urls: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  allowDuplicates: z.boolean().optional().default(false),
  previewOnly: z.boolean().optional().default(false),
});

sheetsRouter.get('/', async (_req, res) => {
  const sheets = await prisma.sheet.findMany({
    orderBy: { code: 'asc' },
    include: {
      _count: {
        select: { tasks: true, batches: true },
      },
    },
  });

  res.json({ sheets });
});

sheetsRouter.get('/dashboard', async (_req, res) => {
  const overview = await getDashboardOverview();
  res.json(overview);
});

sheetsRouter.get('/history', async (req, res) => {
  const rawSheet = typeof req.query.sheet === 'string' ? req.query.sheet.toUpperCase() : undefined;
  const sheetCode =
    rawSheet && rawSheet !== 'ALL' ? sheetCodeSchema.parse(rawSheet) : undefined;
  const limit = req.query.limit
    ? z.coerce.number().int().min(1).max(100).parse(req.query.limit)
    : 50;

  const history = await getCompletedHistory(sheetCode, limit);
  res.json(history);
});

sheetsRouter.get('/:code/batches', async (req, res) => {
  const code = sheetCodeSchema.parse(req.params.code.toUpperCase());
  const days = req.query.days ? z.coerce.number().int().min(1).max(60).parse(req.query.days) : 14;
  const data = await getSheetBatchesWithSlots(code, days);
  res.json(data);
});

sheetsRouter.post('/:code/tasks', async (req, res) => {
  const code = sheetCodeSchema.parse(req.params.code.toUpperCase());
  const body = enqueueBodySchema.parse(req.body);
  const result = await enqueueLinks({
    sheetCode: code,
    urls: body.urls,
    allowDuplicates: body.allowDuplicates,
    previewOnly: body.previewOnly,
  });

  res.status(body.previewOnly ? 200 : 201).json(result);
});

sheetsRouter.post('/:code/rebalance', async (req, res) => {
  const code = sheetCodeSchema.parse(req.params.code.toUpperCase());

  await prisma.$transaction(async (tx) => {
    const sheet = await tx.sheet.findUnique({ where: { code } });
    if (!sheet) {
      throw new AppError(404, `Sheet ${code} not found`);
    }

    const earliestOpen = await tx.dailyBatch.findFirst({
      where: { sheetId: sheet.id, isClosed: false },
      orderBy: { batchDate: 'asc' },
    });

    await rebalanceSheetQueue(
      tx,
      sheet.id,
      sheet.dailyQuota,
      earliestOpen ? earliestOpen.batchDate : toUtcDateOnly(),
    );
  });

  res.json({ ok: true, sheetCode: code });
});

sheetsRouter.post('/:code/batches/:batchId/close', async (req, res) => {
  const code = sheetCodeSchema.parse(req.params.code.toUpperCase());
  const batchId = z.string().min(1).parse(req.params.batchId);

  const batch = await prisma.dailyBatch.findFirst({
    where: {
      id: batchId,
      sheet: { code },
    },
    include: {
      _count: { select: { tasks: true } },
    },
  });

  if (!batch) {
    throw new AppError(404, 'Batch not found for sheet');
  }

  if (batch._count.tasks === 0) {
    await prisma.dailyBatch.delete({ where: { id: batch.id } });
    res.json({ deletedEmpty: true, batch: null });
    return;
  }

  const updated = await prisma.dailyBatch.update({
    where: { id: batch.id },
    data: {
      isClosed: true,
      closedAt: batch.closedAt ?? new Date(),
    },
  });

  res.json({ deletedEmpty: false, batch: updated });
});

sheetsRouter.delete('/:code/batches/:batchId', async (req, res) => {
  const code = sheetCodeSchema.parse(req.params.code.toUpperCase());
  const batchId = z.string().min(1).parse(req.params.batchId);

  const result = await deleteDayBatch(code, batchId);
  res.json(result);
});

sheetsRouter.post('/:code/batches/:batchId/analyze', async (req, res) => {
  const code = sheetCodeSchema.parse(req.params.code.toUpperCase());
  const batchId = z.string().min(1).parse(req.params.batchId);
  const body = z
    .object({ force: z.boolean().optional().default(false) })
    .parse(req.body ?? {});

  const result = await enqueueBatchAiAnalysis(code, batchId, body.force);
  if (result.queuedCount > 0) {
    triggerJobRunner();
  }

  res.status(202).json({ ok: true, ...result });
});

sheetsRouter.post('/:code/batches/:batchId/unlock', async (req, res) => {
  const code = sheetCodeSchema.parse(req.params.code.toUpperCase());
  const batchId = z.string().min(1).parse(req.params.batchId);

  const batch = await prisma.dailyBatch.findFirst({
    where: {
      id: batchId,
      sheet: { code },
    },
    include: {
      _count: { select: { tasks: true } },
    },
  });

  if (!batch) {
    throw new AppError(404, 'Batch not found for sheet');
  }

  if (batch._count.tasks === 0) {
    await prisma.dailyBatch.delete({ where: { id: batch.id } });
    res.json({ deletedEmpty: true, batch: null });
    return;
  }

  const updated = await prisma.dailyBatch.update({
    where: { id: batch.id },
    data: {
      isClosed: false,
      closedAt: null,
    },
  });

  res.json({ deletedEmpty: false, batch: updated });
});

sheetsRouter.delete('/:code/batches/:batchId', async (req, res) => {
  const code = sheetCodeSchema.parse(req.params.code.toUpperCase());
  const batchId = z.string().min(1).parse(req.params.batchId);

  const result = await deleteDayBatch(code, batchId);
  res.json(result);
});

sheetsRouter.post('/:code/batches/:batchId/analyze', async (req, res) => {
  const code = sheetCodeSchema.parse(req.params.code.toUpperCase());
  const batchId = z.string().min(1).parse(req.params.batchId);
  const body = z
    .object({ force: z.boolean().optional().default(false) })
    .parse(req.body ?? {});

  const result = await enqueueBatchAiAnalysis(code, batchId, body.force);
  if (result.queuedCount > 0) {
    triggerJobRunner();
  }

  res.status(202).json({ ok: true, ...result });
});
