'use client';

import { useEffect, useRef, useState } from 'react';
import {
  captureTaskFrame,
  downloadTaskVideoToDevice,
  getMediaFrameUrl,
  getMediaVideoUrl,
  retryTaskDownload,
  updateTask,
  uploadTaskVideo,
  type VideoTask,
} from '../lib/api';

export function MediaPreviewModal({
  task,
  onClose,
  onUpdated,
}: {
  task: VideoTask | null;
  onClose: () => void;
  onUpdated: (updatedTask: VideoTask) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timestampInput, setTimestampInput] = useState('0');

  useEffect(() => {
    if (!task) return;
    setError(null);
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [task, busy, onClose]);

  if (!task) return null;

  async function handleSelectFrame(framePath: string) {
    if (!task) return;
    setBusy(true);
    setError(null);
    try {
      const res = await updateTask(task.id, { selectedFramePath: framePath });
      onUpdated(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to select frame');
    } finally {
      setBusy(false);
    }
  }

  async function handleCaptureCurrent() {
    if (!task) return;
    const currentSeconds = videoRef.current
      ? Number(videoRef.current.currentTime.toFixed(2))
      : Number.parseFloat(timestampInput) || 0;

    setBusy(true);
    setError(null);
    try {
      const res = await captureTaskFrame(task.id, currentSeconds);
      onUpdated(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to capture frame');
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadToDevice() {
    if (!task) return;
    setBusy(true);
    setError(null);
    try {
      await downloadTaskVideoToDevice(task);
      if (task.status === 'PENDING' || task.status === 'DOWNLOADING') {
        onUpdated({ ...task, status: 'DOWNLOADED', downloadError: null });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download video to device');
    } finally {
      setBusy(false);
    }
  }

  async function handleRetryDownload() {
    if (!task) return;
    setBusy(true);
    setError(null);
    try {
      const res = await retryTaskDownload(task.id);
      onUpdated(res.task);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to queue retry');
    } finally {
      setBusy(false);
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    if (!task) return;
    const file = e.target.files?.[0];
    if (!file) return;

    setBusy(true);
    setError(null);
    try {
      const res = await uploadTaskVideo(task.id, file);
      onUpdated(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MP4 upload failed');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-white">
              Slot #{task.slotIndex} — Video &amp; Keyframes
            </h2>
            <a
              href={task.postUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-1 block truncate text-xs text-sky-400 hover:underline"
            >
              {task.postUrl}
            </a>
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

        {error && (
          <div className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {task.downloadError && (
          <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
            <p className="font-medium">Download issue: {task.downloadError}</p>
            <p className="mt-1 text-amber-300/80">
              You can retry via yt-dlp or download manually from{' '}
              <a
                href="https://tikdownloader.io/"
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                tikdownloader.io
              </a>{' '}
              and upload the MP4 below.
            </p>
          </div>
        )}

        <div className="mt-5 grid gap-5 md:grid-cols-2">
          <div className="space-y-3">
            <div className="overflow-hidden rounded-xl border border-slate-800 bg-black">
              {task.videoPath ? (
                <video
                  ref={videoRef}
                  src={getMediaVideoUrl(task.videoPath)}
                  controls
                  className="aspect-[9/16] max-h-80 w-full object-contain"
                  onTimeUpdate={(e) => {
                    setTimestampInput(e.currentTarget.currentTime.toFixed(1));
                  }}
                />
              ) : (
                <div className="flex h-64 items-center justify-center px-4 text-center text-xs text-slate-500">
                  No downloaded video yet.
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleDownloadToDevice}
                className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
              >
                {busy ? 'Downloading...' : 'Download to Device'}
              </button>

              {task.videoPath && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleCaptureCurrent}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  Capture Frame ({timestampInput}s)
                </button>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={handleRetryDownload}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              >
                Retry Download
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept="video/mp4,video/quicktime,video/webm"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              >
                Upload MP4
              </button>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
                Extracted Keyframes ({task.framePaths.length})
              </h3>
              {task.selectedFramePath && (
                <span className="text-[11px] text-emerald-300">Primary selected</span>
              )}
            </div>

            {task.framePaths.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-6 text-center text-xs text-slate-500">
                Keyframes will appear automatically after the video downloads.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {task.framePaths.map((framePath) => {
                  const selected = task.selectedFramePath === framePath;
                  return (
                    <button
                      key={framePath}
                      type="button"
                      disabled={busy}
                      onClick={() => handleSelectFrame(framePath)}
                      className={`group overflow-hidden rounded-xl border text-left transition ${
                        selected
                          ? 'border-indigo-500 ring-2 ring-indigo-500/40'
                          : 'border-slate-800 hover:border-slate-600'
                      }`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={getMediaFrameUrl(framePath)}
                        alt={framePath}
                        className="h-32 w-full bg-black object-cover"
                      />
                      <div className="flex items-center justify-between bg-slate-950 px-2 py-1 text-[10px]">
                        <span className="truncate text-slate-400">{framePath}</span>
                        {selected && (
                          <span className="ml-1 shrink-0 font-semibold text-indigo-300">
                            Selected
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
