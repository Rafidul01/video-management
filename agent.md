# ClipsManager — Project Context & Implementation Plan (`agent.md`)

> **Purpose of this file:** Persistent architectural blueprint, domain rules, and step-by-step build plan for the **ClipsManager** web application (formerly Video Manage). Future sessions should read this file first before scaffolding or modifying code.

---

## 1. Project Overview & Tech Stack

**Goal:** Replace manual Google Sheets tracking + manual TikTok downloading + manual screenshot/AI movie lookup + manual copywriting with a unified web application.

- **Frontend:** Next.js (App Router, TypeScript, Tailwind CSS) — separate project in `frontend/`
- **Backend:** Express.js (TypeScript, ESM `"type": "module"`, REST API + background job worker) — separate project in `backend/`
- **ORM:** Prisma (`backend/prisma/schema.prisma`)
- **Database:** PostgreSQL (`docker-compose.yml` or local Homebrew PostgreSQL)
- **Media / Pipeline Tools (Backend):**
  - Video downloading: `yt-dlp` primary + TikWM (`hd=1`) API fallback + manual MP4 upload fallback; direct-to-device downloads stream via `os.tmpdir()` and clean up immediately without retaining videos on backend disk
  - Screenshot & audio prep: `ffmpeg` / `ffprobe` (captures TikTok cover + opening frame + 5 spread screenshots + compact mono MP3 audio in `os.tmpdir()` for AI inspection, plus custom timestamp frame capture)
  - AI Vision & Copy Generation: Google Gemini API (`gemini-3.5-flash-lite` primary + `gemini-3.1-flash-lite` fallback) using a 2-step screenshot-first flow (Step 1: identify Movie/TV Series & scene; Step 2: generate 5 Master Prompt captions and select `Caption` + `tagline` from them)

---

## 2. Core Business Domain & Workflow

### 2.1 Sheets & Daily Quotas
There are **3 independent boards/sheets** with fixed daily delivery targets:
| Sheet Code | Daily Delivery Quota |
| --- | --- |
| `B1` | **20** videos / day |
| `B2` | **20** videos / day |
| `B3` | **10** videos / day |

*(Store `dailyQuota` in the `Sheet` table so quotas are configurable in DB if they ever change.)*

### 2.2 Spreadsheet Columns (Reference: Google Sheet `tanveer B3`)
1. **Post Links** — TikTok video URL (`https://www.tiktok.com/@user/video/...`)
2. **taglines** — Short, punchy 1-line hook describing the scene
3. **Caption** — Engaging social post caption for the clip
4. **pin** — Confirmed Movie or TV Series name with release year(s), e.g.:
   - `Bullet Train (2022)`
   - `A Discovery of Witches (2018–2022)`
   - `St Vincent (2014)`
5. **Status** — Workflow state (color-coded dropdown)

### 2.3 End-to-End Video Processing Workflow
1. **Link Ingestion:** Admin adds a single TikTok URL or bulk-pastes multiple URLs (newline-separated) into a chosen sheet (`B1`, `B2`, or `B3`). Pasting links leaves them in `PENDING` without auto-downloading to backend storage.
2. **Auto-Allocation & Empty Day Cleanup:** Links fill Today's available quota slots first; any overflow spills sequentially into Tomorrow, Day+2, etc. Day batches with zero links are automatically deleted (no empty day sheets).
3. **Direct-to-Device Video Download:** Clicking **Download** (or **Download All** sequentially 1 → 2 → 3...) streams the watermark-free HD MP4 directly to the user's device via `os.tmpdir()` cleanup and moves `PENDING` / `DOWNLOADING` tasks to `DOWNLOADED`.
4. **Two-Step Screenshot-First AI Analysis (`Analyze` / sequential `Analyze All`):**
   Runs sequentially 1 → 2 → 3... with a **Stop Analyze** control (just like **Download All**), updating each row on completion without creating background polling loops:
   - **Step 1 (Identify):** Temporarily extracts cover + opening frame + 5 spread screenshots + compact audio, then runs Gemini to read on-screen titles/episode cards, detect dialogue, and propose `pin` (`Title (Years)`) + factual `detectedScene`. If unclear, sets `NEED_ADJUSTMENT` with a `clarificationQuestion`.
   - **Step 2 (Copy & Tagline Selection):** Generates 5 distinct Reels captions (proper capitalization, zero punctuation/contractions like `he is` / `do not`), picking the `🔥 BEST` caption as `Caption` and the clearest scene-descriptive caption (`isTagline`) as `taglines` (no separate tagline generation).
