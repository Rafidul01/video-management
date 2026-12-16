import fs from 'node:fs/promises';
import { JobState, JobType, TaskStatus } from '@prisma/client';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../db/prisma.js';
import { AppError } from '../middleware/error.js';
import {
  downloadTikTokForAi,
  fetchImageAsBase64,
  fetchTikTokMetadata,
  type TikTokMetadata,
} from './downloader.service.js';
import { extractInspectionMedia } from './frame.service.js';
import { resolveFrameFilePath, resolveVideoFilePath } from './storage.service.js';

export interface AiCaptionOption {
  text: string;
  approach: string;
  isBest: boolean;
  isTagline: boolean;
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

function normalizeSentenceCase(line: string, capitalizeLead: boolean): string {
  const withPronounI = line.replace(/\bi\b/g, 'I');
  if (!capitalizeLead) {
    return withPronounI;
  }
  return withPronounI.replace(/^[a-z]/, (ch) => ch.toUpperCase());
}

/**
 * Enforces the user's strict punctuation/expression rule on tagline & captions:
 * expands contractions ("he's" -> "he is", "don't" -> "do not"), strips
 * ".", ",", "-", "!", "?", quotes, apostrophes, and ensures proper sentence
 * capitalization (leading capital + pronoun "I" + preserved proper nouns).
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
      .map((line, idx) => normalizeSentenceCase(line, idx === 0))
      .join('\n');
  }

  return normalizeSentenceCase(text.replace(/\s+/g, ' ').trim(), true);
}

const identifyOutputSchema = z.object({
  visibleTextClues: z.string().nullable().default(null),
  title: z.string().default('Unknown'),
  mediaType: z.enum(['movie', 'tv', 'unknown']).default('unknown'),
  years: z.string().default(''),
  pin: z.string().default(''),
  confidence: z.number().min(0).max(1).default(0),
  needsContext: z.boolean().default(false),
  clarificationQuestion: z.string().nullable().default(null),
  detectedScene: z.string().default(''),
  detectedDialogue: z.string().nullable().default(null),
});

const IDENTIFY_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    visibleTextClues: { type: 'string', nullable: true },
    title: { type: 'string' },
    mediaType: { type: 'string', enum: ['movie', 'tv', 'unknown'] },
    years: { type: 'string' },
    pin: { type: 'string' },
    confidence: { type: 'number' },
    needsContext: { type: 'boolean' },
    clarificationQuestion: { type: 'string', nullable: true },
    detectedScene: { type: 'string' },
    detectedDialogue: { type: 'string', nullable: true },
  },
  required: [
    'visibleTextClues',
    'title',
    'mediaType',
    'years',
    'pin',
    'confidence',
    'needsContext',
    'clarificationQuestion',
    'detectedScene',
    'detectedDialogue',
  ],
};

const copyOutputSchema = z.object({
  captions: z
    .array(
      z.object({
        text: z.string(),
        approach: z.string().default('Fan reaction'),
        isBest: z.boolean().default(false),
        isTagline: z.boolean().default(false),
      }),
    )
    .default([]),
});

const COPY_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    captions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          approach: { type: 'string' },
          isBest: { type: 'boolean' },
          isTagline: { type: 'boolean' },
        },
        required: ['text', 'approach', 'isBest', 'isTagline'],
      },
    },
  },
  required: ['captions'],
};

function buildIdentifySystemInstruction(): string {
  return `You are a Movie & TV Scene Identification Specialist.
Your ONLY job in Step 1 is to inspect the provided TikTok cover image, sequential video screenshots, spoken audio track, and TikTok metadata to accurately identify:
1) Exact Movie or TV Series title + release year(s)
2) Exactly what is happening in the scene + verbatim key spoken dialogue.

CRITICAL IDENTIFICATION RULES
- Read ANY burned-in text, title overlays, episode tags (e.g. "S01E08"), or watermarks on the cover image and opening screenshots FIRST before trusting hashtags.
- TikTok creators often add broad franchise hashtags (for example "#fridaythe13th" on a "Crystal Lake" TV show clip). Always prefer the specific title/episode shown on screen or spoken in audio over generic hashtags.
- Identify the exact actor/character/setting from the screenshots and audio whenever possible.
- Format "pin" strictly as the plain title and year(s) with NO label prefix (never write "Movie:" or "TV:" inside pin):
  - Example movie: "The Dark Knight (2008)"
  - Example completed TV series: "Breaking Bad (2008–2013)"
  - Example ongoing TV series: "The Rookie (2018–Present)"
  - Include season info only when relevant and clear.
- Pay attention to the actor's face and voice alongside specific title mentions in the TikTok caption (e.g., Michael C. Hall in "Dexter: Resurrection" vs young Dexter in "Dexter: Original Sin").
- For "detectedScene", describe ONLY what is visibly happening in the screenshots and audibly happening in the audio. Never invent off-screen plot, character names, or events.
- If the movie/show or scene is genuinely unclear even after checking screenshots, cover, audio, and metadata, set needsContext: true, confidence < 0.65, and provide one short clarificationQuestion.`;
}

function buildCopySystemInstruction(): string {
  return `MASTER PROMPT: INSTAGRAM MOVIE & TV REELS CAPTION WRITER

YOUR ROLE
You are a professional Instagram Reels Caption Writer specializing in movies, television series, entertainment, and cinematic moments.
You will receive the verified Movie/Show, Scene description, optional Dialogue, and screenshots from Step 1.
Your job is to:
1) Write exactly 5 distinct English CAPTION options based strictly on that verified scene and dialogue.
2) Do NOT generate a separate tagline. Instead, pick two roles from those 5 generated captions:
   - Mark the single strongest overall Reel caption with isBest: true (this becomes Caption).
   - Mark the single caption among the 5 that describes the scene itself best and most clearly with isTagline: true (this becomes tagline; prefer picking a different option from isBest when another option describes the scene clearly).

CAPTION FORMAT
Every caption must:
- Be 1 to 2 short lines
- Ideally contain 8 to 22 words
- Focus on the specific scene or moment featured in the Reel
- Sound natural, casual, and conversational in authentic American English
- Feel like a real viewer reaction or observation without unnecessary explanations
- Never write long movie or TV synopses

STRICT PUNCTUATION, CAPITALIZATION & CONTRACTION RULE (CRITICAL)
- Use proper English capitalization wherever necessary: capitalize the first word of the caption, the pronoun "I", proper nouns (character names, actor names, movie/show titles, places), and acronyms (FBI, CIA, NYC, DNA). Keep regular words in natural sentence case.
- Do NOT use ".", ",", "-", "!", "?", ";", ":", quotes, hashtags, emojis, or apostrophes in any caption option.
- Never use contractions with apostrophes: write "he is", "she is", "it is", "do not", "does not", "cannot", "will not", "you are", "they are" instead of "he's", "don't", "can't".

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
Never invent dialogue, character actions, character names, actor names, relationships, or off-screen plot events not supported by the verified scene, dialogue, or screenshots.`;
}

function buildIdentifyUserPrompt(params: {
  postUrl: string;
  metadata: TikTokMetadata | null;
  pinOverride?: string;
  sceneHint?: string;
  dialogueHint?: string;
  hasCover: boolean;
  frameCount: number;
  hasAudio: boolean;
}): string {
  const lines: string[] = [
    `STEP 1: Inspect the screenshots${params.hasCover ? ' and TikTok cover image' : ''}${params.hasAudio ? ' plus audio track' : ''} to identify the Movie/TV Series and describe what happens in the scene.`,
    `TikTok URL: ${params.postUrl}`,
    `Attached visuals: ${params.hasCover ? '1 TikTok cover image + ' : ''}${params.frameCount} sequential video screenshots (first screenshot is the opening frame).`,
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

  if (params.pinOverride?.trim()) {
    lines.push(`ADMIN PIN OVERRIDE (keep this exact pin): "${params.pinOverride.trim()}"`);
  }
  if (params.sceneHint?.trim()) {
    lines.push(`ADMIN SCENE HINT: ${params.sceneHint.trim()}`);
  }
  if (params.dialogueHint?.trim()) {
    lines.push(`ADMIN DIALOGUE HINT: ${params.dialogueHint.trim()}`);
  }

  return lines.join('\n');
}

function buildCopyUserPrompt(params: {
  pin: string;
  mediaType: string;
  detectedScene: string;
  detectedDialogue: string | null;
  previousCaptions?: string[];
}): string {
  const lines: string[] = [
    `STEP 2: Generate 5 distinct Instagram Reels caption options using the verified identification below.`,
    `Movie/Show: ${params.pin} (${params.mediaType})`,
    `Scene: ${params.detectedScene}`,
  ];

  if (params.detectedDialogue) {
    lines.push(`Dialogue: ${params.detectedDialogue}`);
  }

  if (params.previousCaptions && params.previousCaptions.length > 0) {
    lines.push(
      `PREVIOUS CAPTIONS (generate genuinely different alternatives without repeating these): ${params.previousCaptions.join(' || ')}`,
    );
  }

  lines.push(
    `Remember: use proper capital letters where necessary (first word, "I", character/actor/place names, acronyms), ZERO punctuation marks (".", ",", "-", "!", "?", "'") in all 5 captions, and write "he is" / "do not" instead of contractions. Mark isBest: true on the strongest caption and isTagline: true on the caption that describes the scene best.`,
  );

  return lines.join('\n');
}

type GeminiPart =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } };

async function callGeminiModel(params: {
  model: string;
  systemInstruction: string;
  parts: GeminiPart[];
  temperature: number;
  responseJsonSchema: object;
}): Promise<{ status: number; rawText: string }> {
  if (!env.GEMINI_API_KEY) {
    throw new AppError(400, 'GEMINI_API_KEY is not configured in backend/.env');
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': env.GEMINI_API_KEY,
    },
    body: JSON.stringify({
      system_instruction: {
        parts: [{ text: params.systemInstruction }],
      },
      contents: [{ role: 'user', parts: params.parts }],
      generationConfig: {
        temperature: params.temperature,
        responseMimeType: 'application/json',
        responseJsonSchema: params.responseJsonSchema,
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

async function generateStructuredWithFallback<T>(params: {
  systemInstruction: string;
  parts: GeminiPart[];
  temperature: number;
  responseJsonSchema: object;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
}): Promise<{ parsed: T; modelUsed: string }> {
  const models = [...new Set([env.GEMINI_MODEL, env.GEMINI_FALLBACK_MODEL].filter(Boolean))];
  const errors: string[] = [];
  let sawRateLimit = false;

  for (const model of models) {
    const { status, rawText } = await callGeminiModel({
      model,
      systemInstruction: params.systemInstruction,
      parts: params.parts,
      temperature: params.temperature,
      responseJsonSchema: params.responseJsonSchema,
    });

    if (status === 200) {
      let envelope: {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      try {
        envelope = JSON.parse(rawText);
      } catch {
        errors.push(`${model}: Invalid JSON envelope`);
        continue;
      }

      const jsonText = envelope.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? '')
        .join('')
        .trim();

      if (!jsonText) {
        errors.push(`${model}: Empty response text`);
        continue;
      }

      try {
        const cleaned = jsonText
          .replace(/^```json\s*/i, '')
          .replace(/^```\s*/i, '')
          .replace(/\s*```$/, '')
          .trim();
        const parsed = params.schema.parse(JSON.parse(cleaned));
        return { parsed, modelUsed: model };
      } catch (err) {
        errors.push(
          `${model}: Schema validation failed: ${err instanceof Error ? err.message : 'invalid JSON'}`,
        );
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
    const modelError = `${model}: ${apiMessage}`;
    errors.push(modelError);

    if (status === 400 || status === 401 || status === 403) {
      throw new AppError(status, modelError);
    }
  }

  const combined = errors.join(' | ') || 'Gemini request failed';
  if (sawRateLimit) {
    throw new AiRateLimitError(combined);
  }
  throw new AppError(502, combined);
}

