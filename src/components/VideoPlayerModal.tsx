import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, SkipForward, X } from 'lucide-react';
import type { YouTubePlaylistSummary, YouTubeVideoItem } from '../types';

declare global {
  interface Window {
    YT?: {
      Player: new (
        elementId: string,
        options: {
          videoId: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onStateChange?: (event: { data: number }) => void;
          };
        }
      ) => {
        destroy: () => void;
        loadVideoById: (videoId: string) => void;
      };
      PlayerState?: {
        ENDED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface VideoPlayerModalProps {
  video: YouTubeVideoItem | null;
  queue: YouTubeVideoItem[];
  sourcePlaylistTitle: string;
  destinationOptions: YouTubePlaylistSummary[];
  targetPlaylistId: string;
  isMoving: boolean;
  onChangeTargetPlaylistId: (playlistId: string) => void;
  onClose: () => void;
  onMoveAndAdvance: (
    video: YouTubeVideoItem,
    nextVideo: YouTubeVideoItem | null,
    destinationId: string
  ) => void;
  onSelectVideo: (video: YouTubeVideoItem) => void;
}

export function VideoPlayerModal({
  video,
  queue,
  sourcePlaylistTitle,
  destinationOptions,
  targetPlaylistId,
  isMoving,
  onChangeTargetPlaylistId,
  onClose,
  onMoveAndAdvance,
  onSelectVideo,
}: VideoPlayerModalProps) {
  const playerContainerId = useId().replace(/:/g, '_');
  const playerRef = useRef<{ destroy: () => void } | null>(null);
  const [autoMoveOnEnd, setAutoMoveOnEnd] = useState(true);

  const effectiveTargetId = destinationOptions.some((p) => p.id === targetPlaylistId)
    ? targetPlaylistId
    : destinationOptions[0]?.id || '';
  const targetPlaylist = destinationOptions.find((p) => p.id === effectiveTargetId);

  const currentIndex = video
    ? queue.findIndex((item) => item.playlistItemId === video.playlistItemId)
    : -1;
  const nextVideo =
    currentIndex >= 0 && currentIndex + 1 < queue.length ? queue[currentIndex + 1] : null;

  const latestCallbacksRef = useRef({
    video,
    nextVideo,
    autoMoveOnEnd,
    effectiveTargetId,
    onMoveAndAdvance,
  });
  latestCallbacksRef.current = {
    video,
    nextVideo,
    autoMoveOnEnd,
    effectiveTargetId,
    onMoveAndAdvance,
  };

  useEffect(() => {
    if (!video) return;

    let cancelled = false;

    const mountPlayer = () => {
      if (cancelled || !window.YT?.Player) return;
      if (playerRef.current) {
        playerRef.current.destroy();
        playerRef.current = null;
      }

      playerRef.current = new window.YT.Player(playerContainerId, {
        videoId: video.videoId,
        playerVars: {
          autoplay: 1,
          rel: 0,
          modestbranding: 1,
        },
        events: {
          onStateChange: (event) => {
            if (event.data === 0) {
              const latest = latestCallbacksRef.current;
              if (latest.autoMoveOnEnd && latest.video && latest.effectiveTargetId) {
                latest.onMoveAndAdvance(
                  latest.video,
                  latest.nextVideo,
                  latest.effectiveTargetId
                );
              }
            }
          },
        },
      });
    };

    if (window.YT?.Player) {
      mountPlayer();
    } else {
      const prevReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prevReady?.();
        mountPlayer();
      };

      if (!document.getElementById('yt-iframe-api-script')) {
        const tag = document.createElement('script');
        tag.id = 'yt-iframe-api-script';
        tag.src = 'https://www.youtube.com/iframe_api';
        document.body.appendChild(tag);
      }
    }

    return () => {
      cancelled = true;
      if (playerRef.current) {
        playerRef.current.destroy();
        playerRef.current = null;
      }
    };
  }, [video?.videoId, playerContainerId]);

  if (!video) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="player-modal-title"
    >
      <div className="flex w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500">
              {sourcePlaylistTitle}
              <span className="mx-1.5" aria-hidden="true">
                ·
              </span>
              {video.channelTitle}
            </p>
            <h2
              id="player-modal-title"
              className="truncate font-display text-base font-semibold text-slate-900"
            >
              {video.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-red-600"
            aria-label="Close video player"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="aspect-video w-full bg-slate-950">
          <div id={playerContainerId} className="h-full w-full" />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={autoMoveOnEnd}
                onChange={(e) => setAutoMoveOnEnd(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-red-600 focus:ring-red-600"
              />
              <span>Auto-move on end to</span>
            </label>

            <select
              aria-label="Destination playlist"
              value={effectiveTargetId}
              onChange={(e) => onChangeTargetPlaylistId(e.target.value)}
              className="h-9 max-w-[220px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-red-600 focus:outline-none"
            >
              {destinationOptions.length === 0 ? (
                <option value="">No destination playlist</option>
              ) : (
                destinationOptions.map((pl) => (
                  <option key={pl.id} value={pl.id}>
                    {pl.title}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex items-center gap-3">
            {nextVideo && (
              <button
                type="button"
                onClick={() => onSelectVideo(nextVideo)}
                className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-red-600"
              >
                <SkipForward className="h-4 w-4" />
                Skip to Next
              </button>
            )}
            <button
              type="button"
              disabled={!targetPlaylist || isMoving}
              onClick={() => onMoveAndAdvance(video, nextVideo, effectiveTargetId)}
              className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-red-600 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              {isMoving ? 'Queueing Move...' : 'Watched — Move & Next'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
