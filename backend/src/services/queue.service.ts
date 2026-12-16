import { JobState, JobType, Prisma, SheetCode, TaskStatus } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { AppError } from '../middleware/error.js';
import {
  addUtcDays,
  buildDaySlots,
  getSlotCoordinate,
  toUtcDateOnly,
} from './queue.math.js';
import { cleanupTaskMediaFiles } from './storage.service.js';
import { parseBulkUrls } from './url.service.js';

type TxClient = Prisma.TransactionClient;

async function lockSheetByCode(tx: TxClient, code: SheetCode) {
  const sheets = await tx.$queryRaw<Array<{ id: string; code: SheetCode; dailyQuota: number; name: string }>>`
    SELECT id, code, "dailyQuota", name
    FROM "Sheet"
    WHERE code = ${code}::"SheetCode"
    FOR UPDATE
  `;

  const sheet = sheets[0];
  if (!sheet) {
    throw new AppError(404, `Sheet ${code} not found. Run prisma seed first.`);
  }
  return sheet;
}

async function lockSheetById(tx: TxClient, sheetId: string) {
  const sheets = await tx.$queryRaw<Array<{ id: string; code: SheetCode; dailyQuota: number; name: string }>>`
    SELECT id, code, "dailyQuota", name
    FROM "Sheet"
    WHERE id = ${sheetId}
    FOR UPDATE
  `;

  const sheet = sheets[0];
  if (!sheet) {
    throw new AppError(404, 'Sheet not found');
  }
  return sheet;
}

/**
 * Rebalances all non-closed DailyBatches for a sheet from `anchorDate` onward.
 * Guarantees contiguous slot packing without unique-index collisions.
 */
export async function rebalanceSheetQueue(
  tx: TxClient,
  sheetId: string,
  dailyQuota: number,
  anchorDate: Date = toUtcDateOnly(),
) {
  const openBatches = await tx.dailyBatch.findMany({
    where: {
      sheetId,
      isClosed: false,
      batchDate: { gte: anchorDate },
    },
    orderBy: { batchDate: 'asc' },
    include: {
      tasks: {
        orderBy: { slotIndex: 'asc' },
      },
    },
  });

  const orderedTasks = openBatches.flatMap((batch) => batch.tasks);
  const neededBatchCount = Math.ceil(orderedTasks.length / dailyQuota);

  // Ensure enough target open batches exist sequentially from anchorDate (skipping closed dates).
  const targetBatches = [...openBatches];
  let cursorDate =
    targetBatches.length > 0
      ? addUtcDays(targetBatches[targetBatches.length - 1].batchDate, 1)
      : anchorDate;

  while (targetBatches.length < neededBatchCount) {
    const existingForDate = await tx.dailyBatch.findUnique({
      where: {
        sheetId_batchDate: {
          sheetId,
          batchDate: cursorDate,
        },
      },
      include: { tasks: true },
    });

    if (!existingForDate) {
      const created = await tx.dailyBatch.create({
        data: {
          sheetId,
          batchDate: cursorDate,
          isClosed: false,
        },
        include: { tasks: true },
      });
      targetBatches.push(created);
    } else if (!existingForDate.isClosed) {
      targetBatches.push(existingForDate);
    }

    cursorDate = addUtcDays(cursorDate, 1);
  }

  // Phase 1: move affected tasks to unique negative slotIndex values to avoid (batchId, slotIndex) collisions.
  for (let i = 0; i < orderedTasks.length; i++) {
    await tx.videoTask.update({
      where: { id: orderedTasks[i].id },
      data: { slotIndex: -(i + 1) },
    });
  }

  // Phase 2: assign sequential batchId + 1-based slotIndex.
  for (let i = 0; i < orderedTasks.length; i++) {
    const { batchIndex, slotIndex } = getSlotCoordinate(i, dailyQuota);
    const targetBatch = targetBatches[batchIndex];
    await tx.videoTask.update({
      where: { id: orderedTasks[i].id },
      data: {
        batchId: targetBatch.id,
        slotIndex,
      },
    });
  }

  // Phase 3: remove trailing empty open batches beyond neededBatchCount.
  const surplusBatches = targetBatches.slice(neededBatchCount);
  if (surplusBatches.length > 0) {
    await tx.dailyBatch.deleteMany({
      where: {
        id: { in: surplusBatches.map((b) => b.id) },
      },
    });
  }

  // Ensure no empty open day batches remain anywhere on this sheet.
  await tx.dailyBatch.deleteMany({
    where: {
      sheetId,
      isClosed: false,
      tasks: { none: {} },
    },
  });
}

