'use client';

import { useEffect, useState } from 'react';
import {
  analyzeTask,
  confirmGenerateTask,
  downloadTaskVideoToDevice,
  TASK_STATUS_META,
  updateTask,
  type TaskStatus,
  type VideoTask,
} from '../lib/api';

const QUICK_STATUSES: TaskStatus[] = [
  'READY_FOR_REVIEW',
  'NEED_ADJUSTMENT',
  'REJECTED',
  'APPROVED',
  'SCHEDULED',
];

export function TaskReviewDrawer({
  task,
  onClose,
  onUpdated,
}: {
  task: VideoTask | null;
  onClose: () => void;
  onUpdated: (updated: VideoTask) => void;
}) {
  const [pin, setPin] = useState('');
  const [tagline, setTagline] = useState('');
  const [caption, setCaption] = useState('');
  const [sceneHint, setSceneHint] = useState('');
  const [dialogueHint, setDialogueHint] = useState('');
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!task) return;
    setPin(task.pin ?? '');
    setTagline(task.tagline ?? '');
    setCaption(task.caption ?? '');
    setSceneHint(task.aiRawResponse?.detectedScene ?? '');
    setDialogueHint(task.aiRawResponse?.detectedDialogue ?? '');
    setError(null);
  }, [task]);

  useEffect(() => {
    if (!task) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [task, busy, onClose]);

  if (!task) return null;

  const ai = task.aiRawResponse;
  const captionOptions = ai?.captions ?? [];

  function copyValue(key: string, text: string) {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  }

  async function handleAnalyze() {
    if (!task) return;
    setBusy(true);
    setError(null);
    try {
      const res = await analyzeTask(task.id, {
        pinOverride: pin.trim() || undefined,
        sceneHint: sceneHint.trim() || undefined,
        dialogueHint: dialogueHint.trim() || undefined,
        regenerate: Boolean(ai),
      });
      onUpdated(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI analysis failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmGenerate() {
    if (!task) return;
    const trimmedPin = pin.trim();
    if (!trimmedPin) {
      setError('Enter the Movie or TV Series title + year in Pin before confirming.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await confirmGenerateTask(task.id, {
        pin: trimmedPin,
        sceneHint: sceneHint.trim() || undefined,
        dialogueHint: dialogueHint.trim() || undefined,
      });
      onUpdated(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Confirm & Generate failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyGeneratedText(
    field: 'tagline' | 'caption',
    optionText: string,
  ) {
    if (!task) return;
    const cleanText =
      field === 'tagline' ? optionText.replace(/\s*\r?\n+\s*/g, ' ').trim() : optionText;

    if (field === 'tagline') {
      setTagline(cleanText);
    } else {
      setCaption(cleanText);
    }

    setBusy(true);
    setError(null);
    try {
      const res = await updateTask(task.id, { [field]: cleanText });
      onUpdated(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to update ${field}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveManualEdits() {
    if (!task) return;
    setBusy(true);
    setError(null);
    try {
      const res = await updateTask(task.id, {
        pin: pin.trim() || null,
        tagline: tagline.trim() || null,
        caption: caption.trim() || null,
      });
      onUpdated(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save changes');
    } finally {
      setBusy(false);
    }
  }

  async function handleQuickStatus(nextStatus: TaskStatus) {
    if (!task) return;
    setBusy(true);
    setError(null);
    try {
      const res = await updateTask(task.id, { status: nextStatus });
      onUpdated(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update status');
    } finally {
      setBusy(false);
    }
  }

  async function handleDownload() {
    if (!task) return;
    setDownloading(true);
    setError(null);
    try {
      await downloadTaskVideoToDevice(task);
      if (task.status === 'PENDING' || task.status === 'DOWNLOADING') {
        onUpdated({ ...task, status: 'DOWNLOADED', downloadError: null });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-xs"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <aside
        className="flex h-full w-full max-w-2xl flex-col border-l border-slate-800 bg-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-6 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-white">
                Slot #{task.slotIndex} — AI Review &amp; Copy
              </h2>
              <span
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium capitalize ${TASK_STATUS_META[task.status].badgeClass}`}
              >
                {TASK_STATUS_META[task.status].label}
              </span>
              {task.aiConfidence !== null && (
                <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                  Confidence: {Math.round(task.aiConfidence * 100)}%
                </span>
              )}
            </div>
            <div className="mt-1 flex items-center gap-2">
              <a
                href={task.postUrl}
                target="_blank"
                rel="noreferrer"
                className="truncate text-xs text-sky-400 hover:underline"
              >
                {task.postUrl}
              </a>
              <button
                type="button"
                onClick={() => copyValue('url', task.postUrl)}
                className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
              >
                {copiedKey === 'url' ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-lg px-2.5 py-1 text-sm text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
              {error}
            </div>
          )}

          {ai?.needsContext && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
              <p className="font-semibold">AI needs clarification before finalizing:</p>
              <p className="mt-1 text-amber-100">
                {ai.clarificationQuestion ||
                  'Add the Movie/Show title or a brief scene description below, then click Confirm & Generate.'}
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleAnalyze}
              className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {busy ? 'Analyzing...' : ai ? 'Regenerate AI Analysis' : 'Analyze Link with AI'}
            </button>

            <button
              type="button"
              disabled={busy || !pin.trim()}
              onClick={handleConfirmGenerate}
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
            >
              Confirm Pin &amp; Generate
            </button>

            <button
              type="button"
              disabled={downloading}
              onClick={handleDownload}
              className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3.5 py-2 text-xs font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
            >
              {downloading ? 'Downloading...' : 'Download Video'}
            </button>
          </div>

          <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-300">
                pin (Movie / TV Series + Year)
              </label>
              {pin && (
                <button
                  type="button"
                  onClick={() => copyValue('pin', pin)}
                  className="text-[11px] text-indigo-300 hover:underline"
                >
                  {copiedKey === 'pin' ? 'Copied!' : 'Copy Pin'}
                </button>
              )}
            </div>
            <input
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="e.g. The Dark Knight (2008) or Breaking Bad (2008–2013)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] font-medium text-slate-400">
                  Scene Context (detected or manual hint)
                </label>
                <textarea
                  rows={2}
                  value={sceneHint}
                  onChange={(e) => setSceneHint(e.target.value)}
                  placeholder="Short description of what happens in the clip..."
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-400">
                  Dialogue (optional)
                </label>
                <textarea
                  rows={2}
                  value={dialogueHint}
                  onChange={(e) => setDialogueHint(e.target.value)}
                  placeholder="Key line spoken in the scene..."
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-300">
                taglines (selected from generated captions, no punctuation)
              </label>
              {tagline && (
                <button
                  type="button"
                  onClick={() => copyValue('tagline', tagline)}
                  className="text-[11px] text-indigo-300 hover:underline"
                >
                  {copiedKey === 'tagline' ? 'Copied!' : 'Copy Tagline'}
                </button>
              )}
            </div>
            <input
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              placeholder="Short informative hook without punctuation..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
            />

            <div className="flex items-center justify-between pt-2">
              <label className="text-xs font-semibold text-slate-300">
                Selected Caption (active in sheet)
              </label>
              {caption && (
                <button
                  type="button"
                  onClick={() => copyValue('caption', caption)}
                  className="text-[11px] text-indigo-300 hover:underline"
                >
                  {copiedKey === 'caption' ? 'Copied!' : 'Copy Caption'}
                </button>
              )}
            </div>
            <textarea
              rows={2}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="8 to 22 word reaction without punctuation..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
            />

            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveManualEdits}
                className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
              >
                Save Text Edits
              </button>
            </div>
          </section>

          {captionOptions.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
                  5 AI Caption Options ({ai?.model})
                </h3>
                <span className="text-[11px] text-slate-500">
                  Pick any option for Tagline or Caption
                </span>
              </div>

              <div className="space-y-2">
                {captionOptions.map((opt, idx) => {
                  const normalizedOptSingleLine = opt.text.replace(/\s*\r?\n+\s*/g, ' ').trim();
                  const isActiveCaption = caption.trim() === opt.text.trim();
                  const isActiveTagline = tagline.trim() === normalizedOptSingleLine;
                  return (
                    <div
                      key={`${idx}-${opt.text.slice(0, 20)}`}
                      className={`rounded-xl border p-3 transition ${
                        isActiveCaption || isActiveTagline
                          ? 'border-indigo-500 bg-indigo-500/10'
                          : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-semibold text-slate-400">
                            #{idx + 1}
                          </span>
                          {opt.isBest && (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                              🔥 BEST
                            </span>
                          )}
                          {opt.isTagline && (
                            <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              SCENE TAGLINE
                            </span>
                          )}
                          <span className="text-[11px] text-slate-500">{opt.approach}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => copyValue(`opt-${idx}`, opt.text)}
                            className="rounded px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                          >
                            {copiedKey === `opt-${idx}` ? 'Copied' : 'Copy'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleApplyGeneratedText('tagline', opt.text)}
                            className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                              isActiveTagline
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-800 text-emerald-300 hover:bg-slate-700'
                            }`}
                          >
                            {isActiveTagline ? 'Tagline ✓' : 'Use as Tagline'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleApplyGeneratedText('caption', opt.text)}
                            className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                              isActiveCaption
                                ? 'bg-indigo-600 text-white'
                                : 'bg-slate-800 text-indigo-300 hover:bg-slate-700'
                            }`}
                          >
                            {isActiveCaption ? 'Caption ✓' : 'Use as Caption'}
                          </button>
                        </div>
                      </div>
                      <p className="mt-1.5 whitespace-pre-line text-xs text-slate-100">
                        {opt.text}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          <section className="space-y-2 border-t border-slate-800 pt-4">
            <p className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              Quick Status
            </p>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_STATUSES.map((status) => (
                <button
                  key={status}
                  type="button"
                  disabled={busy}
                  onClick={() => handleQuickStatus(status)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium capitalize transition ${
                    task.status === status
                      ? 'ring-2 ring-white/60 ' + TASK_STATUS_META[status].badgeClass
                      : TASK_STATUS_META[status].badgeClass + ' opacity-75 hover:opacity-100'
                  }`}
                >
                  {TASK_STATUS_META[status].label}
                </button>
              ))}
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