5. **Review, Close & Completed History:** Admin reviews/swaps any of the 5 generated options in `TaskReviewDrawer`, copies fields via `CopyIconButton`, or closes a completed day—moving it out of the active board to `/history` (ordered newest-closed first).

### 2.4 Task Statuses
Every link/task starts in `PENDING` and has one of the following statuses (admin can manually override at any time):
- `PENDING` (`pending`) — Newly queued link awaiting download worker pickup
- `DOWNLOADING` (`downloading`) — Fetch & frame extraction in progress
- `DOWNLOADED` (`downloaded`) — Video + frames ready; awaiting identification/generation
- `READY_FOR_REVIEW` (`ready for review`) — `taglines`, `Caption`, and `pin` populated; awaiting review
- `NEED_ADJUSTMENT` (`need adjustment`) — Reviewer requested edits to title, tagline, or caption
- `REJECTED` (`rejected`) — Unusable/faulty clip (highlighted red; can be deleted to trigger cascade replacement)
- `APPROVED` (`approved`) — Finalized and ready to post
- `SCHEDULED` (`scheduled`) — Scheduled for posting/delivery

---

## 3. Critical Scheduling & Cascading Shift Rules

This is the core invariant of the application. All mutations to a sheet's queue **must run inside a `prisma.$transaction`** with appropriate locking so slot ordering never drifts.

### 3.1 Bulk Add / Overflow Allocation
- Example (`B3`, `dailyQuota = 10`):
  - Today currently has `0/10` items.
  - Admin pastes `14` valid links.
  - Links `1..10` go to **Today** (`slotIndex 1..10`).
  - Links `11..14` go to **Tomorrow** (`slotIndex 1..4`).
  - Tomorrow's slots `5..10` remain **empty** placeholders in the UI.
- If Today already has `6/10` items and admin pastes `7` links:
  - Links `1..4` fill Today's remaining slots `7..10`.
  - Links `5..7` spill to Tomorrow's slots `1..3`.

### 3.2 Faulty Link Deletion & Cascading Pull-Up
- **Rule:** When an admin deletes a faulty link at `(day D, slot S)` in a sheet:
  1. Remove the faulty link record (or soft-archive into an audit/deleted log if history is needed, freeing its slot).
  2. Within the active queue (`day >= D`, excluding locked/past archived days):
     - All subsequent items in `day D` (`slot > S`) shift up by 1 (`slotIndex - 1`).
     - The first item of `day D + 1` (`slot 1`) moves into the last slot of `day D` (`slot = dailyQuota`).
     - All remaining items in `day D + 1` shift up by 1, pulling `day D + 2`'s `slot 1` into `day D + 1`'s last slot, and so on across all future days.
  3. **Empty trailing slot rule:** If there is no next link in `day D + 1` (end of queue), the vacated last slot remains **empty** (e.g. Today shows `9/10` filled and slot `10` is an empty box).
- **Important Edge Case:** What if `day D` was not full (e.g., `B3` Today had `7` items, slots `8..10` empty, and Tomorrow has `0` items) and slot `3` is deleted?
  - Items `4..7` shift to `3..6`; slots `7..10` are empty.
- **Important Edge Case:** Past completed/delivered days (`targetDate < activeQueueStartDate` or explicitly locked/closed days) **must NOT shift** when editing Today or future days.

### 3.3 Recommended Queue Representation
Model each sheet with:
- `DailyBatch` (`id`, `sheetId`, `batchDate`, `isClosed`) — unique `(sheetId, batchDate)`
- `VideoTask` (`id`, `sheetId`, `batchId`, `slotIndex`, `postUrl`, `normalizedUrl`, `status`, ...) — unique `(batchId, slotIndex)`