export async function enqueueLinks(params: {
  sheetCode: SheetCode;
  urls: string | string[];
  allowDuplicates?: boolean;
  previewOnly?: boolean;
}) {
  const parsed = parseBulkUrls(params.urls);
  const validCandidates = parsed.filter((p) => p.status === 'valid' && p.normalizedUrl);

  const sheet = await prisma.sheet.findUnique({
    where: { code: params.sheetCode },
  });
  if (!sheet) {
    throw new AppError(404, `Sheet ${params.sheetCode} not found`);
  }

  const candidateNormalized = validCandidates.map((c) => c.normalizedUrl as string);
  const existingMatches =
    candidateNormalized.length > 0
      ? await prisma.videoTask.findMany({
          where: {
            sheetId: sheet.id,
            normalizedUrl: { in: candidateNormalized },
          },
          select: { normalizedUrl: true },
        })
      : [];

  const existingSet = new Set(existingMatches.map((m) => m.normalizedUrl));

  const toInsert: Array<{ postUrl: string; normalizedUrl: string }> = [];
  const duplicatesInSheet: string[] = [];

  for (const candidate of validCandidates) {
    const norm = candidate.normalizedUrl as string;
    if (!params.allowDuplicates && existingSet.has(norm)) {
      duplicatesInSheet.push(candidate.raw);
      continue;
    }
    toInsert.push({ postUrl: candidate.raw, normalizedUrl: norm });
  }

  const invalidItems = parsed
    .filter((p) => p.status === 'invalid')
    .map((p) => ({ raw: p.raw, reason: p.reason ?? 'Invalid URL' }));
  const duplicateInInput = parsed
    .filter((p) => p.status === 'duplicate_in_input')
    .map((p) => p.raw);

  const today = toUtcDateOnly();
  const earliestOpenBatch = await prisma.dailyBatch.findFirst({
    where: { sheetId: sheet.id, isClosed: false },
    orderBy: { batchDate: 'asc' },
  });
  const anchorDate =
    earliestOpenBatch && earliestOpenBatch.batchDate < today
      ? earliestOpenBatch.batchDate
      : today;

  if (params.previewOnly) {
    const currentOpenCount = await prisma.videoTask.count({
      where: {
        sheetId: sheet.id,
        batch: {
          isClosed: false,
          batchDate: { gte: anchorDate },
        },
      },
    });

    const totalAfter = currentOpenCount + toInsert.length;
    const totalDaysSpanned = totalAfter > 0 ? Math.ceil(totalAfter / sheet.dailyQuota) : 0;

    return {
      previewOnly: true,
      sheetCode: sheet.code,
      dailyQuota: sheet.dailyQuota,
      acceptedCount: toInsert.length,
      currentOpenCount,
      totalDaysSpanned,
      invalidItems,
      duplicateInInput,
      duplicatesInSheet,
      createdTasks: [],
    };
  }

  if (toInsert.length === 0) {
    return {
      previewOnly: false,
      sheetCode: sheet.code,
      dailyQuota: sheet.dailyQuota,
      acceptedCount: 0,
      invalidItems,
      duplicateInInput,
      duplicatesInSheet,
      createdTasks: [],
    };
  }

  const createdTasks = await prisma.$transaction(async (tx: TxClient) => {
    const lockedSheet = await lockSheetByCode(tx, params.sheetCode);

    // Pack any existing open tasks first so appended links fill exact trailing slots.
    await rebalanceSheetQueue(tx, lockedSheet.id, lockedSheet.dailyQuota, anchorDate);

    const packedBatches = await tx.dailyBatch.findMany({
      where: {
        sheetId: lockedSheet.id,
        isClosed: false,
        batchDate: { gte: anchorDate },
      },
      orderBy: { batchDate: 'asc' },
      include: {
        tasks: {
          orderBy: { slotIndex: 'asc' },
        },
      },
    });

    const existingCount = packedBatches.reduce((sum, b) => sum + b.tasks.length, 0);
    const totalNeededBatches = Math.max(
      1,
      Math.ceil((existingCount + toInsert.length) / lockedSheet.dailyQuota),
    );

    const targetBatches = packedBatches.map((b) => ({ id: b.id, batchDate: b.batchDate }));
    let cursorDate =
      targetBatches.length > 0
        ? addUtcDays(targetBatches[targetBatches.length - 1].batchDate, 1)
        : anchorDate;

    while (targetBatches.length < totalNeededBatches) {
      const existingForDate = await tx.dailyBatch.findUnique({
        where: {
          sheetId_batchDate: {
            sheetId: lockedSheet.id,
            batchDate: cursorDate,
          },
        },
      });

      if (!existingForDate) {
        const created = await tx.dailyBatch.create({
          data: {
            sheetId: lockedSheet.id,
            batchDate: cursorDate,
            isClosed: false,
          },
        });
        targetBatches.push({ id: created.id, batchDate: created.batchDate });
      } else if (!existingForDate.isClosed) {
        targetBatches.push({ id: existingForDate.id, batchDate: existingForDate.batchDate });
      }

      cursorDate = addUtcDays(cursorDate, 1);
    }

    const inserted = [];
    for (let i = 0; i < toInsert.length; i++) {
      const globalIdx = existingCount + i;
      const { batchIndex, slotIndex } = getSlotCoordinate(globalIdx, lockedSheet.dailyQuota);
      const batch = targetBatches[batchIndex];

      const task = await tx.videoTask.create({
        data: {
          sheetId: lockedSheet.id,
          batchId: batch.id,
          slotIndex,
          postUrl: toInsert[i].postUrl,
          normalizedUrl: toInsert[i].normalizedUrl,
          status: TaskStatus.PENDING,
        },
      });
      inserted.push({ ...task, batchDate: batch.batchDate });
    }

    return inserted;
  }, { maxWait: 10_000, timeout: 25_000 });

  return {
    previewOnly: false,
    sheetCode: sheet.code,
    dailyQuota: sheet.dailyQuota,
    acceptedCount: createdTasks.length,
    invalidItems,
    duplicateInInput,
    duplicatesInSheet,
    createdTasks,
  };
}

