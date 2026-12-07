import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  HardDrive,
  LogIn,
  RefreshCw,
  Settings,
  X,
} from 'lucide-react';
import type { FriendlyError } from '../lib/errorGuide';

interface ErrorGuideBannerProps {
  error: FriendlyError;
  onDismiss: () => void;
  onAction?: (action: NonNullable<FriendlyError['action']>) => void;
}

export function ErrorGuideBanner({ error, onDismiss, onAction }: ErrorGuideBannerProps) {
  const [showDetail, setShowDetail] = useState(false);
  const [countdownText, setCountdownText] = useState('');

  useEffect(() => {
    if (error.action !== 'switch_local') return;
    const updateCountdown = () => {
      const now = new Date();
      const utcDate = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
      const ptDate = new Date(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
      const ptOffsetMs = ptDate.getTime() - utcDate.getTime();
      const ptCurrentMs = now.getTime() + ptOffsetMs;
      const ptCurrentDate = new Date(ptCurrentMs);
      const nextPtMidnight = new Date(
        Date.UTC(
          ptCurrentDate.getUTCFullYear(),
          ptCurrentDate.getUTCMonth(),
          ptCurrentDate.getUTCDate() + 1,
          0,
          0,
          0,
          0
        )
      );
      const nextPtMidnightUtcMs = nextPtMidnight.getTime() - ptOffsetMs;
      const diffMs = Math.max(0, nextPtMidnightUtcMs - now.getTime());
      const totalSecs = Math.floor(diffMs / 1000);
      const hours = Math.floor(totalSecs / 3600);
      const minutes = Math.floor((totalSecs % 3600) / 60);
      const seconds = totalSecs % 60;
      setCountdownText(`${hours}h ${minutes}m ${seconds}s`);
    };
    updateCountdown();
    const timer = setInterval(updateCountdown, 1000);
    return () => clearInterval(timer);
  }, [error.action]);

  const actionLabel =
    error.action === 'signin'
      ? 'Sign in with Google'
      : error.action === 'automation'
      ? 'Open Automation Settings'
      : error.action === 'switch_local'
      ? 'Switch to Local Queues (No API Limit)'
      : error.action === 'refresh'
      ? 'Refresh Playlists'
      : null;

  return (
    <div
      role="alert"
      className="rounded-xl border border-red-200 bg-red-50 p-5 text-red-950"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
          <div>
            <h2 className="font-display text-base font-semibold text-red-950">
              {error.title}
            </h2>
            <p className="mt-1 text-sm text-red-900">{error.summary}</p>
            {error.action === 'switch_local' && countdownText && (
              <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-red-100 px-3 py-1 font-mono text-xs font-semibold text-red-900">
                <span>Quota resets in:</span>
                <span className="text-red-700">{countdownText} (Midnight PT)</span>
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-lg p-1.5 text-red-700 transition-colors hover:bg-red-100"
          aria-label="Dismiss error guide"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-4 rounded-lg border border-red-200 bg-white p-4">
        <p className="text-xs font-semibold text-slate-800">How to fix this step by step:</p>
        <ol className="mt-2 space-y-1.5 text-sm text-slate-700">
          {error.steps.map((step, idx) => (
            <li key={`${idx}-${step}`} className="flex items-start gap-2.5">
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-red-100 font-mono text-xs font-semibold text-red-700 tabular-nums">
                {idx + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => setShowDetail((v) => !v)}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800"
          >
            {showDetail ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            Technical details
          </button>

          {error.action && actionLabel && onAction && (
            <button
              type="button"
              onClick={() => onAction(error.action!)}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-red-700"
            >
              {error.action === 'signin' && <LogIn className="h-3.5 w-3.5" />}
              {error.action === 'automation' && <Settings className="h-3.5 w-3.5" />}
              {error.action === 'switch_local' && <HardDrive className="h-3.5 w-3.5" />}
              {error.action === 'refresh' && <RefreshCw className="h-3.5 w-3.5" />}
              {actionLabel}
            </button>
          )}
        </div>

        {showDetail && (
          <p className="mt-2.5 break-words rounded-md bg-slate-50 px-3 py-2 font-mono text-xs text-slate-600">
            {error.detail}
          </p>
        )}
      </div>
    </div>
  );
}
