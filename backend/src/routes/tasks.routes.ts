import { TaskStatus } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { AppError } from '../middleware/error.js';
import { deleteAndShiftTask } from '../services/queue.service.js';

export const tasksRouter = Router();

const updateTaskSchema = z.object({
  status: z.nativeEnum(TaskStatus).optional(),
  tagline: z.string().nullable().optional(),
  caption: z.string().nullable().optional(),
  pin: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  isTitleConfirmed: z.boolean().optional(),
});

tasksRouter.patch('/:id', async (req, res) => {
  const id = z.string().min(1).parse(req.params.id);
  const data = updateTaskSchema.parse(req.body);

  const existing = await prisma.videoTask.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError(404, 'Task not found');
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