export function cleanPinLabel(rawPin: string): string {
  return rawPin
    .trim()
    .replace(/^(?:tv\s*(?:series|show)?|movie|film|series|show)\s*:\s*/i, '')
    .trim();
}

function normalizePin(
  identified: z.infer<typeof identifyOutputSchema>,
  pinOverride?: string,
): string {
  if (pinOverride?.trim()) {
    return cleanPinLabel(pinOverride);
  }
  if (identified.pin.trim()) {
    return cleanPinLabel(identified.pin);
  }
  if (identified.title.trim() && identified.title.trim().toLowerCase() !== 'unknown') {
    const cleanTitle = cleanPinLabel(identified.title);
    return identified.years.trim()
      ? `${cleanTitle} (${identified.years.trim()})`
      : cleanTitle;
  }
  return '';
}

export function resolveCaptionsAndTagline(
  rawCaptions: Array<{
    text: string;
    approach?: string;
    isBest?: boolean;
    isTagline?: boolean;
  }>,
): { captions: AiCaptionOption[]; bestCaption: string; tagline: string } {
  const sanitizedCaptions: AiCaptionOption[] = rawCaptions
    .slice(0, 5)
    .map((opt) => ({
      text: sanitizeSocialText(opt.text, true),
      approach: opt.approach?.trim() || 'Fan reaction',
      isBest: Boolean(opt.isBest),
      isTagline: Boolean(opt.isTagline),
    }))
    .filter((opt) => opt.text.length > 0);

  if (sanitizedCaptions.length === 0) {
    return { captions: [], bestCaption: '', tagline: '' };
  }

  // Ensure strictly one option is marked isBest.
  if (!sanitizedCaptions.some((c) => c.isBest)) {
    sanitizedCaptions[0].isBest = true;
  }
  let foundBest = false;
  for (const opt of sanitizedCaptions) {
    if (opt.isBest && !foundBest) {
      foundBest = true;
    } else {
      opt.isBest = false;
    }
  }

  // Ensure strictly one option is marked isTagline (selected from the generated captions).
  if (!sanitizedCaptions.some((c) => c.isTagline)) {
    const fallbackTagline =
      sanitizedCaptions.find((c) => !c.isBest) ?? sanitizedCaptions[0];
    fallbackTagline.isTagline = true;
  }
  let foundTagline = false;
  for (const opt of sanitizedCaptions) {
    if (opt.isTagline && !foundTagline) {
      foundTagline = true;
    } else {
      opt.isTagline = false;
    }
  }

  const bestOption = sanitizedCaptions.find((c) => c.isBest) ?? sanitizedCaptions[0];
  const taglineOption = sanitizedCaptions.find((c) => c.isTagline) ?? sanitizedCaptions[0];

  return {
    captions: sanitizedCaptions,
    bestCaption: bestOption.text,
    tagline: taglineOption.text.replace(/\s*\r?\n+\s*/g, ' ').trim(),
  };
}