export async function deleteAndShiftTask(taskId: string) {
  const { mediaToClean, ...result } = await prisma.$transaction(async (tx: TxClient) => {
    const task = await tx.videoTask.findUnique({
      where: { id: taskId },
      include: {
        batch: true,
        sheet: true,
      },
    });

    if (!task) {
      throw new AppError(404, 'Task not found');
    }

    if (task.batch.isClosed) {
      throw new AppError(400, 'Cannot delete a task from a closed day batch');
    }

    const lockedSheet = await lockSheetById(tx, task.sheetId);

    const earliestOpen = await tx.dailyBatch.findFirst({
      where: { sheetId: lockedSheet.id, isClosed: false },
      orderBy: { batchDate: 'asc' },
    });
    const anchorDate = earliestOpen ? earliestOpen.batchDate : task.batch.batchDate;

    await tx.videoTask.delete({
      where: { id: task.id },
    });

    await rebalanceSheetQueue(tx, lockedSheet.id, lockedSheet.dailyQuota, anchorDate);

    return {
      deletedTaskId: task.id,
      sheetCode: lockedSheet.code,
      removedUrl: task.postUrl,
      removedFromSlot: task.slotIndex,
      removedFromDate: task.batch.batchDate,
      mediaToClean: {
        videoPath: task.videoPath,
        framePaths: task.framePaths,
      },
    };
  }, { maxWait: 10_000, timeout: 25_000 });

  await cleanupTaskMediaFiles(mediaToClean);
  return result;
}

