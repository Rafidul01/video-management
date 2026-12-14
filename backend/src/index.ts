import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { healthRouter } from './routes/health.routes.js';
import { sheetsRouter } from './routes/sheets.routes.js';
import { tasksRouter } from './routes/tasks.routes.js';

const app = express();

const allowedOrigins = env.CORS_ORIGIN.split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: [...new Set([...allowedOrigins, 'http://localhost:3000', 'http://127.0.0.1:3000'])],
    credentials: true,
  }),
);
app.use(express.json({ limit: '2mb' }));

app.use('/api/health', healthRouter);
app.use('/api/sheets', sheetsRouter);
app.use('/api/tasks', tasksRouter);

app.use(notFoundHandler);
app.use(errorHandler);

app.listen(env.PORT, () => {
  console.log(`Backend listening on http://localhost:${env.PORT}`);
});
