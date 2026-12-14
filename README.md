# ClipsManager

**ClipsManager** is a full-stack web application for managing daily TikTok movie/TV clip queues, direct-to-device HD video downloads, and AI-powered movie/series identification and Instagram Reels copywriting across three delivery boards (`B1`, `B2`, and `B3`).

- **Live Frontend (Vercel):** https://clipsmanager.vercel.app
- **Live Backend API (Railway):** https://clipsmanager-backend-production.up.railway.app

---

## Key Features

### 1. Multi-Board Daily Quota Management (`B1`, `B2`, `B3`)
- **Configurable Daily Targets:** `B1` (20 videos/day), `B2` (20 videos/day), and `B3` (10 videos/day) stored in PostgreSQL (`Sheet.dailyQuota`).
- **Operations Dashboard (`/`):** Live KPI cards for today's fill progress, total active queue, review/adjustment/rejected counts, approved & scheduled totals, per-board status breakdowns, and an attention queue.
- **Google Sheets-Style Workspace (`/sheets/[code]`):** Day-grouped tables displaying `Post Links`, `taglines`, `Caption`, `pin`, `Status`, and row actions, with search filtering, status filtering, and inline cell editing.

### 2. Smart Queue Allocation, Cascading Pull-Up & Empty Day Cleanup
- **Bulk Link Paste & Preview:** Paste single or multi-line TikTok URLs (`BulkPasteModal`), automatically normalizing tracking query parameters, stitching wrapped URLs, flagging invalid/duplicate links, and previewing day allocation before saving.
- **Automatic Overflow Allocation:** Links fill today's remaining quota slots first and spill sequentially into tomorrow and future days.
- **Atomic Cascading Shift on Delete:** Deleting a faulty link runs inside a `prisma.$transaction` (`rebalanceSheetQueue`) with row-level sheet locking (`SELECT ... FOR UPDATE`), pulling subsequent items and future days' `slot #1` items up across open days without touching closed days.
- **Delete Day Action:** Delete an entire active day batch and all of its links at once, backed by a styled confirmation modal (`ConfirmModal`) for both single-link and whole-day deletions.
- **No Empty Day Sheets:** Day batches with zero links are automatically deleted rather than kept empty.

### 3. Completed History Workflow (`/history`)
- **Close Day:** Closing a non-empty day locks its tasks (`isClosed = true`, records `closedAt`) and moves it out of the active board into **Completed History**.
- **Ordered by Most Recently Closed:** `/history` lists closed day sheets newest-closed first, with `All Sheets / B1 / B2 / B3` filter tabs, search, read-only tables, **Download** / **Download All**, and **Unlock to Active** to reopen a closed day back to its board.

### 4. Direct-to-Device HD Video Download & Sequential Batch Download
- **Direct Device Download:** Clicking **Download** on any row streams the watermark-free HD MP4 (`1080p` via `yt-dlp` with automatic TikWM `hd=1` fallback) directly to your device (`Content-Disposition: attachment`) using temporary storage in `os.tmpdir()` that is cleaned up immediately after streaming.
- **Automatic Status Transition:** Completing a download automatically moves `pending` / `downloading` tasks to **`downloaded`**.
- **Sequential `Download All`:** Downloads every video in a day sheet strictly one by one (`1 → 2 → 3 ...`) with live progress and a **Stop Download** button so browsers commit each file cleanly without concurrent download collisions.
- **Media & Frame Preview Fallback:** Includes `MediaPreviewModal` for HTML5 playback, manual MP4/MOV/WebM upload (`POST /api/tasks/:id/upload-video`), custom timestamp `ffmpeg` frame capture (`POST /api/tasks/:id/capture-frame`), and a PostgreSQL `FOR UPDATE SKIP LOCKED` background `PipelineJob` worker.

### 5. Two-Step Screenshot-First AI Identification & Copywriting
- **Step 1 — Visual & Audio Identification:** Temporarily extracts the TikTok cover image, opening frame + 5 spread screenshots (`ffmpeg`), and compact MP3 audio (`os.tmpdir()` cleaned immediately) and sends them to Google Gemini (`gemini-3.5-flash-lite` with `gemini-3.1-flash-lite` fallback) to read burned-in titles/episode cards, detect spoken dialogue, identify the Movie/TV Series (`pin` formatted as `Title (YYYY)`, `Title (YYYY–YYYY)`, or `Title (YYYY–Present)`), and summarize what happens in the scene.
- **Step 2 — Master Prompt Caption & Tagline Generation:** Generates 5 distinct American English Reels captions (varied fan/character/performance/atmospheric/witty angles, avoiding AI clichés) and selects:
  - **`🔥 BEST`** → populates `Caption`
  - **`SCENE TAGLINE`** → selects the caption that describes the scene best for `taglines`