export async function deleteDayBatch(sheetCode: SheetCode, batchId: string) {
  const { mediaList, ...result } = await prisma.$transaction(async (tx: TxClient) => {
    const lockedSheet = await lockSheetByCode(tx, sheetCode);

    const batch = await tx.dailyBatch.findFirst({
      where: {
        id: batchId,
        sheetId: lockedSheet.id,
      },
      include: {
        tasks: {
          select: {
            videoPath: true,
            framePaths: true,
          },
        },
      },
    });

    if (!batch) {
      throw new AppError(404, 'Batch not found for sheet');
    }

    if (batch.isClosed) {
      throw new AppError(400, 'Cannot delete a closed day batch. Unlock it first.');
    }

    await tx.videoTask.deleteMany({
      where: { batchId: batch.id },
    });

    await tx.dailyBatch.delete({
      where: { id: batch.id },
    });

    const earliestOpen = await tx.dailyBatch.findFirst({
      where: { sheetId: lockedSheet.id, isClosed: false },
      orderBy: { batchDate: 'asc' },
    });

    if (earliestOpen) {
      await rebalanceSheetQueue(
        tx,
        lockedSheet.id,
        lockedSheet.dailyQuota,
        earliestOpen.batchDate,
      );
    }

    return {
      deletedBatchId: batch.id,
      sheetCode: lockedSheet.code,
      batchDate: batch.batchDate,
      deletedTasksCount: batch.tasks.length,
      mediaList: batch.tasks,
    };
  }, { maxWait: 10_000, timeout: 25_000 });

  await Promise.all(mediaList.map((media) => cleanupTaskMediaFiles(media)));
  return result;
}

export async function getSheetBatchesWithSlots(sheetCode: SheetCode, limitDays = 14) {
  const sheet = await prisma.sheet.findUnique({
    where: { code: sheetCode },
  });

  if (!sheet) {
    throw new AppError(404, `Sheet ${sheetCode} not found`);
  }

  // Delete any empty day batches (no links) so empty sheets are never kept.
  await prisma.dailyBatch.deleteMany({
    where: {
      sheetId: sheet.id,
      tasks: { none: {} },
    },
  });

  const [batches, activeAiJobs] = await Promise.all([
    prisma.dailyBatch.findMany({
      where: {
        sheetId: sheet.id,
        isClosed: false,
        tasks: { some: {} },
      },
      orderBy: { batchDate: 'asc' },
      take: limitDays,
      include: {
        tasks: {
          orderBy: { slotIndex: 'asc' },
        },
      },
    }),
    prisma.pipelineJob.findMany({
      where: {
        type: JobType.IDENTIFY_MEDIA,
        state: { in: [JobState.PENDING, JobState.RUNNING] },
        task: { sheetId: sheet.id },
      },
      select: { taskId: true },
    }),
  ]);

  return {
    sheet,
    analyzingTaskIds: [...new Set(activeAiJobs.map((j) => j.taskId))],
    batches: batches.map((batch) => ({
      id: batch.id,
      batchDate: batch.batchDate,
      isClosed: batch.isClosed,
      closedAt: batch.closedAt,
      filledCount: batch.tasks.length,
      dailyQuota: sheet.dailyQuota,
      slots: buildDaySlots(batch.tasks, sheet.dailyQuota),
    })),
  };
}

