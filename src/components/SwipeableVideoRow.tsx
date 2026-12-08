import { motion, useMotionValue, useTransform } from 'motion/react';
import { ArrowRight, CheckSquare, Film, Play, Square, Trash2 } from 'lucide-react';
import type { YouTubeVideoItem } from '../types';
import type { VideoSortOption } from '../lib/videoSort';

interface SwipeableVideoRowProps {
  video: YouTubeVideoItem;
  currentPlaylistId: string;
  checked: boolean;
  hasDestination: boolean;
  isBusy: boolean;
  sortBy?: VideoSortOption;
  onToggleSelect: (playlistItemId: string) => void;
  onSelectPlaylist: (playlistId: string) => void;
  onWatch: (video: YouTubeVideoItem) => void;
  onRequestMove: (video: YouTubeVideoItem) => void;
  onRequestRemove: (video: YouTubeVideoItem) => void;
}

const SWIPE_THRESHOLD = 85;

export function SwipeableVideoRow({
  video,
  currentPlaylistId,
  checked,
  hasDestination,
  isBusy,
  sortBy = 'playlist',
  onToggleSelect,
  onSelectPlaylist,
  onWatch,
  onRequestMove,
  onRequestRemove,
}: SwipeableVideoRowProps) {
  const x = useMotionValue(0);
  const moveOpacity = useTransform(x, [15, SWIPE_THRESHOLD], [0, 1]);
  const removeOpacity = useTransform(x, [-SWIPE_THRESHOLD, -15], [1, 0]);

  const pubDate = video.publishedAt ? new Date(video.publishedAt).toLocaleDateString() : '';
  const addedDate = video.addedAt ? new Date(video.addedAt).toLocaleDateString() : '';
  const isSortAdded = sortBy === 'newest_added' || sortBy === 'oldest_added';
  const isSortReleased = sortBy === 'newest_released' || sortBy === 'oldest_released';
  const showAdded = Boolean(addedDate && (isSortAdded || addedDate !== pubDate));
  const playlists = video.inPlaylists || [];

  return (
    <li className="relative overflow-hidden bg-white select-none">
      {/* Left reveal: Swipe Right -> Move to Playlist */}
      <motion.div
        style={{ opacity: moveOpacity }}
        className="pointer-events-none absolute inset-y-0 left-0 flex w-44 items-center gap-2 bg-emerald-600 px-5 text-xs font-semibold text-white"
        aria-hidden="true"
      >
        <ArrowRight className="h-4 w-4 shrink-0" />
        <span className="whitespace-nowrap">Move to Playlist</span>
      </motion.div>

      {/* Right reveal: Swipe Left -> Remove from Playlist */}
      <motion.div
        style={{ opacity: removeOpacity }}
        className="pointer-events-none absolute inset-y-0 right-0 flex w-44 items-center justify-end gap-2 bg-red-600 px-5 text-xs font-semibold text-white"
        aria-hidden="true"
      >
        <span className="whitespace-nowrap">Remove Video</span>
        <Trash2 className="h-4 w-4 shrink-0" />
      </motion.div>

      {/* Draggable foreground row */}
      <motion.div
        style={{ x }}
        drag="x"
        dragDirectionLock
        dragConstraints={{ left: -140, right: 140 }}
        dragElastic={0.18}
        dragSnapToOrigin
        onDragEnd={(_event, info) => {
          if (isBusy) return;
          if (info.offset.x >= SWIPE_THRESHOLD || info.velocity.x >= 450) {
            onRequestMove(video);
          } else if (info.offset.x <= -SWIPE_THRESHOLD || info.velocity.x <= -450) {
            onRequestRemove(video);
          }
        }}
        className="relative z-10 flex flex-wrap items-center justify-between gap-4 bg-white px-5 py-3.5 transition-colors hover:bg-slate-50 sm:flex-nowrap touch-pan-y cursor-grab active:cursor-grabbing"
      >
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onToggleSelect(video.playlistItemId)}
            aria-label={`Select ${video.title}`}
            className="shrink-0 text-slate-400 hover:text-slate-700"
          >
            {checked ? (
              <CheckSquare className="h-4 w-4 text-red-600" />
            ) : (
              <Square className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onWatch(video)}
            className="group relative h-14 w-24 shrink-0 overflow-hidden rounded-md border border-slate-200 bg-slate-100"
          >
            {video.thumbnailUrl ? (
              <img
                src={video.thumbnailUrl}
                alt={video.title}
                referrerPolicy="no-referrer"
                draggable={false}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-slate-400">
                <Film className="h-5 w-5" />
              </div>
            )}
            <div className="absolute inset-0 flex items-center justify-center bg-slate-950/30 opacity-0 transition-opacity group-hover:opacity-100">
              <Play className="h-5 w-5 fill-white text-white" />
            </div>
          </button>

          <div className="min-w-0 flex-1">
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onWatch(video)}
              className="block max-w-full truncate text-left text-sm font-semibold text-slate-900 hover:text-red-600"
            >
              {video.title}
            </button>
            <p className="mt-0.5 truncate text-xs text-slate-500">
              <span>{video.channelTitle}</span>
              {pubDate && (
                <>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  <span className={isSortReleased ? 'font-medium text-slate-700' : undefined}>
                    Released <span className="font-mono tabular-nums">{pubDate}</span>
                  </span>
                </>
              )}
              {showAdded && (
                <>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  <span className={isSortAdded ? 'font-medium text-slate-700' : undefined}>
                    Added <span className="font-mono tabular-nums">{addedDate}</span>
                  </span>
                </>
              )}
            </p>
            {playlists.length > 0 && (() => {
              const isLocalEntry = (pl: { id: string; storageSource?: 'local' | 'youtube' }) =>
                pl.storageSource === 'local' || pl.id.startsWith('loc_') || pl.id.startsWith('local_');
              const hasLocal = playlists.some(isLocalEntry);
              const hasYouTube = playlists.some((pl) => !isLocalEntry(pl));
              const storageSummary =
                hasLocal && hasYouTube
                  ? 'Local + YouTube'
                  : hasLocal
                  ? 'Local only'
                  : 'YouTube only';

              return (
                <div
                  className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      hasLocal && hasYouTube
                        ? 'bg-indigo-100 text-indigo-800'
                        : hasLocal
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-red-100 text-red-800'
                    }`}
                  >
                    {storageSummary}
                  </span>
                  <span className="text-slate-400">Playlists:</span>
                  {playlists.map((pl) => {
                    const isPlLocal = isLocalEntry(pl);
                    return (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => onSelectPlaylist(pl.id)}
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] transition-colors hover:underline ${
                          pl.id === currentPlaylistId
                            ? 'border-slate-300 bg-slate-100 font-semibold text-slate-800'
                            : 'border-slate-200 bg-white font-medium text-slate-700 hover:border-slate-300'
                        }`}
                      >
                        <span
                          className={`font-semibold uppercase text-[9px] ${
                            isPlLocal ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {isPlLocal ? 'Local' : 'YouTube'}
                        </span>
                        <span className="text-slate-300" aria-hidden="true">
                          ·
                        </span>
                        <span className="max-w-[180px] truncate">{pl.title}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </div>

        <div
          className="flex items-center gap-2 shrink-0"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => onWatch(video)}
            className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
          >
            <Play className="h-3.5 w-3.5" />
            Watch
          </button>

          <button
            type="button"
            disabled={!hasDestination || isBusy}
            onClick={() => onRequestMove(video)}
            className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-800 transition-colors hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800 disabled:opacity-40"
          >
            Move
            <ArrowRight className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => onRequestRemove(video)}
            aria-label={`Remove ${video.title} from playlist`}
            className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-red-600 transition-colors hover:border-red-200 hover:bg-red-50 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove
          </button>
        </div>
      </motion.div>
    </li>
  );
}
