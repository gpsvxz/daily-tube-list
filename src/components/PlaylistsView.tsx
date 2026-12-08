import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpDown,
  Bell,
  Calendar,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Database,
  Film,
  FolderPlus,
  Pin,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import type {
  QuotaUsageSummary,
  StorageMode,
  YouTubePlaylistSummary,
  YouTubeVideoItem,
} from '../types';
import {
  estimateDeleteEntirePlaylistCost,
  estimateRemoveVideosCost,
} from '../lib/apiCost';
import { VIDEO_SORT_OPTIONS, type VideoSortOption } from '../lib/videoSort';
import { ConfirmModal } from './ConfirmModal';
import { MoveVideosModal } from './MoveVideosModal';
import { SwipeableVideoRow } from './SwipeableVideoRow';

interface PlaylistsViewProps {
  playlists: YouTubePlaylistSummary[];
  selectedPlaylist: YouTubePlaylistSummary | undefined;
  items: YouTubeVideoItem[];
  isLoadingItems: boolean;
  targetPlaylistId: string;
  autoCleanupEmptySource: boolean;
  storageMode: StorageMode;
  pinnedPlaylistIds: string[];
  sortBy: VideoSortOption;
  quotaUsage: QuotaUsageSummary | null;
  isBusy: boolean;
  onChangeSortBy: (sort: VideoSortOption) => void;
  onChangeTargetPlaylistId: (playlistId: string) => void;
  onSelectPlaylist: (playlistId: string) => void;
  onCreatePlaylist: (title: string) => Promise<YouTubePlaylistSummary | null>;
  onOpenSyncDays: () => void;
  onRefreshItems: () => void;
  onLoadUncachedItems: (playlist: YouTubePlaylistSummary) => void;
  onOpenPlayer: (video: YouTubeVideoItem, queueOverride?: YouTubeVideoItem[]) => void;
  onExportToYouTube: (playlistId: string) => Promise<void>;
  onMoveVideos: (
    itemsToMove: YouTubeVideoItem[],
    destinationPlaylistId: string,
    deleteIfEmpty: boolean
  ) => Promise<void>;
  onRemoveVideos: (
    itemsToRemove: YouTubeVideoItem[],
    deleteIfEmpty: boolean
  ) => Promise<void>;
  onDeleteEmptyPlaylist: (playlistId: string) => Promise<void>;
  onTogglePin: (playlistId: string) => Promise<void>;
  onDeleteEntirePlaylist: (playlistId: string) => Promise<void>;
  onOpenBellBackfill: () => void;
  onLoadFromFirebase?: () => void;
  isLoadingFirebase?: boolean;
}