async function gatherTaskContextForAi(task: {
  id: string;
  postUrl: string;
  videoPath: string | null;
  framePaths: string[];
}): Promise<{
  metadata: TikTokMetadata | null;
  coverImage: { mimeType: string; data: string } | null;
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
      const coverImage = metadata?.coverUrl
        ? await fetchImageAsBase64(metadata.coverUrl)
        : null;
      return {
        metadata,
        coverImage,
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
    for (const frameName of task.framePaths.slice(0, 6)) {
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
      const coverImage = metadata?.coverUrl
        ? await fetchImageAsBase64(metadata.coverUrl)
        : null;
      return { metadata, coverImage, framesBase64, audioBase64: null };
    }
  }

  // 3. Otherwise, take screenshots + audio from a temp download in os.tmpdir() and delete temp immediately.
  const temp = await downloadTikTokForAi(task.postUrl);
  try {
    const [media, coverImage] = await Promise.all([
      extractInspectionMedia(temp.fullPath),
      temp.metadata?.coverUrl
        ? fetchImageAsBase64(temp.metadata.coverUrl)
        : Promise.resolve(null),
    ]);
    return {
      metadata: temp.metadata,
      coverImage,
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

  const { metadata, coverImage, framesBase64, audioBase64 } =
    await gatherTaskContextForAi(existing);

  const imageParts: GeminiPart[] = [];
  if (coverImage) {
    imageParts.push({
      inline_data: {
        mime_type: coverImage.mimeType,
        data: coverImage.data,
      },
    });
  }
  for (const frameB64 of framesBase64) {
    imageParts.push({
      inline_data: {
        mime_type: 'image/jpeg',
        data: frameB64,
      },
    });
  }

  // STEP 1: Take screenshots + cover + audio first to detect exact Movie/Show & Scene.
  // Skip Step 1 only when admin explicitly confirms BOTH pin and scene context.
  let identified: z.infer<typeof identifyOutputSchema>;
  let modelUsed = env.GEMINI_MODEL;

  const skipStep1 = Boolean(
    options.confirmPin && options.pinOverride?.trim() && options.sceneHint?.trim(),
  );

  if (skipStep1) {
    identified = {
      visibleTextClues: null,
      title: options.pinOverride!.trim().replace(/\s*\([^)]*\)\s*$/, '') || 'Confirmed',
      mediaType: prevAi?.mediaType ?? 'unknown',
      years: prevAi?.years ?? '',
      pin: options.pinOverride!.trim(),
      confidence: 1,
      needsContext: false,
      clarificationQuestion: null,
      detectedScene: options.sceneHint!.trim(),
      detectedDialogue: options.dialogueHint?.trim() || prevAi?.detectedDialogue || null,
    };
  } else {
    const step1Parts: GeminiPart[] = [
      {
        text: buildIdentifyUserPrompt({
          postUrl: existing.postUrl,
          metadata,
          pinOverride: options.pinOverride,
          sceneHint: options.sceneHint,
          dialogueHint: options.dialogueHint,
          hasCover: Boolean(coverImage),
          frameCount: framesBase64.length,
          hasAudio: Boolean(audioBase64),
        }),
      },
      ...imageParts,
    ];

    if (audioBase64) {
      step1Parts.push({
        inline_data: {
          mime_type: 'audio/mp3',
          data: audioBase64,
        },
      });
    }

    const step1Result = await generateStructuredWithFallback({
      systemInstruction: buildIdentifySystemInstruction(),
      parts: step1Parts,
      temperature: 0.2,
      responseJsonSchema: IDENTIFY_RESPONSE_JSON_SCHEMA,
      schema: identifyOutputSchema,
    });

    identified = step1Result.parsed;
    modelUsed = step1Result.modelUsed;
  }

  const finalPin = normalizePin(identified, options.pinOverride);
  const finalScene = options.sceneHint?.trim() || identified.detectedScene.trim();
  const finalDialogue = options.dialogueHint?.trim() || identified.detectedDialogue?.trim() || null;

  const hasAdminOverride = Boolean(options.pinOverride?.trim() || options.sceneHint?.trim());
  const isClear = !identified.needsContext && (identified.confidence >= 0.65 || hasAdminOverride);

  // STEP 2: Only generate captions/tagline once the movie/show and scene are clear.
  let captions: AiCaptionOption[] = [];
  let bestCaption: string | null = null;
  let selectedTagline = '';

  if (isClear && finalPin && finalScene) {
    const step2Parts: GeminiPart[] = [
      {
        text: buildCopyUserPrompt({
          pin: finalPin,
          mediaType: identified.mediaType,
          detectedScene: finalScene,
          detectedDialogue: finalDialogue,
          previousCaptions,
        }),
      },
      ...imageParts,
    ];

    const step2Result = await generateStructuredWithFallback({
      systemInstruction: buildCopySystemInstruction(),
      parts: step2Parts,
      temperature: 0.75,
      responseJsonSchema: COPY_RESPONSE_JSON_SCHEMA,
      schema: copyOutputSchema,
    });

    modelUsed = step2Result.modelUsed;
    const resolved = resolveCaptionsAndTagline(step2Result.parsed.captions);
    captions = resolved.captions;
    bestCaption = resolved.bestCaption || null;
    selectedTagline = resolved.tagline;
  }

  const analysis: AiAnalysisData = {
    title: identified.title.trim() || 'Unknown',
    mediaType: identified.mediaType,
    years: identified.years.trim(),
    pin: finalPin,
    confidence: Number(identified.confidence.toFixed(2)),
    needsContext: identified.needsContext,
    clarificationQuestion: identified.clarificationQuestion?.trim() || null,
    detectedScene: finalScene,
    detectedDialogue: finalDialogue,
    tagline: selectedTagline,
    captions,
    model: modelUsed,
    analyzedAt: new Date().toISOString(),
    tiktokTitle: metadata?.title ?? null,
  };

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
      isTitleConfirmed:
        Boolean(options.confirmPin || options.pinOverride?.trim()) || analysis.confidence >= 0.85,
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

  await prisma.$transaction(
    async (tx) => {
      const taskIds = eligibleTasks.map((t) => t.id);

      await tx.pipelineJob.deleteMany({
        where: {
          taskId: { in: taskIds },
          type: JobType.IDENTIFY_MEDIA,
          state: { in: [JobState.PENDING, JobState.FAILED] },
        },
      });

      const baseTime = Date.now();
      await tx.pipelineJob.createMany({
        data: eligibleTasks.map((task, i) => ({
          taskId: task.id,
          type: JobType.IDENTIFY_MEDIA,
          state: JobState.PENDING,
          // Space runAfter by 2s per queued item to stay polite on Gemini free-tier RPM.
          runAfter: new Date(baseTime + i * 2_000),
        })),
      });
    },
    { maxWait: 10_000, timeout: 25_000 },
  );

  return { queuedCount: eligibleTasks.length, batchId: batch.id };
}
