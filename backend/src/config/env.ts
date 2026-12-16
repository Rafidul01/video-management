import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  STORAGE_DIR: z.string().default('./storage'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  GEMINI_FALLBACK_MODEL: z.string().default('gemini-3.1-flash-lite'),
  YT_DLP_PATH: z.string().default('yt-dlp'),
  FFMPEG_PATH: z.string().default('ffmpeg'),
  FFPROBE_PATH: z.string().default('ffprobe'),
  DOWNLOAD_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  ENABLE_JOB_RUNNER: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  JOB_POLL_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(0)
    .refine((v) => v === 0 || v >= 250, {
      message: 'JOB_POLL_INTERVAL_MS must be 0 (event-driven) or >= 250',
    })
    .default(0),
  JOB_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
});

export const env = envSchema.parse(process.env);