**Helper algorithm (`rebalanceSheetQueue(tx, sheetId, fromDate)`):**
1. Lock the sheet row (`SELECT ... FOR UPDATE`) to serialize concurrent edits on the same sheet.
2. Fetch all non-closed `DailyBatch` records for `sheetId` where `batchDate >= fromDate`, ordered by `batchDate ASC`.
3. Collect all `VideoTask` items in those batches ordered by `(batchDate ASC, slotIndex ASC)`.
4. Re-assign sequential slots `(batchIndex = floor(i / quota), slotIndex = (i % quota) + 1)`, creating future `DailyBatch` rows if needed and removing empty trailing future batches (keeping Today's batch even if empty).
5. Use a two-phase slot update (or temporary negative `slotIndex`) inside the transaction so unique `(batchId, slotIndex)` constraints never collide during re-numbering.

*(Because `rebalanceSheetQueue` runs atomically on delete and append, the slot invariant is guaranteed under any sequence of single adds, bulk pastes, and middle-of-day deletions.)*

---

## 4. Repository Structure (Separate Frontend & Backend, ESM)

```text
video-manage/
├── agent.md                      # This file (context & roadmap)
├── README.md                     # Feature overview, API, local & cloud setup
├── docker-compose.yml            # Local PostgreSQL service
├── render.yaml                   # Render Docker blueprint for backend
├── .gitignore
├── frontend/                     # Separate Next.js project (App Router, TypeScript, Tailwind)
│   ├── src/
│   │   ├── app/
│   │   │   ├── page.tsx                  # Operations Dashboard (/)
│   │   │   ├── history/page.tsx          # Completed History (/history)
│   │   │   └── sheets/[code]/page.tsx    # B1 / B2 / B3 sheet workspace
│   │   ├── components/
│   │   │   ├── AppShell.tsx
│   │   │   ├── DashboardClient.tsx
│   │   │   ├── SheetWorkspaceClient.tsx
│   │   │   ├── BatchTable.tsx            # Day-grouped table, Analyze All, Download All, Delete Day
│   │   │   ├── CompletedHistoryClient.tsx# Closed day sheets ordered by closedAt DESC
│   │   │   ├── BulkPasteModal.tsx        # Single/Bulk URL paste + validation preview
│   │   │   ├── TaskReviewDrawer.tsx      # 5 AI caption options (Use as Tagline / Caption), pin & hints
│   │   │   ├── MediaPreviewModal.tsx     # Video player, frame capture, manual MP4 upload
│   │   │   ├── ConfirmModal.tsx          # Delete / Delete Day confirmation modal
│   │   │   ├── CopyIconButton.tsx        # One-click copy icon for links, tagline, caption, pin
│   │   │   └── StatusBadgeDropdown.tsx
│   │   └── lib/api.ts                    # REST client & sequential Download All / Analyze All runners
│   └── package.json
└── backend/                      # Separate Express + Prisma project ("type": "module")
    ├── Dockerfile                # Node 22 + ffmpeg + yt-dlp + Prisma production image
    ├── prisma/
    │   ├── schema.prisma
    │   └── seed.ts                       # Seeds B1 (20), B2 (20), B3 (10)
    ├── src/
    │   ├── index.ts                      # Express app bootstrap + job runner
    │   ├── config/env.ts
    │   ├── db/prisma.ts
    │   ├── routes/
    │   │   ├── health.routes.ts
    │   │   ├── sheets.routes.ts
    │   │   ├── tasks.routes.ts
    │   │   ├── media.routes.ts
    │   │   └── pipeline.routes.ts
    │   ├── services/
    │   │   ├── queue.service.ts          # Bulk add, delete + cascade shift, delete day, history
    │   │   ├── queue.math.ts
    │   │   ├── url.service.ts            # TikTok URL normalization & dedupe
    │   │   ├── downloader.service.ts     # yt-dlp + TikWM hd=1 fallback + temp stream + metadata
    │   │   ├── frame.service.ts          # ffmpeg screenshots & AI inspection media prep
    │   │   ├── ai.service.ts             # 2-step Gemini Vision/Audio identification + Master Prompt
    │   │   ├── storage.service.ts        # Safe media path resolution & cleanup
    │   │   ├── jobRunner.service.ts      # Event-driven DB job worker (FOR UPDATE SKIP LOCKED, zero idle polling)
    │   │   └── __tests__/                # queue.test.ts, phase4.test.ts, phase5.test.ts
    │   └── middleware/error.ts
    ├── storage/                          # Local dev media storage (gitignored)
    │   ├── videos/
    │   └── frames/
    ├── tsconfig.json                     # NodeNext ESM
    └── package.json
```

---

## 5. Prisma Data Model (Draft)

```prisma
enum SheetCode {
  B1
  B2
  B3
}

enum TaskStatus {
  PENDING
  DOWNLOADING
  DOWNLOADED
  READY_FOR_REVIEW
  NEED_ADJUSTMENT
  REJECTED
  APPROVED
  SCHEDULED
}

enum JobType {
  DOWNLOAD_VIDEO
  EXTRACT_FRAMES
  IDENTIFY_MEDIA
  GENERATE_COPY
}

enum JobState {
  PENDING
  RUNNING
  COMPLETED
  FAILED
}

model Sheet {
  id         String       @id @default(cuid())
  code       SheetCode    @unique
  name       String
  dailyQuota Int          // B1=20, B2=20, B3=10
  batches    DailyBatch[]
  tasks      VideoTask[]
  createdAt  DateTime     @default(now())
  updatedAt  DateTime     @updatedAt
}

model DailyBatch {
  id        String      @id @default(cuid())
  sheetId   String
  sheet     Sheet       @relation(fields: [sheetId], references: [id], onDelete: Cascade)
  batchDate DateTime    @db.Date
  isClosed  Boolean     @default(false)
  closedAt  DateTime?
  tasks     VideoTask[]
  createdAt DateTime    @default(now())
  updatedAt DateTime    @updatedAt

  @@unique([sheetId, batchDate])
  @@index([sheetId, batchDate])
  @@index([isClosed, closedAt])
}

model VideoTask {
  id                  String     @id @default(cuid())
  sheetId             String
  sheet               Sheet      @relation(fields: [sheetId], references: [id], onDelete: Cascade)
  batchId             String
  batch               DailyBatch @relation(fields: [batchId], references: [id], onDelete: Cascade)
  slotIndex           Int        // 1..dailyQuota
  postUrl             String
  normalizedUrl       String
  status              TaskStatus @default(PENDING)

  // Downloaded media & screenshots
  videoPath           String?
  framePaths          String[]   @default([])
  selectedFramePath   String?
  downloadError       String?

  // AI identification & confirmation
  aiCandidateTitle    String?
  aiCandidateYear     String?
  aiConfidence        Float?
  aiRawResponse       Json?
  isTitleConfirmed    Boolean    @default(false)

  // Sheet deliverable columns
  tagline             String?
  caption             String?
  pin                 String?    // e.g. "Bullet Train (2022)"
  notes               String?

  jobs                PipelineJob[]
  createdAt           DateTime   @default(now())
  updatedAt           DateTime   @updatedAt

  @@unique([batchId, slotIndex])
  @@index([sheetId, normalizedUrl])
  @@index([status])
}

model PipelineJob {
  id          String   @id @default(cuid())
  taskId      String
  task        VideoTask @relation(fields: [taskId], references: [id], onDelete: Cascade)
  type        JobType
  state       JobState @default(PENDING)
  attempts    Int      @default(0)
  lastError   String?
  runAfter    DateTime @default(now())
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  @@index([state, runAfter])
}
```

---

## 6. REST API Endpoints (Express)

- **Health & Pipeline**
  - `GET /api/health` — Backend + PostgreSQL health check.
  - `GET /api/pipeline/status` — `PipelineJob` counts, `yt-dlp` & `ffmpeg` availability, recent failed jobs.
- **Sheets, Batches & History**
  - `GET /api/sheets` — List `B1`, `B2`, `B3` with task/batch counts.
  - `GET /api/sheets/dashboard` — Dashboard overview KPIs, board summaries, attention queue.
  - `GET /api/sheets/history?sheet=ALL|B1|B2|B3` — List closed non-empty day batches ordered by `closedAt DESC`.
  - `GET /api/sheets/:code/batches?days=14` — Fetch open non-empty day batches + active AI job IDs.
  - `POST /api/sheets/:code/batches/:batchId/close` — Lock/close a completed day (`closedAt`, removes empty batch if 0 links).
  - `POST /api/sheets/:code/batches/:batchId/unlock` — Unlock/reopen a closed day back to active sheet.
  - `POST /api/sheets/:code/batches/:batchId/analyze` — Queue **Analyze All** AI jobs (`IDENTIFY_MEDIA`) for an open day batch.
  - `DELETE /api/sheets/:code/batches/:batchId` — Delete an entire open day batch and all its tasks at once.
- **Tasks & Queue Operations**
  - `POST /api/sheets/:code/tasks` — Add 1 or bulk-paste N TikTok URLs; returns allocated day/slot mapping + duplicate/invalid report.
  - `PATCH /api/tasks/:id` — Update `status`, `tagline`, `caption`, `pin`, `selectedFramePath`, `notes`, `isTitleConfirmed`.
  - `DELETE /api/tasks/:id` — Delete faulty link and trigger `rebalanceSheetQueue` (cascading shift + empty day cleanup).
  - `POST /api/sheets/:code/rebalance` — Manual safety trigger to compact/rebalance active queue.
- **Media & AI Pipeline**
  - `GET /api/tasks/:id/download-file` — Stream watermark-free HD MP4 directly to user's device (temp cleanup, transitions `PENDING`/`DOWNLOADING` → `DOWNLOADED`).
  - `POST /api/tasks/:id/download` — Queue backend video download + frame extraction job.
  - `POST /api/tasks/:id/upload-video` — Manual MP4/MOV/WebM upload fallback.
  - `POST /api/tasks/:id/capture-frame` — Extract frame at a specific timestamp (seconds) from stored video.
  - `POST /api/tasks/:id/analyze` — Run 2-step screenshot-first AI identification + caption/tagline generation.
  - `POST /api/tasks/:id/confirm-generate` — Confirm/edit `pin` (+ optional scene/dialogue hints) and regenerate 5 caption options.
  - `GET /api/media/videos/:filename` & `GET /api/media/frames/:filename` — Serve stored clips & screenshots.

---

## 7. Phased Implementation Plan

### Phase 1 — Foundation & Database (MVP Core)
1. [x] Initialize separate `frontend/` (Next.js) and `backend/` (Express ESM `"type": "module"`, TypeScript `NodeNext`) projects.
2. [x] Add `docker-compose.yml` for PostgreSQL and `.env.example` / `.env` files.
3. [x] Configure Prisma (`backend/prisma/schema.prisma`, `seed.ts` for `B1=20`, `B2=20`, `B3=10`) and run `prisma generate`.
4. [x] Build Express server skeleton + `/api/health` + `/api/sheets` + error middleware.
5. [x] Run initial Prisma migration (`20261213125020_init`) & seed (`prisma/seed.ts`) against Prisma Postgres (`db.prisma.io`).

### Phase 2 — Queue Engine & Cascading Shift Logic
1. [x] Implement TikTok URL validation & normalization (`url.service.ts`) with duplicate detection.
2. [x] Implement `queue.service.ts` & `queue.math.ts`:
   - `enqueueLinks(sheetCode, urls)` (single + bulk overflow allocation)
   - `deleteAndShiftTask(taskId)` (atomic transaction + cascading pull-up across days)
   - `rebalanceSheetQueue(tx, sheetId, dailyQuota, anchorDate)`
3. [x] Add unit tests (`src/services/__tests__/queue.test.ts`) for URL normalization, quota overflow, and cascading delete shift.

### Phase 3 — Frontend Dashboard & Spreadsheet UI (Next.js)
1. [x] Build Dashboard Home (`/`) with KPI strip, Board progress cards (`B1`, `B2`, `B3`), and Review & Faulty Link Queue (`DashboardClient.tsx`, `AppShell.tsx`).
2. [x] Build Day-Grouped `BatchTable` (`/sheets/[code]`) matching Google Sheets ergonomics:
   - Day headers, empty quota slot placeholders, inline editing for `taglines`, `Caption`, `pin`, and color-coded `Status` dropdown.
   - Delete faulty link button triggering cascading pull-up shift.
3. [x] Build `BulkPasteModal` (single/bulk URL paste + preview allocation + validation).

### Phase 4 — Video Downloader & Frame Extractor
1. [x] Build `downloader.service.ts`:
   - Primary: `yt-dlp` (reliable CLI execution with timeout & safe file naming).
   - Optional adapter/UI helper for `tikdownloader.io` or manual MP4 upload if a link is geo/bot-blocked.
2. [x] Build `frame.service.ts` with `ffmpeg` to extract 3 keyframes on download completion + custom timestamp frame capture endpoint.
3. [x] Build PostgreSQL-backed background job runner (`PipelineJob` polling with `FOR UPDATE SKIP LOCKED`) so bulk pastes process asynchronously without blocking Express HTTP threads.

### Phase 5 — AI Identification, Confirmation & Copy Generation
1. [x] Build `ai.service.ts` (configurable provider, e.g., Gemini API):
   - `identifyMediaFromFrames(framePaths, metadata)` -> structured JSON `{ title, type, years, confidence, reasoning }`.
   - `generatePostCopy(pin, context, framePath)` -> structured JSON `{ tagline, caption }`.
2. [x] Build `TaskReviewDrawer` in Next.js:
   - Embedded HTML5 video player + frame selector + "Capture Current Frame".
   - AI guess confirmation box (`pin` editor + "Confirm & Generate Tagline/Caption").
   - Quick status buttons (`Ready for Review`, `Need Adjustment`, `Rejected`, `Approved`, `Scheduled`).

### Phase 6 — Polish, Export & Auth
1. Add CSV / TSV / Google Sheets-compatible copy-paste export per day batch (so team can still copy a whole day's `Post Links | taglines | Caption | pin | Status` block if needed).
2. Add admin/reviewer authentication (JWT or session) and audit log of status changes & deletions.
3. Add dashboard analytics (daily quota fulfillment across `B1`, `B2`, `B3`, bottleneck statuses).

---

## 8. Resolved Decisions & Production Deployment
1. **Video Downloading:** `yt-dlp` primary + TikWM (`hd=1`) fallback + manual MP4 upload; device downloads stream via `os.tmpdir()` with immediate temp cleanup.
2. **AI Provider:** Google Gemini API (`GEMINI_API_KEY`, defaulting to `gemini-3.5-flash-lite` with `gemini-3.1-flash-lite` fallback) using 2-step screenshot-first identification + Master Prompt copy generation (with sentence capitalization, expanded contractions, zero punctuation, and tagline chosen from the 5 captions).
3. **Database & Hosting Efficiency:** Neon PostgreSQL (`us-east-2`, auto-suspends when idle) synced via `npx prisma db push` + `prisma:seed`; Railway backend uses App Sleeping + event-driven `jobRunner` (`JOB_POLL_INTERVAL_MS=0`, 0 idle DB queries).
4. **Live Deployments (Deployed 2026-12-15):**
   - **Frontend (Vercel):** https://clipsmanager.vercel.app (project `rafiduls-projects/clipsmanager`, `NEXT_PUBLIC_API_URL` pointing to Railway)
   - **Backend (Railway):** https://clipsmanager-backend-production.up.railway.app (project `clipsmanager`, service `clipsmanager-backend` from `Rafidul01/video-management@main`, `backend/Dockerfile`)
   - **GitHub Repo:** https://github.com/Rafidul01/video-management
