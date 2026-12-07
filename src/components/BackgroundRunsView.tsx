import { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Play,
  XCircle,
} from 'lucide-react';
import { explainError } from '../lib/errorGuide';
import type { BackgroundJob } from '../types';

interface BackgroundRunsViewProps {
  jobs: BackgroundJob[];
  onRunSync: () => void;
  isSyncing: boolean;
}

const JOB_LABELS: Record<BackgroundJob['type'], string> = {
  daily_sync: 'Daily Notification Sync',
  sync_days: 'Selected Days Sync',
  move_videos: 'Move Watched Videos',
  remove_videos: 'Remove Playlist Videos',
  delete_empty: 'Delete Empty Playlists',
  export_youtube: 'Export Local Playlist to YouTube',
};

export function BackgroundRunsView({
  jobs,
  onRunSync,
  isSyncing,
}: BackgroundRunsViewProps) {
  const [expandedJobId, setExpandedJobId] = useState<string | null>(jobs[0]?.id || null);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Background Task Queue
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Concurrent worker tasks execute asynchronously on the server so channel scans, video
            moves, and cleanups never block your browser.
          </p>
        </div>
        <button
          type="button"
          onClick={onRunSync}
          disabled={isSyncing}
          className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-50"
        >
          {isSyncing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Play className="h-4 w-4" />
          )}
          Queue Daily Sync Now
        </button>
      </div>

      {jobs.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <Clock className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
            No Background Runs Yet
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600">
            Trigger a daily sync, move watched videos, or clean up empty playlists to monitor live
            worker progress and execution logs here.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <ul className="divide-y divide-slate-200">
            {jobs.map((job) => {
              const isExpanded = expandedJobId === job.id;
              const pct =
                job.progress.total > 0
                  ? Math.min(100, Math.round((job.progress.current / job.progress.total) * 100))
                  : 0;

              return (
                <li key={job.id} className="bg-white">
                  <button
                    type="button"
                    onClick={() => setExpandedJobId(isExpanded ? null : job.id)}
                    className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-slate-50"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {job.status === 'running' || job.status === 'queued' ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-600" />
                      ) : job.status === 'completed' ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      ) : (
                        <XCircle className="h-4 w-4 shrink-0 text-red-600" />
                      )}

                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">
                          {JOB_LABELS[job.type]}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          <span className="capitalize">{job.status}</span>
                          <span className="mx-1.5" aria-hidden="true">
                            ·
                          </span>
                          <span className="capitalize">{job.trigger}</span>
                          <span className="mx-1.5" aria-hidden="true">
                            ·
                          </span>
                          <span className="font-mono tabular-nums">
                            {new Date(job.createdAt).toLocaleTimeString()}
                          </span>
                          {job.durationMs !== null && (
                            <>
                              <span className="mx-1.5" aria-hidden="true">
                                ·
                              </span>
                              <span className="font-mono tabular-nums">
                                {(job.durationMs / 1000).toFixed(2)}s
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <div className="hidden text-right text-xs text-slate-600 sm:block">
                        {(job.type === 'daily_sync' || job.type === 'sync_days') &&
                          job.summary.channelsScanned !== undefined && (
                            <span className="font-mono tabular-nums">
                              {job.summary.channelsScanned} ch · +{job.summary.videosAdded ?? 0}{' '}
                              added
                            </span>
                          )}
                        {job.type === 'move_videos' && job.summary.videosMoved !== undefined && (
                          <span className="font-mono tabular-nums">
                            {job.summary.videosMoved} moved
                          </span>
                        )}
                        {job.type === 'remove_videos' &&
                          job.summary.videosRemoved !== undefined && (
                            <span className="font-mono tabular-nums">
                              {job.summary.videosRemoved} removed
                            </span>
                          )}
                        {job.type === 'delete_empty' &&
                          job.summary.playlistsDeleted !== undefined && (
                            <span className="font-mono tabular-nums">
                              {job.summary.playlistsDeleted} deleted
                            </span>
                          )}
                        {job.type === 'export_youtube' &&
                          job.summary.videosAdded !== undefined && (
                            <span className="font-mono tabular-nums">
                              +{job.summary.videosAdded} pushed
                            </span>
                          )}
                      </div>

                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 text-slate-400" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-slate-400" />
                      )}
                    </div>
                  </button>

                  {(job.status === 'running' || job.status === 'queued') && (
                    <div className="border-t border-slate-100 bg-slate-50 px-5 py-3">
                      <div className="flex items-center justify-between text-xs text-slate-600">
                        <span>{job.progress.label}</span>
                        <span className="font-mono tabular-nums">{pct}%</span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className="h-full bg-red-600 transition-all duration-200"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {isExpanded && (
                    <div className="border-t border-slate-100 bg-slate-50 px-5 py-4 space-y-4">
                      {job.error && (() => {
                        const guide = explainError(job.error);
                        return (
                          <div className="rounded-lg border border-red-200 bg-white p-4">
                            <p className="font-display text-sm font-semibold text-red-900">
                              {guide.title}
                            </p>
                            <p className="mt-0.5 text-xs text-red-800">{guide.summary}</p>
                            <p className="mt-3 text-xs font-semibold text-slate-800">
                              How to fix this step by step:
                            </p>
                            <ol className="mt-1.5 space-y-1 text-xs text-slate-700">
                              {guide.steps.map((step, sIdx) => (
                                <li key={`${job.id}-step-${sIdx}`} className="flex items-start gap-2">
                                  <span className="font-mono font-semibold text-red-700 tabular-nums">
                                    {sIdx + 1}.
                                  </span>
                                  <span>{step}</span>
                                </li>
                              ))}
                            </ol>
                            <p className="mt-2.5 font-mono text-[11px] text-slate-500">
                              Raw error: {guide.detail}
                            </p>
                          </div>
                        );
                      })()}
                      <ul className="space-y-1.5 font-mono text-xs text-slate-700">
                        {job.logs.map((entry, idx) => (
                          <li key={`${job.id}-log-${idx}`} className="flex items-start gap-2.5">
                            <span className="shrink-0 text-slate-400 tabular-nums">
                              {new Date(entry.timestamp).toLocaleTimeString()}
                            </span>
                            <span
                              className={
                                entry.level === 'error'
                                  ? 'text-red-700'
                                  : entry.level === 'warn'
                                  ? 'text-amber-700'
                                  : entry.level === 'success'
                                  ? 'text-emerald-700'
                                  : 'text-slate-700'
                              }
                            >
                              {entry.message}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
