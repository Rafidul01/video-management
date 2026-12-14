import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { healthRouter } from './routes/health.routes.js';
import { mediaRouter } from './routes/media.routes.js';
import { pipelineRouter } from './routes/pipeline.routes.js';
import { sheetsRouter } from './routes/sheets.routes.js';
import { tasksRouter } from './routes/tasks.routes.js';
import { startJobRunner, stopJobRunner } from './services/jobRunner.service.js';
import { ensureStorageDirs } from './services/storage.service.js';

const app = express();

const allowedOrigins = env.CORS_ORIGIN.split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: [
      ...new Set([
        ...allowedOrigins,
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        'https://clipsmanager.vercel.app',
        'https://clipsmanager-rafiduls-projects.vercel.app',
      ]),
    ],
    credentials: true,
    exposedHeaders: ['Content-Disposition'],
  }),
);
app.use(express.json({ limit: '2mb' }));

app.use('/api/health', healthRouter);
app.use('/api/sheets', sheetsRouter);
app.use('/api/tasks', tasksRouter);
app.use('/api/media', mediaRouter);
app.use('/api/pipeline', pipelineRouter);

app.use(notFoundHandler);
app.use(errorHandler);

const server = app.listen(env.PORT, async () => {
  await ensureStorageDirs();
  await startJobRunner();
  console.log(`Backend listening on http://localhost:${env.PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopJobRunner();
    server.close(() => {
      process.exit(0);
    });
  });
}
