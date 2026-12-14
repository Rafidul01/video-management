-- CreateEnum
CREATE TYPE "SheetCode" AS ENUM ('B1', 'B2', 'B3');

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('DOWNLOADING', 'DOWNLOADED', 'READY_FOR_REVIEW', 'NEED_ADJUSTMENT', 'REJECTED', 'APPROVED', 'SCHEDULED');

-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('DOWNLOAD_VIDEO', 'EXTRACT_FRAMES', 'IDENTIFY_MEDIA', 'GENERATE_COPY');

-- CreateEnum
CREATE TYPE "JobState" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "Sheet" (
    "id" TEXT NOT NULL,
    "code" "SheetCode" NOT NULL,
    "name" TEXT NOT NULL,
    "dailyQuota" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Sheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyBatch" (
    "id" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "batchDate" DATE NOT NULL,
    "isClosed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoTask" (
    "id" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "slotIndex" INTEGER NOT NULL,
    "postUrl" TEXT NOT NULL,
    "normalizedUrl" TEXT NOT NULL,
    "status" "TaskStatus" NOT NULL DEFAULT 'DOWNLOADING',
    "videoPath" TEXT,
    "framePaths" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "selectedFramePath" TEXT,
    "downloadError" TEXT,
    "aiCandidateTitle" TEXT,
    "aiCandidateYear" TEXT,
    "aiConfidence" DOUBLE PRECISION,
    "aiRawResponse" JSONB,
    "isTitleConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "tagline" TEXT,
    "caption" TEXT,
    "pin" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipelineJob" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "type" "JobType" NOT NULL,
    "state" "JobState" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PipelineJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Sheet_code_key" ON "Sheet"("code");

-- CreateIndex
CREATE INDEX "DailyBatch_sheetId_batchDate_idx" ON "DailyBatch"("sheetId", "batchDate");

-- CreateIndex
CREATE UNIQUE INDEX "DailyBatch_sheetId_batchDate_key" ON "DailyBatch"("sheetId", "batchDate");

-- CreateIndex
CREATE INDEX "VideoTask_sheetId_normalizedUrl_idx" ON "VideoTask"("sheetId", "normalizedUrl");

-- CreateIndex
CREATE INDEX "VideoTask_status_idx" ON "VideoTask"("status");

-- CreateIndex
CREATE UNIQUE INDEX "VideoTask_batchId_slotIndex_key" ON "VideoTask"("batchId", "slotIndex");

-- CreateIndex
CREATE INDEX "PipelineJob_state_runAfter_idx" ON "PipelineJob"("state", "runAfter");

-- AddForeignKey
ALTER TABLE "DailyBatch" ADD CONSTRAINT "DailyBatch_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "Sheet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoTask" ADD CONSTRAINT "VideoTask_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "Sheet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoTask" ADD CONSTRAINT "VideoTask_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "DailyBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipelineJob" ADD CONSTRAINT "PipelineJob_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "VideoTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
