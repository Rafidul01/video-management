import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { env } from '../config/env.js';
import {
  assertSafeFilename,
  ensureStorageDirs,
  getVideosDir,
  safeDeleteFile,
} from './storage.service.js';

const execFileAsync = promisify(execFile);

export class PermanentDownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentDownloadError';
  }
}

export async function checkBinaryAvailable(
  command: string,
  args: string[] = ['--version'],
): Promise<{ available: boolean; version: string | null }> {
  try {
    const { stdout } = await execFileAsync(command, args, { timeout: 15_000 });
    const firstLine = stdout.trim().split(/\r?\n/)[0] ?? null;
    return { available: true, version: firstLine };
  } catch {
    return { available: false, version: null };
  }
}

function sanitizeTaskPrefix(taskId: string): string {
  const clean = taskId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean) {
    throw new PermanentDownloadError('Invalid task ID for file naming');
  }
  return clean;
}

function validateDownloadUrl(postUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(postUrl);
  } catch {
    throw new PermanentDownloadError(`Invalid video URL: ${postUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PermanentDownloadError(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  return parsed.toString();
}

async function removeExistingTaskVideos(prefix: string): Promise<void> {
  const videosDir = getVideosDir();
  const entries = await fs.readdir(videosDir).catch(() => []);
  await Promise.all(
    entries
      .filter((name) => name === `${prefix}.mp4` || name.startsWith(`${prefix}.`) || name.startsWith(`${prefix}-manual-`))
      .map((name) => safeDeleteFile(path.join(videosDir, name))),
  );
}

async function runYtDlp(
  safeUrl: string,
  targetDir: string,
  prefix: string,
): Promise<{ videoFilename: string; fullPath: string }> {
  const outputTemplate = path.join(targetDir, `${prefix}.%(ext)s`);
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--restrict-filenames',
    '--merge-output-format',
    'mp4',
    '-f',
    'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b',
    '--max-filesize',
    '200M',
    '-o',
    outputTemplate,
    '--print',
    'after_move:filepath',
    '--',
    safeUrl,
  ];

  let stdout = '';
  try {
    const result = await execFileAsync(env.YT_DLP_PATH, args, {
      timeout: env.DOWNLOAD_TIMEOUT_MS,
      maxBuffer: 10 * 1024 * 1024,
    });
    stdout = result.stdout;
  } catch (err) {
    const execErr = err as NodeJS.ErrnoException & {
      stderr?: string;
      killed?: boolean;
      signal?: string;
    };
    if (execErr.code === 'ENOENT') {
      throw new PermanentDownloadError(
        `yt-dlp binary not found (${env.YT_DLP_PATH}). Install yt-dlp or upload MP4 manually via tikdownloader.io.`,
      );
    }
    if (execErr.killed || execErr.signal === 'SIGTERM') {
      throw new Error(`yt-dlp timed out after ${Math.round(env.DOWNLOAD_TIMEOUT_MS / 1000)}s`);
    }
    const detail = execErr.stderr?.trim() || execErr.message || 'Unknown yt-dlp error';
    const trimmedDetail = detail.split(/\r?\n/).slice(-3).join(' ').slice(0, 400);
    throw new Error(`yt-dlp failed: ${trimmedDetail}`);
  }

  const printedLine = stdout
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .pop();

  let finalFilename: string | null = null;
  if (printedLine) {
    const base = path.basename(printedLine);
    try {
      finalFilename = assertSafeFilename(base);
    } catch {
      finalFilename = null;
    }
  }

  if (!finalFilename) {
    const entries = await fs.readdir(targetDir);
    const match = entries.find((name) => name.startsWith(`${prefix}.`) && !name.endsWith('.part'));
    if (match) {
      finalFilename = assertSafeFilename(match);
    }
  }

  if (!finalFilename) {
    throw new Error('yt-dlp completed without producing a video file');
  }

  const fullPath = path.join(targetDir, finalFilename);
  const stat = await fs.stat(fullPath).catch(() => null);
  if (!stat || stat.size === 0) {
    throw new Error('Downloaded video file is missing or empty');
  }

  return { videoFilename: finalFilename, fullPath };
}

export type TikTokMetadata = {
  title: string | null;
  contentDesc: string[];
  authorNickname: string | null;
  authorUsername: string | null;
  musicTitle: string | null;
  duration: number | null;
  coverUrl: string | null;
};

type TikWmResponse = {
  code?: number;
  msg?: string;
  data?: {
    title?: string;
    content_desc?: string[];
    duration?: number;
    cover?: string;
    origin_cover?: string;
    play?: string;
    hdplay?: string;
    wmplay?: string;
    music_info?: {
      title?: string;
    };
    author?: {
      nickname?: string;
      unique_id?: string;
    };
  };
};

let tikWmChain: Promise<unknown> = Promise.resolve();
let lastTikWmCallAt = 0;

async function scheduleTikWmCall<T>(fn: () => Promise<T>): Promise<T> {
  const next = tikWmChain.then(async () => {
    const elapsed = Date.now() - lastTikWmCallAt;
    if (elapsed < 1200) {
      await new Promise((resolve) => setTimeout(resolve, 1200 - elapsed));
    }
    lastTikWmCallAt = Date.now();
    return fn();
  });
  tikWmChain = next.catch(() => {});
  return next;
}

function toTikTokMetadata(data: NonNullable<TikWmResponse['data']>): TikTokMetadata {
  return {
    title: data.title?.trim() || null,
    contentDesc: Array.isArray(data.content_desc) ? data.content_desc : [],
    authorNickname: data.author?.nickname?.trim() || null,
    authorUsername: data.author?.unique_id?.trim() || null,
    musicTitle: data.music_info?.title?.trim() || null,
    duration: typeof data.duration === 'number' ? data.duration : null,
    coverUrl: data.cover?.trim() || data.origin_cover?.trim() || null,
  };
}

async function fetchTikWmInfo(safeUrl: string): Promise<NonNullable<TikWmResponse['data']>> {
  return scheduleTikWmCall(async () => {
    const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(safeUrl)}&hd=1`;

    let payload: TikWmResponse | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const apiRes = await fetch(apiUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        },
        signal: AbortSignal.timeout(20_000),
      });

      if (!apiRes.ok) {
        throw new Error(`TikWM API returned HTTP ${apiRes.status}`);
      }

      payload = (await apiRes.json()) as TikWmResponse;
      if (payload.code === 0 && payload.data) {
        return payload.data;
      }

      if (attempt < 2 && payload.msg?.toLowerCase().includes('limit')) {
        await new Promise((resolve) => setTimeout(resolve, 1300));
        continue;
      }
      break;
    }

    throw new Error(payload?.msg || 'TikWM did not return video metadata');
  });
}

