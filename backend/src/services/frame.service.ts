import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { env } from '../config/env.js';
import {
  assertSafeFilename,
  ensureStorageDirs,
  getFramesDir,
  resolveVideoFilePath,
  safeDeleteFile,
} from './storage.service.js';

const execFileAsync = promisify(execFile);

function sanitizeTaskPrefix(taskId: string): string {
  const clean = taskId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean) {
    throw new Error('Invalid task ID for frame extraction');
  }
  return clean;
}

export function computeKeyframeTimestamps(
  durationSeconds: number | null,
  count = 3,
): number[] {
  if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return [0.5];
  }

  if (durationSeconds < 1) {
    return [Number(Math.max(0.1, durationSeconds / 2).toFixed(2))];
  }

  const safeCount = Math.max(1, count);
  const ratios =
    safeCount === 3
      ? [0.15, 0.5, 0.85]
      : Array.from({ length: safeCount }, (_, idx) => (idx + 1) / (safeCount + 1));

  const timestamps = ratios.map((ratio) => {
    const raw = durationSeconds * ratio;
    const clamped = Math.min(Math.max(0.1, raw), Math.max(0.1, durationSeconds - 0.1));
    return Number(clamped.toFixed(2));
  });

  return [...new Set(timestamps)];
}

/**
 * Computes timestamps for AI visual inspection: always includes an opening
 * frame (where creators put title overlays/episode cards) plus evenly spread
 * scene keyframes across the clip.
 */
export function computeInspectionTimestamps(durationSeconds: number | null): number[] {
  if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return [0.25, 1.5];
  }
  if (durationSeconds < 1.2) {
    return [0.15, Number(Math.max(0.2, durationSeconds * 0.65).toFixed(2))];
  }

  const candidates = [
    Math.min(0.4, durationSeconds * 0.05),
    durationSeconds * 0.18,
    durationSeconds * 0.36,
    durationSeconds * 0.55,
    durationSeconds * 0.74,
    durationSeconds * 0.9,
  ].map((ts) =>
    Number(Math.min(Math.max(0.15, ts), Math.max(0.15, durationSeconds - 0.1)).toFixed(2)),
  );

  return [...new Set(candidates)];
}

