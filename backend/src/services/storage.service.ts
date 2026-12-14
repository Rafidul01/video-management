import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';

const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;

export function getStorageRoot(): string {
  return path.resolve(process.cwd(), env.STORAGE_DIR);
}

export function getVideosDir(): string {
  return path.join(getStorageRoot(), 'videos');
}

export function getFramesDir(): string {
  return path.join(getStorageRoot(), 'frames');
}

export async function ensureStorageDirs(): Promise<void> {
  await Promise.all([
    fs.mkdir(getVideosDir(), { recursive: true }),
    fs.mkdir(getFramesDir(), { recursive: true }),
  ]);
}

export function assertSafeFilename(filename: string): string {
  const base = path.basename(filename);
  if (
    !filename ||
    base !== filename ||
    !SAFE_FILENAME_RE.test(filename) ||
    filename.includes('..')
  ) {
    throw new Error(`Invalid media filename: ${filename}`);
  }
  return filename;
}

export function resolveVideoFilePath(filename: string): string {
  return path.join(getVideosDir(), assertSafeFilename(filename));
}

export function resolveFrameFilePath(filename: string): string {
  return path.join(getFramesDir(), assertSafeFilename(filename));
}

export async function safeDeleteFile(fullPath: string): Promise<void> {
  try {
    await fs.unlink(fullPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`Failed to delete file ${fullPath}:`, err);
    }
  }
}

export async function cleanupTaskMediaFiles(media: {
  videoPath?: string | null;
  framePaths?: string[];
}): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (media.videoPath) {
    tasks.push(safeDeleteFile(resolveVideoFilePath(media.videoPath)));
  }
  for (const frame of media.framePaths ?? []) {
    tasks.push(safeDeleteFile(resolveFrameFilePath(frame)));
  }
  await Promise.all(tasks);
}