export async function fetchTikTokMetadata(postUrl: string): Promise<TikTokMetadata | null> {
  try {
    const safeUrl = validateDownloadUrl(postUrl);
    const data = await fetchTikWmInfo(safeUrl);
    return toTikTokMetadata(data);
  } catch {
    return null;
  }
}

export async function fetchImageAsBase64(imageUrl: string): Promise<{
  mimeType: string;
  data: string;
} | null> {
  try {
    const res = await fetch(imageUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        Referer: 'https://www.tiktok.com/',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'image/jpeg';
    if (!contentType.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 4 * 1024 * 1024) return null;
    return { mimeType: contentType, data: buf.toString('base64') };
  } catch {
    return null;
  }
}

async function downloadViaTikWm(
  safeUrl: string,
  targetDir: string,
  prefix: string,
): Promise<{ videoFilename: string; fullPath: string }> {
  const data = await fetchTikWmInfo(safeUrl);
  const mediaUrl = data.hdplay || data.play || data.wmplay;

  if (!mediaUrl) {
    throw new Error('TikWM did not return a downloadable video URL');
  }

  const videoRes = await fetch(mediaUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      Referer: 'https://www.tiktok.com/',
    },
    signal: AbortSignal.timeout(env.DOWNLOAD_TIMEOUT_MS),
  });

  if (!videoRes.ok || !videoRes.body) {
    throw new Error(`TikTok CDN returned HTTP ${videoRes.status}`);
  }

  const videoFilename = assertSafeFilename(`${prefix}.mp4`);
  const fullPath = path.join(targetDir, videoFilename);
  await pipeline(
    Readable.fromWeb(videoRes.body as unknown as import('node:stream/web').ReadableStream),
    createWriteStream(fullPath),
  );

  const stat = await fs.stat(fullPath).catch(() => null);
  if (!stat || stat.size === 0) {
    await safeDeleteFile(fullPath);
    throw new Error('Downloaded video file from TikWM is empty');
  }

  return { videoFilename, fullPath };
}

async function downloadWithFallback(
  safeUrl: string,
  targetDir: string,
  prefix: string,
): Promise<{ videoFilename: string; fullPath: string }> {
  try {
    return await runYtDlp(safeUrl, targetDir, prefix);
  } catch (ytErr) {
    try {
      return await downloadViaTikWm(safeUrl, targetDir, prefix);
    } catch (fallbackErr) {
      const primaryMsg = ytErr instanceof Error ? ytErr.message : String(ytErr);
      const secondaryMsg =
        fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
      throw new Error(`${primaryMsg} | Fallback failed: ${secondaryMsg}`);
    }
  }
}

