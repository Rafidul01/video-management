import fs from 'node:fs/promises';
import { JobState, JobType, TaskStatus } from '@prisma/client';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../db/prisma.js';
import { AppError } from '../middleware/error.js';
import {
  downloadTikTokForAi,
  fetchTikTokMetadata,
  type TikTokMetadata,
} from './downloader.service.js';
import { extractInspectionMedia } from './frame.service.js';
import { resolveFrameFilePath, resolveVideoFilePath } from './storage.service.js';

export interface AiCaptionOption {
  text: string;
  approach: string;
  isBest: boolean;
}

export interface AiAnalysisData {
  title: string;
  mediaType: 'movie' | 'tv' | 'unknown';
  years: string;
  pin: string;
  confidence: number;
  needsContext: boolean;
  clarificationQuestion: string | null;
  detectedScene: string;
  detectedDialogue: string | null;
  tagline: string;
  captions: AiCaptionOption[];
  model: string;
  analyzedAt: string;
  tiktokTitle?: string | null;
}

const CONTRACTION_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bcan['’]t\b/gi, 'cannot'],
  [/\bwon['’]t\b/gi, 'will not'],
  [/\bshan['’]t\b/gi, 'shall not'],
  [/\blet['’]s\b/gi, 'let us'],
  [/\bi['’]m\b/gi, 'I am'],
  [/\bhe['’]s\b/gi, 'he is'],
  [/\bshe['’]s\b/gi, 'she is'],
  [/\bit['’]s\b/gi, 'it is'],
  [/\bthat['’]s\b/gi, 'that is'],
  [/\bthere['’]s\b/gi, 'there is'],
  [/\bhere['’]s\b/gi, 'here is'],
  [/\bwhat['’]s\b/gi, 'what is'],
  [/\bwho['’]s\b/gi, 'who is'],
  [/\bwhere['’]s\b/gi, 'where is'],
  [/\bhow['’]s\b/gi, 'how is'],
  [/\byou['’]re\b/gi, 'you are'],
  [/\bthey['’]re\b/gi, 'they are'],
  [/\bwe['’]re\b/gi, 'we are'],
  [/\bisn['’]t\b/gi, 'is not'],
  [/\baren['’]t\b/gi, 'are not'],
  [/\bwasn['’]t\b/gi, 'was not'],
  [/\bweren['’]t\b/gi, 'were not'],
  [/\bdon['’]t\b/gi, 'do not'],
  [/\bdoesn['’]t\b/gi, 'does not'],
  [/\bdidn['’]t\b/gi, 'did not'],
  [/\bhaven['’]t\b/gi, 'have not'],
  [/\bhasn['’]t\b/gi, 'has not'],
  [/\bhadn['’]t\b/gi, 'had not'],
  [/\bwouldn['’]t\b/gi, 'would not'],
  [/\bcouldn['’]t\b/gi, 'could not'],
  [/\bshouldn['’]t\b/gi, 'should not'],
  [/\bmustn['’]t\b/gi, 'must not'],
  [/\bi['’]ve\b/gi, 'I have'],
  [/\byou['’]ve\b/gi, 'you have'],
  [/\bwe['’]ve\b/gi, 'we have'],
  [/\bthey['’]ve\b/gi, 'they have'],
  [/\bi['’]ll\b/gi, 'I will'],
  [/\byou['’]ll\b/gi, 'you will'],
  [/\bhe['’]ll\b/gi, 'he will'],
  [/\bshe['’]ll\b/gi, 'she will'],
  [/\bwe['’]ll\b/gi, 'we will'],
  [/\bthey['’]ll\b/gi, 'they will'],
  [/\bi['’]d\b/gi, 'I would'],
  [/\byou['’]d\b/gi, 'you would'],
  [/\bhe['’]d\b/gi, 'he would'],
  [/\bshe['’]d\b/gi, 'she would'],
  [/\bwe['’]d\b/gi, 'we would'],
  [/\bthey['’]d\b/gi, 'they would'],
];

function preserveLeadCase(matched: string, replacement: string): string {
  if (!matched) return replacement;
  if (matched[0] === matched[0].toUpperCase() && replacement[0] !== 'I') {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/**
 * Enforces the user's strict punctuation/expression rule on tagline & captions:
 * expands contractions ("he's" -> "he is", "don't" -> "do not") and strips
 * ".", ",", "-", "!", "?", quotes, apostrophes, and other punctuation.
 */
export function sanitizeSocialText(raw: string, allowNewline = false): string {
  let text = raw.trim();

  for (const [pattern, replacement] of CONTRACTION_REPLACEMENTS) {
    text = text.replace(pattern, (match) => preserveLeadCase(match, replacement));
  }

  // Remove remaining punctuation & expression symbols while keeping letters, digits, spaces, newlines.
  text = text.replace(/[.,\-—–!?;:'"“”‘’`~@#$%^&*()[\]{}<>/\\|_+=\u2026]/g, ' ');

  if (allowNewline) {
    return text
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 2)
      .join('\n');
  }

  return text.replace(/\s+/g, ' ').trim();
}

const geminiOutputSchema = z.object({
  title: z.string().default('Unknown'),
  mediaType: z.enum(['movie', 'tv', 'unknown']).default('unknown'),
  years: z.string().default(''),
  pin: z.string().default(''),
  confidence: z.number().min(0).max(1).default(0),
  needsContext: z.boolean().default(false),
  clarificationQuestion: z.string().nullable().default(null),
  detectedScene: z.string().default(''),
  detectedDialogue: z.string().nullable().default(null),
  tagline: z.string().default(''),
  captions: z
    .array(
      z.object({
        text: z.string(),
        approach: z.string().default('Fan reaction'),
        isBest: z.boolean().default(false),
      }),
    )
    .default([]),
});

const GEMINI_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    mediaType: { type: 'string', enum: ['movie', 'tv', 'unknown'] },
    years: { type: 'string' },
    pin: { type: 'string' },
    confidence: { type: 'number' },
    needsContext: { type: 'boolean' },
    clarificationQuestion: { type: 'string', nullable: true },
    detectedScene: { type: 'string' },
    detectedDialogue: { type: 'string', nullable: true },
    tagline: { type: 'string' },
    captions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          approach: { type: 'string' },
          isBest: { type: 'boolean' },
        },
        required: ['text', 'approach', 'isBest'],
      },
    },
  },
  required: [
    'title',
    'mediaType',
    'years',
    'pin',
    'confidence',
    'needsContext',
    'clarificationQuestion',
    'detectedScene',
    'detectedDialogue',
    'tagline',
    'captions',
  ],
};

function buildMasterSystemInstruction(): string {
  return `MASTER PROMPT: INSTAGRAM MOVIE & TV REELS CAPTION WRITER

YOUR ROLE
You are a professional Instagram Reels Caption Writer specializing in movies, television series, entertainment, and cinematic moments.
Your job is to:
1) Identify the exact Movie or TV Series (and release year span) shown in the clip using the visual frames, spoken audio/dialogue, and TikTok metadata.
2) Describe accurately what happens in the scene without inventing anything off-screen.
3) Write a short, punchy, informative TAGLINE (3 to 7 words, smaller than the caption).
4) Write exactly 5 distinct English CAPTION options following every rule below, and mark the single strongest option with isBest: true.
5) Format the PINNED COMMENT (pin) strictly as Title (YYYY), Title (YYYY–YYYY), or Title (YYYY–Present) with season info only when directly relevant.

CAPTION FORMAT
Every caption must:
- Be 1 to 2 short lines
- Ideally contain 8 to 22 words
- Focus on the specific scene or moment featured in the Reel
- Sound natural, casual, and conversational in authentic American English
- Feel like a real viewer reaction or observation without unnecessary explanations
- Never write long movie or TV synopses

TAGLINE FORMAT
- Must be shorter than the caption (3 to 7 words)
- Informative and grounded in what happens in the scene
- Single line

STRICT PUNCTUATION & CONTRACTION RULE (CRITICAL)
- Do NOT use ".", ",", "-", "!", "?", ";", ":", quotes, hashtags, emojis, or apostrophes in tagline or any caption option.
- Never use contractions with apostrophes: write "he is", "she is", "it is", "do not", "does not", "cannot", "will not", "you are", "they are" instead of "he's", "don't", "can't".
- Only the pin field keeps standard parentheses and year range dash like "Breaking Bad (2008–2013)".

CAPTION WRITING STYLE & AVOID GENERIC AI SLOP
Use 5 meaningfully different approaches (do NOT produce 5 rewordings of the same sentence):
1. Natural fan reaction
2. Character-focused commentary
3. Performance appreciation
4. Emotional or atmospheric observation
5. Clever or witty reaction
Match tone to genre (Action, Drama, Comedy, Thriller, Romance, Horror, Crime).
NEVER use clichés: "A cinematic masterpiece", "An unforgettable journey", "A powerful reminder", "This scene perfectly captures", "An extraordinary performance", "A gripping tale of", "A rollercoaster of emotions", "Packed with breathtaking moments".
AVOID repeatedly starting captions with: "This scene", "The way he", "Imagine", "When you", "Nothing beats".

SCENE ACCURACY
Never invent dialogue, character actions, character names, actor names, relationships, or off-screen plot events.
If the movie/show or scene is genuinely unclear even with the frames, audio, and TikTok metadata, set needsContext: true, confidence < 0.65, and write one short clarificationQuestion instead of inventing details.`;
}

function buildUserPrompt(params: {
  postUrl: string;
  metadata: TikTokMetadata | null;
  pinOverride?: string;
  sceneHint?: string;
  dialogueHint?: string;
  previousCaptions?: string[];
  hasFrames: boolean;
  hasAudio: boolean;
}): string {
  const lines: string[] = [
    `Analyze this TikTok Movie/TV Reel and return structured JSON.`,
    `TikTok URL: ${params.postUrl}`,
  ];

  if (params.metadata) {
    if (params.metadata.title) lines.push(`TikTok Post Caption/Title: ${params.metadata.title}`);
    if (params.metadata.contentDesc.length > 0) {
      lines.push(`TikTok Content Tags: ${params.metadata.contentDesc.join(' | ')}`);
    }
    if (params.metadata.authorNickname || params.metadata.authorUsername) {
      lines.push(
        `TikTok Creator: ${params.metadata.authorNickname ?? ''} (@${params.metadata.authorUsername ?? ''})`,
      );
    }
    if (params.metadata.musicTitle) {
      lines.push(`TikTok Sound: ${params.metadata.musicTitle}`);
    }
  }

  lines.push(
    `Attached media: ${params.hasFrames ? 'keyframes from the clip' : 'none'}${params.hasAudio ? ' + clip audio track for spoken dialogue' : ''}.`,
  );

  if (params.pinOverride?.trim()) {
    lines.push(
      `CONFIRMED MOVIE/SHOW PIN BY ADMIN: "${params.pinOverride.trim()}" — use this exact Movie/Show title and year format for pin, do NOT override it.`,
    );
  }
  if (params.sceneHint?.trim()) {
    lines.push(`ADMIN SCENE CONTEXT: ${params.sceneHint.trim()}`);
  }
  if (params.dialogueHint?.trim()) {
    lines.push(`ADMIN DIALOGUE HINT: ${params.dialogueHint.trim()}`);
  }
  if (params.previousCaptions && params.previousCaptions.length > 0) {
    lines.push(
      `PREVIOUS CAPTIONS (generate genuinely different alternatives without repeating these): ${params.previousCaptions.join(' || ')}`,
    );
  }

  lines.push(
    `Remember: ZERO punctuation marks (".", ",", "-", "!", "?", "'") in tagline and all 5 captions. Write "he is" / "do not" instead of contractions. Make tagline smaller (3-7 words) but informative.`,
  );

  return lines.join('\n');
}

type GeminiPart =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } };

async function callGeminiModel(
  model: string,
  parts: GeminiPart[],
): Promise<{ status: number; rawText: string }> {
  if (!env.GEMINI_API_KEY) {
    throw new AppError(400, 'GEMINI_API_KEY is not configured in backend/.env');
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': env.GEMINI_API_KEY,
    },
    body: JSON.stringify({
      system_instruction: {
        parts: [{ text: buildMasterSystemInstruction() }],
      },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0.7,
        responseMimeType: 'application/json',
        responseJsonSchema: GEMINI_RESPONSE_JSON_SCHEMA,
      },
    }),
    signal: AbortSignal.timeout(90_000),
  });

  const rawText = await res.text();
  return { status: res.status, rawText };
}

export class AiRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiRateLimitError';
  }
}

async function generateWithFallback(parts: GeminiPart[]): Promise<{
  parsed: z.infer<typeof geminiOutputSchema>;
  modelUsed: string;
}> {
  const models = [...new Set([env.GEMINI_MODEL, env.GEMINI_FALLBACK_MODEL].filter(Boolean))];
  let lastError = 'Gemini request failed';
  let sawRateLimit = false;

  for (const model of models) {
    const { status, rawText } = await callGeminiModel(model, parts);

    if (status === 200) {
      let envelope: {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      try {
        envelope = JSON.parse(rawText);
      } catch {
        lastError = `Invalid JSON envelope from ${model}`;
        continue;
      }

      const jsonText = envelope.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? '')
        .join('')
        .trim();

      if (!jsonText) {
        lastError = `Empty response text from ${model}`;
        continue;
      }

      try {
        const cleaned = jsonText
          .replace(/^```json\s*/i, '')
          .replace(/^```\s*/i, '')
          .replace(/\s*```$/, '')
          .trim();
        const parsed = geminiOutputSchema.parse(JSON.parse(cleaned));
        return { parsed, modelUsed: model };
      } catch (err) {
        lastError = `Schema validation failed on ${model}: ${
          err instanceof Error ? err.message : 'invalid JSON'
        }`;
        continue;
      }
    }

    if (status === 429) {
      sawRateLimit = true;
    }

    let apiMessage = `HTTP ${status}`;
    try {
      const errJson = JSON.parse(rawText) as { error?: { message?: string } };
      if (errJson.error?.message) {
        apiMessage = errJson.error.message;
      }
    } catch {
      // Ignore parse failure
    }
    lastError = `${model}: ${apiMessage}`;

    // Try fallback on 404, 429, or 5xx; fail fast on 400/401/403 auth errors.
    if (status === 400 || status === 401 || status === 403) {
      throw new AppError(status, lastError);
    }
  }

  if (sawRateLimit) {
    throw new AiRateLimitError(lastError);
  }
  throw new AppError(502, lastError);
}

function normalizePin(
  parsed: z.infer<typeof geminiOutputSchema>,
  pinOverride?: string,
): string {
  if (pinOverride?.trim()) {
    return pinOverride.trim();
  }
  if (parsed.pin.trim()) {
    return parsed.pin.trim();
  }
  if (parsed.title.trim() && parsed.title.trim().toLowerCase() !== 'unknown') {
    return parsed.years.trim()
      ? `${parsed.title.trim()} (${parsed.years.trim()})`
      : parsed.title.trim();
  }
  return '';
}

function normalizeAnalysisResult(
  parsed: z.infer<typeof geminiOutputSchema>,
  modelUsed: string,
  tiktokTitle: string | null,
  pinOverride?: string,
): AiAnalysisData {
  const sanitizedCaptions: AiCaptionOption[] = parsed.captions
    .slice(0, 5)
    .map((opt) => ({
      text: sanitizeSocialText(opt.text, true),
      approach: opt.approach.trim() || 'Fan reaction',
      isBest: Boolean(opt.isBest),
    }))
    .filter((opt) => opt.text.length > 0);

  if (sanitizedCaptions.length > 0 && !sanitizedCaptions.some((c) => c.isBest)) {
    sanitizedCaptions[0].isBest = true;
  }

  // Ensure strictly one caption is marked isBest.
  let foundBest = false;
  for (const opt of sanitizedCaptions) {
    if (opt.isBest && !foundBest) {
      foundBest = true;
    } else {
      opt.isBest = false;
    }
  }

  const sanitizedTagline = sanitizeSocialText(parsed.tagline, false);
  const pin = normalizePin(parsed, pinOverride);

  return {
    title: parsed.title.trim() || 'Unknown',
    mediaType: parsed.mediaType,
    years: parsed.years.trim(),
    pin,
    confidence: Number(parsed.confidence.toFixed(2)),
    needsContext: parsed.needsContext,
    clarificationQuestion: parsed.clarificationQuestion?.trim() || null,
    detectedScene: parsed.detectedScene.trim(),
    detectedDialogue: parsed.detectedDialogue?.trim() || null,
    tagline: sanitizedTagline,
    captions: sanitizedCaptions,
    model: modelUsed,
    analyzedAt: new Date().toISOString(),
    tiktokTitle,
  };
}

async function gatherTaskContextForAi(task: {
  id: string;
  postUrl: string;
  videoPath: string | null;
  framePaths: string[];
}): Promise<{
  metadata: TikTokMetadata | null;
  framesBase64: string[];
  audioBase64: string | null;
}> {
  // 1. If a video is already saved on disk (e.g. uploaded MP4), inspect it without downloading.
  if (task.videoPath) {
    try {
      const fullVideoPath = resolveVideoFilePath(task.videoPath);
      await fs.access(fullVideoPath);
      const [metadata, media] = await Promise.all([
        fetchTikTokMetadata(task.postUrl),
        extractInspectionMedia(fullVideoPath),
      ]);
      return {
        metadata,
        framesBase64: media.framesBase64,
        audioBase64: media.audioBase64,
      };
    } catch {
      // Fall through if missing
    }
  }

  // 2. If only extracted frame thumbnails exist on disk, reuse them when no video is stored.
  if (task.framePaths.length > 0) {
    const framesBase64: string[] = [];
    for (const frameName of task.framePaths.slice(0, 5)) {
      try {
        const buf = await fs.readFile(resolveFrameFilePath(frameName));
        if (buf.length > 0) {
          framesBase64.push(buf.toString('base64'));
        }
      } catch {
        // Ignore missing frame
      }
    }
    if (framesBase64.length > 0) {
      const metadata = await fetchTikTokMetadata(task.postUrl);
      return { metadata, framesBase64, audioBase64: null };
    }
  }

  // 3. Otherwise, fetch metadata + lightweight temp clip in one TikWM call, extract frames + audio, and delete immediately.
  const temp = await downloadTikTokForAi(task.postUrl);
  try {
    const media = await extractInspectionMedia(temp.fullPath);
    return {
      metadata: temp.metadata,
      framesBase64: media.framesBase64,
      audioBase64: media.audioBase64,
    };
  } finally {
    await temp.cleanup();
  }
}

export async function analyzeTaskWithAi(
  taskId: string,
  options: {
    pinOverride?: string;
    sceneHint?: string;
    dialogueHint?: string;
    confirmPin?: boolean;
    regenerate?: boolean;
  } = {},
) {
  const existing = await prisma.videoTask.findUnique({ where: { id: taskId } });
  if (!existing) {
    throw new AppError(404, 'Task not found');
  }

  const prevAi = existing.aiRawResponse as Partial<AiAnalysisData> | null;
  const previousCaptions =
    options.regenerate && Array.isArray(prevAi?.captions)
      ? prevAi.captions.map((c) => c.text).filter(Boolean)
      : undefined;

  const { metadata, framesBase64, audioBase64 } = await gatherTaskContextForAi(existing);

  const parts: GeminiPart[] = [
    {
      text: buildUserPrompt({
        postUrl: existing.postUrl,
        metadata,
        pinOverride: options.pinOverride,
        sceneHint: options.sceneHint ?? prevAi?.detectedScene,
        dialogueHint: options.dialogueHint ?? prevAi?.detectedDialogue ?? undefined,
        previousCaptions,
        hasFrames: framesBase64.length > 0,
        hasAudio: Boolean(audioBase64),
      }),
    },
  ];

  for (const frameB64 of framesBase64) {
    parts.push({
      inline_data: {
        mime_type: 'image/jpeg',
        data: frameB64,
      },
    });
  }

  if (audioBase64) {
    parts.push({
      inline_data: {
        mime_type: 'audio/mp3',
        data: audioBase64,
      },
    });
  }

  const { parsed, modelUsed } = await generateWithFallback(parts);
  const analysis = normalizeAnalysisResult(
    parsed,
    modelUsed,
    metadata?.title ?? null,
    options.pinOverride,
  );

  const hasAdminOverride = Boolean(options.pinOverride?.trim() || options.sceneHint?.trim());
  const isClear = !analysis.needsContext && (analysis.confidence >= 0.65 || hasAdminOverride);
  const bestCaption =
    analysis.captions.find((c) => c.isBest)?.text ?? analysis.captions[0]?.text ?? null;

  const preserveFinalStatus =
    existing.status === TaskStatus.APPROVED ||
    existing.status === TaskStatus.SCHEDULED ||
    existing.status === TaskStatus.REJECTED;

  const nextStatus = preserveFinalStatus
    ? existing.status
    : isClear && bestCaption && analysis.pin
      ? TaskStatus.READY_FOR_REVIEW
      : TaskStatus.NEED_ADJUSTMENT;

  const updated = await prisma.videoTask.update({
    where: { id: existing.id },
    data: {
      aiCandidateTitle: analysis.title !== 'Unknown' ? analysis.title : existing.aiCandidateTitle,
      aiCandidateYear: analysis.years || existing.aiCandidateYear,
      aiConfidence: analysis.confidence,
      aiRawResponse: analysis as unknown as object,
      isTitleConfirmed: Boolean(options.confirmPin || options.pinOverride?.trim()) || analysis.confidence >= 0.85,
      pin: analysis.pin || existing.pin,
      tagline: isClear && analysis.tagline ? analysis.tagline : existing.tagline,
      caption: isClear && bestCaption ? bestCaption : existing.caption,
      downloadError: null,
      status: nextStatus,
    },
  });

  return { task: updated, analysis };
}

export async function enqueueBatchAiAnalysis(
  sheetCode: 'B1' | 'B2' | 'B3',
  batchId: string,
  force = false,
) {
  const batch = await prisma.dailyBatch.findFirst({
    where: {
      id: batchId,
      sheet: { code: sheetCode },
    },
    include: {
      tasks: {
        orderBy: { slotIndex: 'asc' },
      },
    },
  });

  if (!batch) {
    throw new AppError(404, 'Batch not found for sheet');
  }

  if (batch.isClosed) {
    throw new AppError(400, 'Cannot analyze a closed day batch');
  }

  const eligibleTasks = batch.tasks.filter((task) => {
    if (force) return true;
    return (
      task.status !== TaskStatus.READY_FOR_REVIEW &&
      task.status !== TaskStatus.APPROVED &&
      task.status !== TaskStatus.SCHEDULED &&
      task.status !== TaskStatus.REJECTED
    );
  });

  if (eligibleTasks.length === 0) {
    return { queuedCount: 0, batchId: batch.id };
  }

  await prisma.$transaction(async (tx) => {
    const taskIds = eligibleTasks.map((t) => t.id);

    await tx.pipelineJob.deleteMany({
      where: {
        taskId: { in: taskIds },
        type: JobType.IDENTIFY_MEDIA,
        state: { in: [JobState.PENDING, JobState.FAILED] },
      },
    });

    for (let i = 0; i < eligibleTasks.length; i++) {
      // Space runAfter by 2s per queued item to stay polite on Gemini free-tier RPM.
      await tx.pipelineJob.create({
        data: {
          taskId: eligibleTasks[i].id,
          type: JobType.IDENTIFY_MEDIA,
          state: JobState.PENDING,
          runAfter: new Date(Date.now() + i * 2_000),
        },
      });
    }
  });

  return { queuedCount: eligibleTasks.length, batchId: batch.id };
}
