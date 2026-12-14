# Video Manage — Project Context & Implementation Plan (`agent.md`)

> **Purpose of this file:** Persistent architectural blueprint, domain rules, and step-by-step build plan for the **Video Manage** web application. Future sessions should read this file first before scaffolding or modifying code.

---

## 1. Project Overview & Tech Stack

**Goal:** Replace manual Google Sheets tracking + manual TikTok downloading + manual screenshot/AI movie lookup + manual copywriting with a unified web application.

- **Frontend:** Next.js (App Router, TypeScript, Tailwind CSS) — separate project in `frontend/`
- **Backend:** Express.js (TypeScript, ESM `"type": "module"`, REST API + background job worker) — separate project in `backend/`
- **ORM:** Prisma (`backend/prisma/schema.prisma`)
- **Database:** PostgreSQL (`docker-compose.yml` or local Homebrew PostgreSQL)
- **Media / Pipeline Tools (Backend):**
  - Video downloading: Pluggable downloader (`yt-dlp` primary + `tikdownloader.io` adapter/manual upload fallback)
  - Screenshot extraction: `ffmpeg` (extract keyframes from downloaded MP4s + allow manual frame capture from UI)
  - AI Vision & Copy Generation: Multimodal LLM (e.g., Gemini API) for identifying Movie/TV Series from video frames and generating `taglines`, `Caption`, and `pin`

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
1. **Link Ingestion:** Admin adds a single TikTok URL or bulk-pastes multiple URLs (newline-separated) into a chosen sheet (`B1`, `B2`, or `B3`).
2. **Auto-Allocation:** Links fill Today's available quota slots first; any overflow spills sequentially into Tomorrow, Day+2, etc.
3. **Download & Frame Capture:** Background worker downloads the TikTok video, stores it (local disk or object storage), and extracts candidate screenshots using `ffmpeg`.
4. **AI Identification (Step 1):** Vision AI inspects extracted screenshot(s) (and optional TikTok metadata) to propose the Movie / TV Series + release year (`pin` candidate) with a confidence score.
5. **Confirmation & Copy Generation (Step 2):** Admin confirms or edits the identified Movie/TV Series (`pin`). Upon confirmation (or optional auto-confirm for high confidence), AI generates `taglines` and `Caption`.
6. **Review & Delivery:** Admin reviews, adjusts if needed, approves, and schedules/exports the daily batch.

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
├── docker-compose.yml            # PostgreSQL service
├── .gitignore
├── frontend/                     # Separate Next.js project (App Router, TypeScript, Tailwind)
│   ├── src/
│   │   ├── app/
│   │   │   ├── page.tsx                  # Dashboard / redirect to B1
│   │   │   └── sheets/[code]/page.tsx    # B1 / B2 / B3 sheet workspace
│   │   ├── components/
│   │   │   ├── SheetTabs.tsx
│   │   │   ├── BatchTable.tsx            # Day-grouped spreadsheet UI
│   │   │   ├── BulkPasteModal.tsx        # Single/Bulk URL paste + validation preview
│   │   │   ├── TaskReviewDrawer.tsx      # Video player, frames, AI confirm & edit
│   │   │   └── StatusBadgeDropdown.tsx
│   │   └── lib/api.ts
│   └── package.json
└── backend/                      # Separate Express + Prisma project ("type": "module")
    ├── prisma/
    │   ├── schema.prisma
    │   └── seed.ts                       # Seeds B1 (20), B2 (20), B3 (10)
    ├── src/
    │   ├── index.ts                      # Express app bootstrap
    │   ├── config/env.ts
    │   ├── db/prisma.ts
    │   ├── routes/
    │   │   ├── health.routes.ts
    │   │   ├── sheets.routes.ts
    │   │   ├── tasks.routes.ts
    │   │   └── pipeline.routes.ts
    │   ├── services/
    │   │   ├── queue.service.ts          # Bulk add, delete + cascade shift, rebalance
    │   │   ├── url.service.ts            # TikTok URL normalization & dedupe
    │   │   ├── downloader.service.ts     # yt-dlp / tikdownloader adapter
    │   │   ├── frame.service.ts          # ffmpeg frame extraction
    │   │   ├── ai.service.ts             # Vision identification + copy generation
    │   │   └── jobRunner.service.ts      # Background DB job worker (SKIP LOCKED / pg-boss)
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
  tasks     VideoTask[]
  createdAt DateTime    @default(now())
  updatedAt DateTime    @updatedAt

  @@unique([sheetId, batchDate])
  @@index([sheetId, batchDate])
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
  status              TaskStatus @default(DOWNLOADING)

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

- **Sheets & Batches**
  - `GET /api/sheets` — List `B1`, `B2`, `B3` with today's quota stats & status counts.
  - `GET /api/sheets/:code/batches?from=YYYY-MM-DD&days=7` — Fetch day-grouped batches + tasks + empty slot placeholders.
  - `POST /api/sheets/:code/batches/:batchId/close` — Lock/close a completed day.
  - `POST /api/sheets/:code/batches/:batchId/unlock` — Unlock/reopen a closed day.
- **Tasks & Queue Operations**
  - `POST /api/sheets/:code/tasks` — Add 1 or bulk-paste N TikTok URLs; returns allocated day/slot mapping + duplicate/invalid report.
  - `PATCH /api/tasks/:id` — Update `status`, `tagline`, `caption`, `pin`, `selectedFramePath`, `notes`.
  - `DELETE /api/tasks/:id` — Delete faulty link and trigger `rebalanceSheetQueue` (cascading shift across days).
  - `POST /api/sheets/:code/rebalance` — Manual safety trigger to compact/rebalance active queue.
- **Media & AI Pipeline**
  - `POST /api/tasks/:id/download` — Retry video download + frame extraction.
  - `POST /api/tasks/:id/capture-frame` — Extract frame at a specific timestamp (seconds) from downloaded video.
  - `POST /api/tasks/:id/identify` — Run Vision AI on selected frame(s) to identify Movie/TV Series.
  - `POST /api/tasks/:id/confirm-generate` — Confirm `pin` (title + year) and generate `tagline` + `caption`.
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

## 8. Open Decisions / Questions to Confirm Before Coding
1. **Video Downloading Method:** Confirm whether `yt-dlp` + `ffmpeg` installed on the server/container is acceptable as the primary download engine (with `tikdownloader.io` / manual upload as fallback), since `tikdownloader.io` has no official public API and uses anti-bot protections.
2. **AI Provider:** Confirm which AI API will be used for screenshot identification & copy generation (e.g., **Gemini API** via `GEMINI_API_KEY`, or OpenAI).
3. **Media Storage:** Local filesystem (`./storage`) for initial development vs. S3/Cloudflare R2 for production.
4. **Authentication:** Single admin workspace (no login for MVP) vs. multi-user roles (Admin vs Reviewer/Editor).
5. **Duplicate Policy:** Should pasting a TikTok URL that already exists in the same sheet (or across `B1`/`B2`/`B3`) be blocked, warned, or allowed?