export async function downloadTikTokVideo(
  taskId: string,
  postUrl: string,
): Promise<{ videoFilename: string; fullPath: string }> {
  await ensureStorageDirs();

  const prefix = sanitizeTaskPrefix(taskId);
  const safeUrl = validateDownloadUrl(postUrl);
  const videosDir = getVideosDir();

  await removeExistingTaskVideos(prefix);
  return downloadWithFallback(safeUrl, videosDir, prefix);
}

export async function downloadTikTokVideoToTemp(
  postUrl: string,
): Promise<{ fullPath: string; ext: string; cleanup: () => Promise<void> }> {
  const safeUrl = validateDownloadUrl(postUrl);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'video-manage-dl-'));

  try {
    const { videoFilename, fullPath } = await downloadWithFallback(safeUrl, tempDir, 'clip');
    const ext = path.extname(videoFilename).replace(/^\./, '') || 'mp4';
    return {
      fullPath,
      ext,
      cleanup: async () => {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      },
    };
  } catch (err) {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Fetches TikTok metadata and downloads a lightweight temp clip (standard play stream)
 * in a single TikWM lookup for fast AI inspection, falling back to yt-dlp if needed.
 */
export async function downloadTikTokForAi(postUrl: string): Promise<{
  metadata: TikTokMetadata | null;
  fullPath: string;
  cleanup: () => Promise<void>;
}> {
  const safeUrl = validateDownloadUrl(postUrl);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'video-manage-ai-dl-'));
  const cleanup = async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    let tikWmErrMsg: string | null = null;
    try {
      const data = await fetchTikWmInfo(safeUrl);
      const metadata = toTikTokMetadata(data);
      const mediaUrl = data.play || data.hdplay || data.wmplay;
      if (mediaUrl) {
        const videoRes = await fetch(mediaUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
            Referer: 'https://www.tiktok.com/',
          },
          signal: AbortSignal.timeout(env.DOWNLOAD_TIMEOUT_MS),
        });
        if (videoRes.ok && videoRes.body) {
          const fullPath = path.join(tempDir, 'clip.mp4');
          await pipeline(
            Readable.fromWeb(
              videoRes.body as unknown as import('node:stream/web').ReadableStream,
            ),
            createWriteStream(fullPath),
          );
          const stat = await fs.stat(fullPath).catch(() => null);
          if (stat && stat.size > 0) {
            return { metadata, fullPath, cleanup };
          }
        }
      }
      tikWmErrMsg = 'TikWM did not return a valid video stream';
    } catch (tikErr) {
      tikWmErrMsg = tikErr instanceof Error ? tikErr.message : String(tikErr);
    }

    try {
      const { fullPath } = await runYtDlp(safeUrl, tempDir, 'clip');
      return { metadata: null, fullPath, cleanup };
    } catch (ytErr) {
      const ytMsg = ytErr instanceof Error ? ytErr.message : String(ytErr);
      throw new Error(`${tikWmErrMsg} | ${ytMsg}`);
    }
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export function buildDownloadFilename(task: {
  slotIndex: number;
  pin?: string | null;
  postUrl: string;
  ext?: string;
}): string {
  const ext = (task.ext ?? 'mp4').replace(/[^a-zA-Z0-9]/g, '') || 'mp4';
  const rawSlug = task.pin?.trim()
    ? task.pin.trim()
    : task.postUrl.match(/\/video\/(\d+)/)?.[1] ?? 'video';
  const slug = rawSlug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  return `slot-${task.slotIndex}-${slug || 'video'}.${ext}`;
}

export async function saveUploadedVideo(
  taskId: string,
  buffer: Buffer,
  ext = 'mp4',
): Promise<{ videoFilename: string; fullPath: string }> {
  await ensureStorageDirs();

  if (buffer.length === 0) {
    throw new PermanentDownloadError('Uploaded video file is empty');
  }

  const cleanExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!['mp4', 'mov', 'webm', 'm4v'].includes(cleanExt)) {
    throw new PermanentDownloadError(`Unsupported video format: ${ext}`);
  }

  const prefix = sanitizeTaskPrefix(taskId);
  await removeExistingTaskVideos(prefix);

  const videoFilename = assertSafeFilename(`${prefix}-manual-${Date.now()}.${cleanExt}`);
  const fullPath = path.join(getVideosDir(), videoFilename);
  await fs.writeFile(fullPath, buffer);

  return { videoFilename, fullPath };
}

export function getManualDownloadFallback(postUrl: string) {
  return {
    provider: 'tikdownloader.io',
    helperUrl: 'https://tikdownloader.io/',
    postUrl,
  };
}
