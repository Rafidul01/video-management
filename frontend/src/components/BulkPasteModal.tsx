'use client';

import { useState } from 'react';
import {
  enqueueSheetLinks,
  type EnqueueLinksResponse,
  type SheetCode,
} from '../lib/api';

const SHEET_QUOTAS: Record<SheetCode, number> = {
  B1: 20,
  B2: 20,
  B3: 10,
};

export function BulkPasteModal({
  open,
  defaultSheet = 'B3',
  lockSheet = false,
  onClose,
  onSuccess,
}: {
  open: boolean;
  defaultSheet?: SheetCode;
  lockSheet?: boolean;
  onClose: () => void;
  onSuccess: (sheetCode: SheetCode) => void;
}) {
  const [sheetCode, setSheetCode] = useState<SheetCode>(defaultSheet);
  const [rawUrls, setRawUrls] = useState('');
  const [allowDuplicates, setAllowDuplicates] = useState(false);
  const [preview, setPreview] = useState<EnqueueLinksResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handlePreview() {
    setError(null);
    setLoading(true);
    try {
      const res = await enqueueSheetLinks(sheetCode, {
        urls: rawUrls,
        allowDuplicates,
        previewOnly: true,
      });
      setPreview(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Preview failed';
      setError(
        msg === 'Failed to fetch'
          ? 'Cannot reach backend API on http://localhost:4000. Start the backend server (cd backend && npm run dev).'
          : msg,
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit() {
    setError(null);
    setLoading(true);
    try {
      const res = await enqueueSheetLinks(sheetCode, {
        urls: rawUrls,
        allowDuplicates,
        previewOnly: false,
      });
      if (res.acceptedCount === 0 && res.invalidItems.length > 0) {
        setPreview(res);
        setError('No valid TikTok URLs were added.');
        return;
      }
      setRawUrls('');
      setPreview(null);
      onSuccess(sheetCode);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to add links';
      setError(
        msg === 'Failed to fetch'
          ? 'Cannot reach backend API on http://localhost:4000. Start the backend server (cd backend && npm run dev).'
          : msg,
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-lg font-semibold text-white">
              Add / Bulk Paste TikTok Links
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Paste one URL or multiple URLs (one per line). Overflow fills subsequent days automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2.5 py-1 text-sm text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            ✕
          </button>
        </div>

        <div className="mt-5 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-medium text-slate-300">Target Sheet:</span>
            {(['B1', 'B2', 'B3'] as SheetCode[]).map((code) => (
              <button
                key={code}
                type="button"
                disabled={lockSheet && code !== defaultSheet}
                onClick={() => {
                  setSheetCode(code);
                  setPreview(null);
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  sheetCode === code
                    ? 'bg-indigo-500 text-white'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700 disabled:opacity-40'
                }`}
              >
                {code} ({SHEET_QUOTAS[code]}/day)
              </button>
            ))}
          </div>

          <textarea
            rows={7}
            value={rawUrls}
            onChange={(e) => {
              setRawUrls(e.target.value);
              setPreview(null);
            }}
            placeholder={`https://www.tiktok.com/@primemovies/video/7700112233\nhttps://www.tiktok.com/@nbmovie053/video/7700112244`}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
          />

          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={allowDuplicates}
              onChange={(e) => {
                setAllowDuplicates(e.target.checked);
                setPreview(null);
              }}
              className="rounded border-slate-600 bg-slate-950"
            />
            Allow duplicate URLs already present in {sheetCode}
          </label>

          {preview && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs">
              <div className="flex flex-wrap gap-4">
                <span className="text-emerald-300">
                  Valid to queue: <strong>{preview.acceptedCount}</strong>
                </span>
                {typeof preview.totalDaysSpanned === 'number' && (
                  <span className="text-slate-300">
                    Queue spans: <strong>{preview.totalDaysSpanned}</strong> day(s) ({preview.dailyQuota}/day)
                  </span>
                )}
                {preview.duplicatesInSheet.length > 0 && (
                  <span className="text-amber-300">
                    Already in sheet: <strong>{preview.duplicatesInSheet.length}</strong>
                  </span>
                )}
                {preview.duplicateInInput.length > 0 && (
                  <span className="text-amber-300">
                    Duplicate lines: <strong>{preview.duplicateInInput.length}</strong>
                  </span>
                )}
                {preview.invalidItems.length > 0 && (
                  <span className="text-rose-300">
                    Invalid: <strong>{preview.invalidItems.length}</strong>
                  </span>
                )}
              </div>
              {preview.invalidItems.length > 0 && (
                <ul className="mt-2 space-y-1 text-rose-400">
                  {preview.invalidItems.slice(0, 4).map((item, idx) => (
                    <li key={idx} className="truncate">
                      • {item.raw} ({item.reason})
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        <div className="mt-6 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!rawUrls.trim() || loading}
            onClick={handlePreview}
            className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3.5 py-2 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20 disabled:opacity-50"
          >
            Preview Allocation
          </button>
          <button
            type="button"
            disabled={!rawUrls.trim() || loading}
            onClick={handleSubmit}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {loading ? 'Saving...' : `Add to ${sheetCode}`}
          </button>
        </div>
      </div>
    </div>
  );
}