export async function getVideoDurationSeconds(videoFullPath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      env.FFPROBE_PATH,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        videoFullPath,
      ],
      { timeout: 15_000 },
    );
    const parsed = Number.parseFloat(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

async function extractFrameAt(
  videoFullPath: string,
  outputFullPath: string,
  timestampSeconds: number,
): Promise<void> {
  try {
    await execFileAsync(
      env.FFMPEG_PATH,
      [
        '-ss',
        String(Math.max(0, timestampSeconds)),
        '-i',
        videoFullPath,
        '-frames:v',
        '1',
        '-q:v',
        '2',
        '-y',
        outputFullPath,
      ],
      { timeout: 30_000 },
    );
  } catch (err) {
    const execErr = err as NodeJS.ErrnoException & { stderr?: string };
    if (execErr.code === 'ENOENT') {
      throw new Error(`ffmpeg binary not found (${env.FFMPEG_PATH})`);
    }
    const detail = execErr.stderr?.trim() || execErr.message || 'ffmpeg failed';
    throw new Error(`ffmpeg frame extraction failed: ${detail.slice(0, 300)}`);
  }

  const stat = await fs.stat(outputFullPath).catch(() => null);
  if (!stat || stat.size === 0) {
    throw new Error(`Extracted frame at ${timestampSeconds}s is missing or empty`);
  }
}

export async function extractKeyframes(
  taskId: string,
  videoFilename: string,
  count = 3,
): Promise<{ framePaths: string[]; selectedFramePath: string | null }> {
  await ensureStorageDirs();

  const prefix = sanitizeTaskPrefix(taskId);
  const videoFullPath = resolveVideoFilePath(videoFilename);
  const framesDir = getFramesDir();

  // Remove previous auto-extracted keyframes for this task.
  const existing = await fs.readdir(framesDir).catch(() => []);
  await Promise.all(
    existing
      .filter((name) => name.startsWith(`${prefix}-frame-`))
      .map((name) => safeDeleteFile(path.join(framesDir, name))),
  );

  const duration = await getVideoDurationSeconds(videoFullPath);
  const timestamps = computeKeyframeTimestamps(duration, count);

  const framePaths: string[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const filename = assertSafeFilename(`${prefix}-frame-${i + 1}.jpg`);
    const outputFullPath = path.join(framesDir, filename);
    try {
      await extractFrameAt(videoFullPath, outputFullPath, timestamps[i]);
      framePaths.push(filename);
    } catch (err) {
      if (i === 0 && timestamps.length === 1) {
        throw err;
      }
      // If a boundary timestamp fails on an oddly encoded clip, try fallback at 0s once.
      if (framePaths.length === 0 && i === timestamps.length - 1) {
        await extractFrameAt(videoFullPath, outputFullPath, 0);
        framePaths.push(filename);
      }
    }
  }

  if (framePaths.length === 0) {
    throw new Error('Could not extract any keyframes from downloaded video');
  }

  const selectedFramePath =
    framePaths[Math.floor(framePaths.length / 2)] ?? framePaths[0] ?? null;

  return { framePaths, selectedFramePath };
}

export async function captureFrameAtTimestamp(
  taskId: string,
  videoFilename: string,
  timestampSeconds: number,
): Promise<{ frameFilename: string; durationSeconds: number | null }> {
  await ensureStorageDirs();

  if (!Number.isFinite(timestampSeconds) || timestampSeconds < 0) {
    throw new Error('timestampSeconds must be a non-negative number');
  }

  const prefix = sanitizeTaskPrefix(taskId);
  const videoFullPath = resolveVideoFilePath(videoFilename);
  const durationSeconds = await getVideoDurationSeconds(videoFullPath);

  const targetTimestamp =
    durationSeconds !== null
      ? Math.min(timestampSeconds, Math.max(0, durationSeconds - 0.05))
      : timestampSeconds;

  const frameFilename = assertSafeFilename(`${prefix}-custom-${Date.now()}.jpg`);
  const outputFullPath = path.join(getFramesDir(), frameFilename);

  await extractFrameAt(videoFullPath, outputFullPath, Number(targetTimestamp.toFixed(2)));

  return { frameFilename, durationSeconds };
}

export async function extractInspectionMedia(videoFullPath: string): Promise<{
  framesBase64: string[];
  audioBase64: string | null;
  durationSeconds: number | null;
}> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'video-manage-ai-'));
  try {
    const durationSeconds = await getVideoDurationSeconds(videoFullPath);
    const timestamps = computeInspectionTimestamps(durationSeconds);

    const framesBase64: string[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const framePath = path.join(tempDir, `ai-frame-${i + 1}.jpg`);
      try {
        await execFileAsync(
          env.FFMPEG_PATH,
          [
            '-ss',
            String(Math.max(0, timestamps[i])),
            '-i',
            videoFullPath,
            '-vf',
            "scale='min(960,iw)':-2",
            '-frames:v',
            '1',
            '-q:v',
            '3',
            '-y',
            framePath,
          ],
          { timeout: 30_000 },
        );
        const buf = await fs.readFile(framePath);
        if (buf.length > 0) {
          framesBase64.push(buf.toString('base64'));
        }
      } catch {
        // Continue trying remaining timestamps
      }
    }

    if (framesBase64.length === 0) {
      throw new Error('Could not extract any frames for AI analysis');
    }

    // Extract a lightweight mono MP3 audio sample (up to 90s) so Gemini hears dialogue too.
    let audioBase64: string | null = null;
    const audioPath = path.join(tempDir, 'ai-audio.mp3');
    try {
      await execFileAsync(
        env.FFMPEG_PATH,
        [
          '-i',
          videoFullPath,
          '-vn',
          '-t',
          '90',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-b:a',
          '32k',
          '-f',
          'mp3',
          '-y',
          audioPath,
        ],
        { timeout: 30_000 },
      );
      const audioBuf = await fs.readFile(audioPath);
      if (audioBuf.length > 512 && audioBuf.length <= 4 * 1024 * 1024) {
        audioBase64 = audioBuf.toString('base64');
      }
    } catch {
      // Clip may have no audio track; frames + metadata are still usable.
      audioBase64 = null;
    }

    return { framesBase64, audioBase64, durationSeconds };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