export function PlaylistsView({
  playlists,
  selectedPlaylist,
  items,
  isLoadingItems,
  targetPlaylistId,
  autoCleanupEmptySource,
  pinnedPlaylistIds,
  sortBy,
  quotaUsage,
  isBusy,
  onChangeSortBy,
  onChangeTargetPlaylistId,
  onSelectPlaylist,
  onCreatePlaylist,
  onOpenSyncDays,
  onRefreshItems,
  onLoadUncachedItems,
  onOpenPlayer,
  onExportToYouTube,
  onMoveVideos,
  onRemoveVideos,
  onDeleteEmptyPlaylist,
  onTogglePin,
  onDeleteEntirePlaylist,
  onOpenBellBackfill,
  onLoadFromFirebase,
  isLoadingFirebase = false,
}: PlaylistsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [pageSize, setPageSize] = useState<number | 'all'>(50);
  const [currentPage, setCurrentPage] = useState(1);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [creatingArchive, setCreatingArchive] = useState(false);
  const [newArchiveTitle, setNewArchiveTitle] = useState('Watched Archive');
  const [creatingBusy, setCreatingBusy] = useState(false);

  const [pendingMoveItems, setPendingMoveItems] = useState<YouTubeVideoItem[] | null>(null);
  const [pendingRemoveItems, setPendingRemoveItems] = useState<YouTubeVideoItem[] | null>(null);
  const [pendingDeleteEmpty, setPendingDeleteEmpty] = useState(false);
  const [pendingDeleteEntire, setPendingDeleteEntire] = useState(false);

  // Focus search input on "/" keypress when not in another input
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const destinationOptions = useMemo(
    () => playlists.filter((p) => p.id !== selectedPlaylist?.id),
    [playlists, selectedPlaylist?.id]
  );

  const isLocalPl = Boolean(
    selectedPlaylist &&
      (selectedPlaylist.storageSource === 'local' ||
        selectedPlaylist.id.startsWith('loc_') ||
        selectedPlaylist.id.startsWith('local_'))
  );
  const realTotal = Math.max(selectedPlaylist?.itemCount ?? 0, items.length);

  const effectiveTargetId = useMemo(() => {
    if (destinationOptions.some((p) => p.id === targetPlaylistId)) {
      return targetPlaylistId;
    }
    return destinationOptions[0]?.id || '';
  }, [destinationOptions, targetPlaylistId]);

  // Search across all videos in the playlist (up to 5,000) by title, channel, videoId, or position
  const filteredItems = useMemo(() => {
    const rawQ = searchQuery.trim();
    if (!rawQ) return items;
    const q = rawQ.toLowerCase();

    // Check if user pasted a YouTube video URL (e.g. watch?v=ID or youtu.be/ID)
    let extractedVideoId = '';
    if (rawQ.includes('watch?v=')) {
      extractedVideoId = rawQ.split('watch?v=')[1]?.slice(0, 11) || '';
    } else if (rawQ.includes('youtu.be/')) {
      extractedVideoId = rawQ.split('youtu.be/')[1]?.slice(0, 11) || '';
    }

    // Check if user is searching by numeric position like "#45" or "45"
    const posNum = rawQ.startsWith('#')
      ? parseInt(rawQ.slice(1), 10)
      : /^\d+$/.test(rawQ)
      ? parseInt(rawQ, 10)
      : null;

    return items.filter((v, idx) => {
      if (extractedVideoId && v.videoId.toLowerCase() === extractedVideoId.toLowerCase()) {
        return true;
      }
      if (
        posNum !== null &&
        Number.isFinite(posNum) &&
        (v.position + 1 === posNum || idx + 1 === posNum)
      ) {
        return true;
      }
      return (
        v.title.toLowerCase().includes(q) ||
        v.channelTitle.toLowerCase().includes(q) ||
        v.videoId.toLowerCase().includes(q)
      );
    });
  }, [items, searchQuery]);

  // Reset page when search or sort changes
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, sortBy]);

  const totalPages = useMemo(() => {
    if (pageSize === 'all' || filteredItems.length === 0) return 1;
    return Math.max(1, Math.ceil(filteredItems.length / pageSize));
  }, [filteredItems.length, pageSize]);

  const safePage = Math.min(Math.max(1, currentPage), totalPages);

  // Paginated/windowed items rendered to DOM (avoids rendering 5,000 motion components at once)
  const paginatedItems = useMemo(() => {
    if (pageSize === 'all' || filteredItems.length <= 50) return filteredItems;
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

  const validSelectedItemIds = useMemo(
    () =>
      selectedItemIds.filter((id) => filteredItems.some((item) => item.playlistItemId === id)),
    [selectedItemIds, filteredItems]
  );

  const allSelected =
    filteredItems.length > 0 && validSelectedItemIds.length === filteredItems.length;

  const paginatedItemIds = useMemo(
    () => paginatedItems.map((item) => item.playlistItemId),
    [paginatedItems]
  );

  const allPageSelected =
    paginatedItems.length > 0 &&
    paginatedItemIds.every((id) => validSelectedItemIds.includes(id));

  const toggleAll = () => {
    if (allSelected) {
      setSelectedItemIds([]);
    } else {
      setSelectedItemIds(filteredItems.map((i) => i.playlistItemId));
    }
  };

  const toggleCurrentPage = () => {
    if (allPageSelected) {
      setSelectedItemIds((prev) => prev.filter((id) => !paginatedItemIds.includes(id)));
    } else {
      setSelectedItemIds((prev) => [...new Set([...prev, ...paginatedItemIds])]);
    }
  };

  const toggleOne = (playlistItemId: string) => {
    setSelectedItemIds((prev) =>
      prev.includes(playlistItemId)
        ? prev.filter((id) => id !== playlistItemId)
        : [...prev, playlistItemId]
    );
  };

  const handleCreateArchive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newArchiveTitle.trim()) return;
    setCreatingBusy(true);
    try {
      const created = await onCreatePlaylist(newArchiveTitle.trim());
      if (created) {
        onChangeTargetPlaylistId(created.id);
        setCreatingArchive(false);
      }
    } finally {
      setCreatingBusy(false);
    }
  };

  const handleConfirmMove = async (destinationId: string) => {
    if (!pendingMoveItems || !destinationId) return;
    onChangeTargetPlaylistId(destinationId);
    await onMoveVideos(pendingMoveItems, destinationId, autoCleanupEmptySource);
    setPendingMoveItems(null);
    setSelectedItemIds([]);
  };

  const handleConfirmRemove = async () => {
    if (!pendingRemoveItems) return;
    await onRemoveVideos(pendingRemoveItems, autoCleanupEmptySource);
    setPendingRemoveItems(null);
    setSelectedItemIds([]);
  };

  const handleConfirmDeleteEmpty = async () => {
    if (!selectedPlaylist) return;
    await onDeleteEmptyPlaylist(selectedPlaylist.id);
    setPendingDeleteEmpty(false);
  };

  if (!selectedPlaylist) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
          <Film className="h-6 w-6" />
        </div>
        <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
          Select or Create a Playlist
        </h2>
        <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600">
          Choose a playlist from the sidebar, click Run Daily Sync for today, or pick specific
          calendar days to generate dated playlists.
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={onOpenSyncDays}
            className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          >
            <Calendar className="h-4 w-4 text-red-600" />
            Create for Selected Days
          </button>
          {playlists.length > 0 && (
            <button
              type="button"
              onClick={onOpenBellBackfill}
              className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50"
            >
              <Bell className="h-4 w-4 text-red-600" />
              Fill Playlist from Bell
            </button>
          )}
          {onLoadFromFirebase && (
            <button
              type="button"
              onClick={onLoadFromFirebase}
              disabled={isLoadingFirebase || isBusy}
              className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <Database className="h-4 w-4 text-emerald-600" />
              {isLoadingFirebase ? 'Loading from Firebase...' : 'Load from Firebase'}
            </button>
          )}
        </div>
      </div>
    );
  }

  const selectedObjects = filteredItems.filter((item) =>
    validSelectedItemIds.includes(item.playlistItemId)
  );

  return (
    <div className="space-y-6">
      {/* Playlist Header & Action Toolbar */}
      <div className="border-b border-slate-200 pb-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate font-display text-2xl font-bold tracking-tight text-slate-900">
                {selectedPlaylist.title}
              </h1>
              <span
                className={`rounded-md px-2 py-0.5 text-xs font-semibold uppercase tracking-wide shrink-0 ${
                  isLocalPl ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                }`}
              >
                {isLocalPl ? 'Local Queue (0 Quota)' : `YouTube Cloud (${selectedPlaylist.privacyStatus})`}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-600">
              <span className="font-semibold text-slate-900 font-mono tabular-nums">
                {realTotal.toLocaleString()} video{realTotal === 1 ? '' : 's'}
              </span>
              {!isLocalPl && (
                <span className="text-xs text-slate-500 font-medium">
                  (YouTube playlist total)
                </span>
              )}
              {!isLocalPl && items.length > 0 && items.length < realTotal && (
                <span className="rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 border border-amber-200">
                  {items.length.toLocaleString()} loaded · Click Refresh to fetch all {realTotal.toLocaleString()}
                </span>
              )}
              {!isLocalPl && items.length >= realTotal && realTotal > 0 && (
                <span className="rounded bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 border border-emerald-200">
                  All {realTotal.toLocaleString()} loaded & indexed
                </span>
              )}
              {selectedPlaylist.isDailyGenerated && (
                <>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  <span>Daily Subscription Feed</span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {(() => {
              const isPinned = pinnedPlaylistIds.includes(selectedPlaylist.id);
              return (
                <button
                  type="button"
                  onClick={() => void onTogglePin(selectedPlaylist.id)}
                  disabled={isBusy}
                  className={`inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium transition-colors hover:bg-slate-50 ${
                    isPinned ? 'text-amber-600 font-semibold border-amber-300' : 'text-slate-700'
                  }`}
                  title={isPinned ? 'Unpin playlist' : 'Pin playlist to top'}
                >
                  <Pin className={`h-4 w-4 ${isPinned ? 'fill-current' : ''}`} />
                  {isPinned ? 'Pinned' : 'Pin'}
                </button>
              );
            })()}

            <button
              type="button"
              onClick={() => setPendingDeleteEntire(true)}
              disabled={isBusy}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-sm font-semibold text-red-600 transition-colors hover:bg-red-50"
              title="Delete entire playlist"
            >
              <Trash2 className="h-4 w-4" />
              Delete Playlist
            </button>

            <button
              type="button"
              onClick={onOpenBellBackfill}
              disabled={isBusy}
              className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
              title="Check this playlist against your Notification Bell list and input missing videos released in custom days"
            >
              <Bell className="h-4 w-4 text-red-600" />
              Fill from Bell
            </button>

            <button
              type="button"
              onClick={onOpenSyncDays}
              className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              <Calendar className="h-4 w-4 text-red-600" />
              Create for Days
            </button>

            <button
              type="button"
              onClick={onRefreshItems}
              disabled={isLoadingItems}
              className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${isLoadingItems ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            {selectedPlaylist.storageSource === 'local' && items.length > 0 && (
              <button
                type="button"
                onClick={() => void onExportToYouTube(selectedPlaylist.id)}
                disabled={isBusy}
                className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
              >
                <UploadCloud className="h-4 w-4 text-red-600" />
                Push to YouTube
              </button>
            )}

            {items.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onOpenPlayer(
                    filteredItems[0] || items[0],
                    searchQuery ? filteredItems : undefined
                  )
                }
                className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white transition-colors hover:bg-slate-800"
              >
                <Play className="h-4 w-4" />
                Watch Queue
              </button>
            )}
          </div>
        </div>

        {/* Move Destination & Bulk Action Toolbar */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center gap-3">
            <label
              htmlFor="destination-playlist-select"
              className="text-xs font-semibold text-slate-600"
            >
              Move target playlist:
            </label>

            {creatingArchive ? (
              <form onSubmit={handleCreateArchive} className="flex items-center gap-2">
                <input
                  type="text"
                  value={newArchiveTitle}
                  onChange={(e) => setNewArchiveTitle(e.target.value)}
                  placeholder="Destination playlist name..."
                  className="h-9 w-48 rounded-lg border border-slate-300 px-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={creatingBusy}
                  className="h-9 whitespace-nowrap shrink-0 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {creatingBusy ? 'Creating...' : 'Create'}
                </button>
                <button
                  type="button"
                  onClick={() => setCreatingArchive(false)}
                  className="h-9 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 px-3 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </form>
            ) : (
              <div className="flex items-center gap-2">
                <select
                  id="destination-playlist-select"
                  value={effectiveTargetId}
                  onChange={(e) => onChangeTargetPlaylistId(e.target.value)}
                  className="h-9 max-w-xs rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
                >
                  {destinationOptions.length === 0 ? (
                    <option value="">No other playlists available</option>
                  ) : (
                    destinationOptions.map((pl) => {
                      const isPlLocal =
                        pl.storageSource === 'local' ||
                        pl.id.startsWith('loc_') ||
                        pl.id.startsWith('local_');
                      return (
                        <option key={pl.id} value={pl.id}>
                          {isPlLocal ? '[Local] ' : '[YouTube] '} {pl.title} ({pl.itemCount})
                        </option>
                      );
                    })
                  )}
                </select>
                <button
                  type="button"
                  onClick={() => setCreatingArchive(true)}
                  className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  New Playlist
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <ArrowUpDown className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <select
                aria-label="Sort videos"
                value={sortBy}
                onChange={(e) => onChangeSortBy(e.target.value as VideoSortOption)}
                className="h-9 rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
              >
                {VIDEO_SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="relative min-w-[220px] flex-1 max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`Search all ${realTotal.toLocaleString()} videos...`}
                className="h-9 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-16 text-sm text-slate-900 placeholder:text-slate-400 focus:border-red-600 focus:outline-none"
              />
              <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="rounded p-1 text-slate-400 hover:text-slate-600"
                    title="Clear search"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <kbd
                    className="hidden sm:inline-block rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] font-mono text-slate-400"
                    title="Press / to search"
                  >
                    /
                  </kbd>
                )}
                {searchQuery && (
                  <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                    {filteredItems.length}
                  </span>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={selectedObjects.length === 0 || isBusy}
              onClick={() => setPendingRemoveItems(selectedObjects)}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-red-600 transition-colors hover:border-red-200 hover:bg-red-50 disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Remove ({selectedObjects.length})
            </button>

            <button
              type="button"
              disabled={selectedObjects.length === 0 || isBusy}
              onClick={() => setPendingMoveItems(selectedObjects)}
              className="inline-flex h-9 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-40"
            >
              Move Selected ({selectedObjects.length})
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Playlist Items Table / States */}
      {isLoadingItems ? (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white p-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-50 text-red-600">
            <RefreshCw className="h-6 w-6 animate-spin" />
          </div>
          <h3 className="mt-4 font-display text-base font-semibold text-slate-900">
            Loading videos from YouTube playlist...
          </h3>
          <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">
            Fetching all videos (up to 5,000) using YouTube Data API. Once loaded, you can search,
            filter, sort, and swipe through all 5,000 videos instantly with zero lag.
          </p>
          <div className="mt-6 divide-y divide-slate-100 rounded-lg border border-slate-100 bg-slate-50/50">
            {[1, 2, 3, 4].map((row) => (
              <div key={row} className="flex items-center gap-4 px-5 py-3.5 opacity-60">
                <div className="h-4 w-4 rounded bg-slate-200 animate-pulse" />
                <div className="h-12 w-20 shrink-0 rounded-md bg-slate-200 animate-pulse" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-2/3 rounded bg-slate-200 animate-pulse" />
                  <div className="h-3 w-1/3 rounded bg-slate-100 animate-pulse" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : !isLocalPl && realTotal > 0 && items.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-red-50 text-red-600">
            <RefreshCw className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
            {realTotal.toLocaleString()} Video{realTotal === 1 ? '' : 's'} Ready to Load
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600">
            &ldquo;{selectedPlaylist.title}&rdquo; has {realTotal.toLocaleString()} video
            {realTotal === 1 ? '' : 's'} on YouTube that haven&apos;t been downloaded to QueueDay
            cache yet (~{Math.max(1, Math.ceil(realTotal / 50)).toLocaleString()} API unit
            {Math.max(1, Math.ceil(realTotal / 50)) === 1 ? '' : 's'}).
          </p>
          <button
            type="button"
            onClick={() => onLoadUncachedItems(selectedPlaylist)}
            disabled={isBusy || isLoadingItems}
            className="mt-5 inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-50"
          >
            <RefreshCw className="h-4 w-4" />
            Load {realTotal.toLocaleString()} Videos (~
            {Math.max(1, Math.ceil(realTotal / 50)).toLocaleString()} API units)
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <Film className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
            This Playlist Is Empty
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600">
            There are currently 0 videos in &ldquo;{selectedPlaylist.title}&rdquo;. You can safely
            delete this empty playlist to keep your YouTube library tidy.
          </p>
          <button
            type="button"
            onClick={() => setPendingDeleteEmpty(true)}
            disabled={isBusy}
            className="mt-5 inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" />
            Delete Empty Playlist
          </button>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-500">
            <Search className="h-5 w-5" />
          </div>
          <p className="mt-3 text-sm font-semibold text-slate-900">
            No videos match &ldquo;{searchQuery}&rdquo;
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Searched across all {items.length.toLocaleString()} videos in &ldquo;{selectedPlaylist.title}&rdquo; by title, creator, video ID, and #position.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              searchInputRef.current?.focus();
            }}
            className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <X className="h-3.5 w-3.5" />
            Clear Search
          </button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={toggleAll}
                className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 hover:text-slate-900"
              >
                {allSelected ? (
                  <CheckSquare className="h-4 w-4 text-red-600" />
                ) : (
                  <Square className="h-4 w-4 text-slate-400" />
                )}
                <span>
                  {allSelected
                    ? `Deselect all (${filteredItems.length.toLocaleString()})`
                    : `Select all (${filteredItems.length.toLocaleString()})`}
                </span>
              </button>

              {totalPages > 1 && (
                <button
                  type="button"
                  onClick={toggleCurrentPage}
                  className="text-xs text-slate-500 hover:text-slate-800 underline decoration-slate-300"
                >
                  {allPageSelected
                    ? `Deselect page (${paginatedItems.length})`
                    : `Select page (${paginatedItems.length})`}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
              {searchQuery && (
                <span className="font-semibold text-red-700 bg-red-50 border border-red-200 rounded px-2 py-0.5">
                  Found: {filteredItems.length.toLocaleString()} of {realTotal.toLocaleString()}
                </span>
              )}
              <span className="hidden sm:inline">
                Swipe right to move · Swipe left to remove
              </span>
              <span className="font-mono tabular-nums">
                {validSelectedItemIds.length} selected
              </span>
            </div>
          </div>

          <ul className="divide-y divide-slate-200">
            {paginatedItems.map((video) => (
              <SwipeableVideoRow
                key={video.playlistItemId}
                video={video}
                currentPlaylistId={selectedPlaylist.id}
                checked={validSelectedItemIds.includes(video.playlistItemId)}
                hasDestination={destinationOptions.length > 0}
                isBusy={isBusy}
                sortBy={sortBy}
                onToggleSelect={toggleOne}
                onSelectPlaylist={onSelectPlaylist}
                onWatch={onOpenPlayer}
                onRequestMove={(v) => setPendingMoveItems([v])}
                onRequestRemove={(v) => setPendingRemoveItems([v])}
              />
            ))}
          </ul>

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3">
              <div className="text-xs text-slate-600">
                Showing{' '}
                <strong className="text-slate-900">
                  {((safePage - 1) * (pageSize === 'all' ? filteredItems.length : pageSize) + 1).toLocaleString()}
                </strong>
                –
                <strong className="text-slate-900">
                  {Math.min(
                    safePage * (pageSize === 'all' ? filteredItems.length : pageSize),
                    filteredItems.length
                  ).toLocaleString()}
                </strong>{' '}
                of <strong className="text-slate-900">{filteredItems.length.toLocaleString()}</strong>
                {searchQuery ? ` matching videos (${realTotal.toLocaleString()} total)` : ` of ${realTotal.toLocaleString()} total videos`}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs text-slate-600">
                  <span>Show:</span>
                  <select
                    aria-label="Items per page"
                    value={pageSize}
                    onChange={(e) => {
                      const val = e.target.value === 'all' ? 'all' : Number(e.target.value);
                      setPageSize(val);
                      setCurrentPage(1);
                    }}
                    className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-700 focus:border-red-600 focus:outline-none"
                  >
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                    <option value={250}>250</option>
                    <option value={500}>500</option>
                    <option value="all">All ({filteredItems.length.toLocaleString()})</option>
                  </select>
                </label>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Prev
                  </button>

                  <span className="px-2 text-xs text-slate-700">
                    Page <strong className="font-semibold">{safePage}</strong> of{' '}
                    <strong className="font-semibold">{totalPages}</strong>
                  </span>

                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <MoveVideosModal
        isOpen={Boolean(pendingMoveItems)}
        itemsToMove={pendingMoveItems || []}
        sourcePlaylist={selectedPlaylist}
        destinationOptions={destinationOptions}
        initialDestinationId={effectiveTargetId}
        autoCleanupEmptySource={autoCleanupEmptySource}
        totalSourceItemsCount={items.length}
        quotaUsage={quotaUsage}
        isBusy={isBusy}
        onCreatePlaylist={onCreatePlaylist}
        onConfirm={handleConfirmMove}
        onCancel={() => setPendingMoveItems(null)}
      />

      {(() => {
        const removeCost = estimateRemoveVideosCost(
          selectedPlaylist,
          pendingRemoveItems?.length ?? 0,
          autoCleanupEmptySource,
          items.length
        );
        return (
          <ConfirmModal
            isOpen={Boolean(pendingRemoveItems)}
            title={removeCost.title}
            description={removeCost.description}
            items={pendingRemoveItems?.map((v) => v.title) || []}
            confirmLabel={removeCost.confirmLabel || 'Remove from Playlist'}
            apiCost={removeCost}
            quotaUsage={quotaUsage}
            isDestructive
            isBusy={isBusy}
            onConfirm={handleConfirmRemove}
            onCancel={() => setPendingRemoveItems(null)}
          />
        );
      })()}

      {(() => {
        const deleteCost = estimateDeleteEntirePlaylistCost(selectedPlaylist);
        return (
          <>
            <ConfirmModal
              isOpen={pendingDeleteEmpty}
              title={`Delete empty playlist "${selectedPlaylist.title}"?`}
              description={
                isLocalPl
                  ? 'This removes the empty local playlist from QueueDay.'
                  : 'This permanently deletes the empty playlist from your YouTube account. This action cannot be undone.'
              }
              items={[selectedPlaylist.title]}
              confirmLabel={
                deleteCost.estimatedUnits > 0
                  ? `Delete Playlist (${deleteCost.estimatedUnits} units)`
                  : 'Delete Playlist'
              }
              apiCost={deleteCost}
              quotaUsage={quotaUsage}
              isDestructive
              isBusy={isBusy}
              onConfirm={handleConfirmDeleteEmpty}
              onCancel={() => setPendingDeleteEmpty(false)}
            />

            <ConfirmModal
              isOpen={pendingDeleteEntire}
              title={deleteCost.title}
              description={deleteCost.description}
              items={[selectedPlaylist.title]}
              confirmLabel={deleteCost.confirmLabel || 'Delete Entire Playlist'}
              apiCost={deleteCost}
              quotaUsage={quotaUsage}
              isDestructive
              isBusy={isBusy}
              onConfirm={async () => {
                await onDeleteEntirePlaylist(selectedPlaylist.id);
                setPendingDeleteEntire(false);
              }}
              onCancel={() => setPendingDeleteEntire(false)}
            />
          </>
        );
      })()}
    </div>
  );
}
