import fs from 'node:fs/promises';
import { Router } from 'express';
import { AppError } from '../middleware/error.js';
import {
  resolveFrameFilePath,
  resolveVideoFilePath,
} from '../services/storage.service.js';

export const mediaRouter = Router();

mediaRouter.get('/videos/:filename', async (req, res, next) => {
  try {
    let fullPath: string;
    try {
      fullPath = resolveVideoFilePath(req.params.filename);
    } catch {
      throw new AppError(400, 'Invalid video filename');
    }

    await fs.access(fullPath).catch(() => {
      throw new AppError(404, 'Video file not found');
    });

    res.sendFile(fullPath);
  } catch (err) {
    next(err);
  }
});

mediaRouter.get('/frames/:filename', async (req, res, next) => {
  try {
    let fullPath: string;
    try {
      fullPath = resolveFrameFilePath(req.params.filename);
    } catch {
      throw new AppError(400, 'Invalid frame filename');
    }

    await fs.access(fullPath).catch(() => {
      throw new AppError(404, 'Frame file not found');
    });

    res.sendFile(fullPath);
  } catch (err) {
    next(err);
  }
});