- **Strict Formatting Rules:** Automatically expands contractions (`he's` → `he is`, `don't` → `do not`), removes punctuation/expression marks (`.`, `,`, `-`, `!`, `?`, `'`, `"`), and enforces proper sentence capitalization (`sanitizeSocialText`).
- **Analyze, Analyze All & AI Review Drawer (`TaskReviewDrawer`):**
  - **Analyze** per row or **Analyze All** for an entire day batch via background `PipelineJob`s with live auto-polling.
  - **Review Drawer** showing confidence score, detected scene/dialogue, clarification alerts when a clip is unclear, `pin` + hint editors, **Confirm Pin & Generate**, quick status buttons, and 1-click **Use as Tagline**, **Use as Caption**, and **Copy** controls on all 5 options.
- **One-Click Table Copy Icons:** Dedicated copy icon buttons (`CopyIconButton`) on `Post Links`, `taglines`, `Caption`, and `pin` in both active sheets and Completed History.

---

## Tech Stack & Project Structure

```text
video-manage/
├── frontend/                     # Next.js 15 (App Router, TypeScript, Tailwind CSS v4)
│   └── src/
│       ├── app/                  # /, /sheets/[code], /history
│       ├── components/           # AppShell, DashboardClient, SheetWorkspaceClient,
│       │                         # BatchTable, CompletedHistoryClient, BulkPasteModal,
│       │                         # TaskReviewDrawer, MediaPreviewModal, ConfirmModal, CopyIconButton
│       └── lib/api.ts            # REST API client & sequential download runner
├── backend/                      # Express 5 (TypeScript, ESM) + Prisma + PostgreSQL
│   ├── Dockerfile                # Node 22 + ffmpeg + yt-dlp + Prisma production image
│   ├── prisma/                   # schema.prisma, migrations/, seed.ts
│   └── src/
│       ├── config/env.ts         # Zod-validated environment configuration
│       ├── routes/               # health, sheets, tasks, media, pipeline
│       └── services/             # queue, url, downloader, frame, ai, jobRunner, storage
├── render.yaml                   # Render Docker blueprint for backend
└── docker-compose.yml            # Local PostgreSQL service
```

---

## REST API Overview

- **Health & Pipeline:** `GET /api/health`, `GET /api/pipeline/status`
- **Sheets & History:**
  - `GET /api/sheets`
  - `GET /api/sheets/dashboard`
  - `GET /api/sheets/history?sheet=ALL|B1|B2|B3`
  - `GET /api/sheets/:code/batches`
  - `POST /api/sheets/:code/tasks`
  - `POST /api/sheets/:code/rebalance`
  - `POST /api/sheets/:code/batches/:batchId/close`
  - `POST /api/sheets/:code/batches/:batchId/unlock`
  - `POST /api/sheets/:code/batches/:batchId/analyze`
  - `DELETE /api/sheets/:code/batches/:batchId`
- **Tasks & Media:**
  - `PATCH /api/tasks/:id`
  - `DELETE /api/tasks/:id`
  - `GET /api/tasks/:id/download-file`
  - `POST /api/tasks/:id/download`
  - `POST /api/tasks/:id/upload-video`
  - `POST /api/tasks/:id/capture-frame`
  - `POST /api/tasks/:id/analyze`
  - `POST /api/tasks/:id/confirm-generate`
  - `GET /api/media/videos/:filename`, `GET /api/media/frames/:filename`

---

## Local Development

### Prerequisites
- Node.js 20+ (tested on Node 24)
- PostgreSQL database
- `ffmpeg`, `ffprobe`, and `yt-dlp` installed on `PATH`

### 1. Backend Setup
```bash
cd backend
cp .env.example .env   # Set DATABASE_URL and GEMINI_API_KEY
npm install
npx prisma generate
npx prisma db push
npm run prisma:seed
npm run dev            # Runs on http://localhost:4000
```

### 2. Frontend Setup
```bash
cd frontend
cp .env.example .env.local   # NEXT_PUBLIC_API_URL=http://localhost:4000
npm install
npm run dev                  # Runs on http://localhost:3000
```

### 3. Tests & Quality Checks
```bash
# Backend typecheck, build, and unit tests (16 tests)
npm --prefix backend run typecheck
npm --prefix backend run build
npm --prefix backend test

# Frontend typecheck and lint
npm --prefix frontend run typecheck
npm --prefix frontend run lint -- src
```

---

## Deployment

- **Frontend (Vercel):** Root directory `frontend`, with `NEXT_PUBLIC_API_URL` set to the deployed backend URL.
- **Backend (Railway / Docker):** Deployed from `backend/Dockerfile` (`rootDirectory: /backend`), with `PORT`, `NODE_ENV=production`, `CORS_ORIGIN`, `DATABASE_URL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, and `GEMINI_FALLBACK_MODEL`.