export async function getCompletedHistory(sheetCode?: SheetCode, limit = 50) {
  await prisma.dailyBatch.deleteMany({
    where: {
      ...(sheetCode ? { sheet: { code: sheetCode } } : {}),
      isClosed: true,
      tasks: { none: {} },
    },
  });

  const batches = await prisma.dailyBatch.findMany({
    where: {
      isClosed: true,
      tasks: { some: {} },
      ...(sheetCode ? { sheet: { code: sheetCode } } : {}),
    },
    orderBy: [
      { closedAt: { sort: 'desc', nulls: 'last' } },
      { updatedAt: 'desc' },
      { batchDate: 'desc' },
    ],
    take: limit,
    include: {
      sheet: {
        select: {
          id: true,
          code: true,
          name: true,
          dailyQuota: true,
        },
      },
      tasks: {
        orderBy: { slotIndex: 'asc' },
      },
    },
  });

  return {
    batches: batches.map((batch) => ({
      id: batch.id,
      sheet: batch.sheet,
      batchDate: batch.batchDate,
      isClosed: batch.isClosed,
      closedAt: batch.closedAt,
      filledCount: batch.tasks.length,
      dailyQuota: batch.sheet.dailyQuota,
      tasks: batch.tasks,
    })),
  };
}

export async function getDashboardOverview() {
  const today = toUtcDateOnly();

  const sheets = await prisma.sheet.findMany({
    orderBy: { code: 'asc' },
    include: {
      batches: {
        where: { isClosed: false },
        orderBy: { batchDate: 'asc' },
        include: {
          tasks: {
            select: { id: true, status: true },
          },
        },
      },
    },
  });

  const attentionTasks = await prisma.videoTask.findMany({
    where: {
      status: {
        in: [
          TaskStatus.NEED_ADJUSTMENT,
          TaskStatus.REJECTED,
          TaskStatus.READY_FOR_REVIEW,
        ],
      },
    },
    orderBy: { updatedAt: 'desc' },
    take: 12,
    include: {
      sheet: { select: { code: true } },
      batch: { select: { batchDate: true } },
    },
  });

  const allTaskStatuses = await prisma.videoTask.findMany({
    select: { sheetId: true, status: true },
  });

  const sheetSummaries = sheets.map((sheet) => {
    const todayBatch = sheet.batches.find(
      (b) => b.batchDate.getTime() === today.getTime(),
    );
    const todayFilled = todayBatch ? todayBatch.tasks.length : 0;
    const totalQueued = sheet.batches.reduce((sum, b) => sum + b.tasks.length, 0);

    const statusCounts: Record<TaskStatus, number> = {
      PENDING: 0,
      DOWNLOADING: 0,
      DOWNLOADED: 0,
      READY_FOR_REVIEW: 0,
      NEED_ADJUSTMENT: 0,
      REJECTED: 0,
      APPROVED: 0,
      SCHEDULED: 0,
    };

    for (const row of allTaskStatuses) {
      if (row.sheetId === sheet.id) {
        statusCounts[row.status] += 1;
      }
    }

    return {
      id: sheet.id,
      code: sheet.code,
      name: sheet.name,
      dailyQuota: sheet.dailyQuota,
      todayFilled,
      todayDate: today,
      totalQueued,
      openBatchesCount: sheet.batches.length,
      statusCounts,
    };
  });

  const totals = sheetSummaries.reduce(
    (acc, s) => {
      acc.dailyTarget += s.dailyQuota;
      acc.todayFilled += s.todayFilled;
      acc.totalQueued += s.totalQueued;
      acc.readyForReview += s.statusCounts.READY_FOR_REVIEW;
      acc.needAdjustment += s.statusCounts.NEED_ADJUSTMENT;
      acc.rejected += s.statusCounts.REJECTED;
      acc.approvedAndScheduled += s.statusCounts.APPROVED + s.statusCounts.SCHEDULED;
      return acc;
    },
    {
      dailyTarget: 0,
      todayFilled: 0,
      totalQueued: 0,
      readyForReview: 0,
      needAdjustment: 0,
      rejected: 0,
      approvedAndScheduled: 0,
    },
  );

  return {
    today,
    totals,
    sheets: sheetSummaries,
    attentionTasks,
  };
}
