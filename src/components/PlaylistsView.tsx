import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  CheckSquare,
  Film,
  FolderPlus,
  Pin,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import type { StorageMode, YouTubePlaylistSummary, YouTubeVideoItem } from '../types';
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
  isBusy: boolean;
  onChangeTargetPlaylistId: (playlistId: string) => void;
  onSelectPlaylist: (playlistId: string) => void;
  onCreatePlaylist: (title: string) => Promise<YouTubePlaylistSummary | null>;
  onOpenSyncDays: () => void;
  onRefreshItems: () => void;
  onOpenPlayer: (video: YouTubeVideoItem) => void;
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
}

export function PlaylistsView({
  playlists,
  selectedPlaylist,
  items,
  isLoadingItems,
  targetPlaylistId,
  autoCleanupEmptySource,
  pinnedPlaylistIds,
  isBusy,
  onChangeTargetPlaylistId,
  onSelectPlaylist,
  onCreatePlaylist,
  onOpenSyncDays,
  onRefreshItems,
  onOpenPlayer,
  onExportToYouTube,
  onMoveVideos,
  onRemoveVideos,
  onDeleteEmptyPlaylist,
  onTogglePin,
  onDeleteEntirePlaylist,
}: PlaylistsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [creatingArchive, setCreatingArchive] = useState(false);
  const [newArchiveTitle, setNewArchiveTitle] = useState('Watched Archive');
  const [creatingBusy, setCreatingBusy] = useState(false);

  const [pendingMoveItems, setPendingMoveItems] = useState<YouTubeVideoItem[] | null>(null);
  const [pendingRemoveItems, setPendingRemoveItems] = useState<YouTubeVideoItem[] | null>(null);
  const [pendingDeleteEmpty, setPendingDeleteEmpty] = useState(false);
  const [pendingDeleteEntire, setPendingDeleteEntire] = useState(false);

  const destinationOptions = useMemo(
    () => playlists.filter((p) => p.id !== selectedPlaylist?.id),
    [playlists, selectedPlaylist?.id]
  );

  const effectiveTargetId = useMemo(() => {
    if (destinationOptions.some((p) => p.id === targetPlaylistId)) {
      return targetPlaylistId;
    }
    return destinationOptions[0]?.id || '';
  }, [destinationOptions, targetPlaylistId]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (v) =>
        v.title.toLowerCase().includes(q) || v.channelTitle.toLowerCase().includes(q)
    );
  }, [items, searchQuery]);

  const validSelectedItemIds = useMemo(
    () =>
      selectedItemIds.filter((id) => filteredItems.some((item) => item.playlistItemId === id)),
    [selectedItemIds, filteredItems]
  );

  const allSelected =
    filteredItems.length > 0 && validSelectedItemIds.length === filteredItems.length;

  const toggleAll = () => {
    if (allSelected) {
      setSelectedItemIds([]);
    } else {
      setSelectedItemIds(filteredItems.map((i) => i.playlistItemId));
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
        <button
          type="button"
          onClick={onOpenSyncDays}
          className="mt-5 inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50"
        >
          <Calendar className="h-4 w-4 text-red-600" />
          Create for Selected Days
        </button>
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
              {(() => {
                const isLocalPl =
                  selectedPlaylist.storageSource === 'local' ||
                  selectedPlaylist.id.startsWith('loc_') ||
                  selectedPlaylist.id.startsWith('local_');
                return (
                  <span
                    className={`rounded-md px-2 py-0.5 text-xs font-semibold uppercase tracking-wide shrink-0 ${
                      isLocalPl ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                    }`}
                  >
                    {isLocalPl ? 'Local Queue (0 Quota)' : `YouTube Cloud (${selectedPlaylist.privacyStatus})`}
                  </span>
                );
              })()}
            </div>
            <p className="mt-1 text-sm text-slate-500">
              <span className="font-mono tabular-nums">
                {items.length} video{items.length === 1 ? '' : 's'}
              </span>
              {selectedPlaylist.isDailyGenerated && (
                <>
                  <span className="mx-2" aria-hidden="true">
                    ·
                  </span>
                  <span>Daily Subscription Feed</span>
                </>
              )}
            </p>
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
                onClick={() => onOpenPlayer(items[0])}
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
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter videos..."
                className="h-9 w-44 rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
              />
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
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="divide-y divide-slate-100">
            {[1, 2, 3, 4].map((row) => (
              <div key={row} className="flex items-center gap-4 px-5 py-4">
                <div className="h-4 w-4 rounded bg-slate-200" />
                <div className="h-14 w-24 shrink-0 rounded-md bg-slate-200" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-2/3 rounded bg-slate-200" />
                  <div className="h-3 w-1/3 rounded bg-slate-100" />
                </div>
              </div>
            ))}
          </div>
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
          <p className="text-sm font-medium text-slate-700">
            No videos match &ldquo;{searchQuery}&rdquo;.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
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
                  ? `Deselect all (${filteredItems.length})`
                  : `Select all (${filteredItems.length})`}
              </span>
            </button>

            <div className="flex items-center gap-3 text-xs text-slate-500">
              <span className="hidden sm:inline">
                Swipe right to move · Swipe left to remove
              </span>
              <span className="font-mono tabular-nums">
                {validSelectedItemIds.length} selected
              </span>
            </div>
          </div>

          <ul className="divide-y divide-slate-200">
            {filteredItems.map((video) => (
              <SwipeableVideoRow
                key={video.playlistItemId}
                video={video}
                currentPlaylistId={selectedPlaylist.id}
                checked={validSelectedItemIds.includes(video.playlistItemId)}
                hasDestination={destinationOptions.length > 0}
                isBusy={isBusy}
                onToggleSelect={toggleOne}
                onSelectPlaylist={onSelectPlaylist}
                onWatch={onOpenPlayer}
                onRequestMove={(v) => setPendingMoveItems([v])}
                onRequestRemove={(v) => setPendingRemoveItems([v])}
              />
            ))}
          </ul>
        </div>
      )}

      <MoveVideosModal
        isOpen={Boolean(pendingMoveItems)}
        itemsToMove={pendingMoveItems || []}
        sourcePlaylistTitle={selectedPlaylist.title}
        destinationOptions={destinationOptions}
        initialDestinationId={effectiveTargetId}
        autoCleanupEmptySource={autoCleanupEmptySource}
        totalSourceItemsCount={items.length}
        isBusy={isBusy}
        onCreatePlaylist={onCreatePlaylist}
        onConfirm={handleConfirmMove}
        onCancel={() => setPendingMoveItems(null)}
      />

      <ConfirmModal
        isOpen={Boolean(pendingRemoveItems)}
        title={`Remove ${pendingRemoveItems?.length ?? 0} video${
          (pendingRemoveItems?.length ?? 0) === 1 ? '' : 's'
        } from "${selectedPlaylist.title}"?`}
        description={`This removes the selected video(s) from "${selectedPlaylist.title}" without copying them to another playlist.${
          autoCleanupEmptySource &&
          pendingRemoveItems &&
          pendingRemoveItems.length >= items.length
            ? ' Because auto-cleanup is enabled and no videos will remain, the empty playlist will also be deleted.'
            : ''
        }`}
        items={pendingRemoveItems?.map((v) => v.title) || []}
        confirmLabel="Remove from Playlist"
        isDestructive
        isBusy={isBusy}
        onConfirm={handleConfirmRemove}
        onCancel={() => setPendingRemoveItems(null)}
      />

      <ConfirmModal
        isOpen={pendingDeleteEmpty}
        title={`Delete empty playlist "${selectedPlaylist.title}"?`}
        description={
          selectedPlaylist.storageSource === 'local' || selectedPlaylist.id.startsWith('loc_')
            ? 'This removes the empty local playlist from QueueDay.'
            : 'This permanently deletes the empty playlist from your YouTube account. This action cannot be undone.'
        }
        items={[selectedPlaylist.title]}
        confirmLabel="Delete Playlist"
        isDestructive
        isBusy={isBusy}
        onConfirm={handleConfirmDeleteEmpty}
        onCancel={() => setPendingDeleteEmpty(false)}
      />

      <ConfirmModal
        isOpen={pendingDeleteEntire}
        title={`Delete entire playlist "${selectedPlaylist.title}"?`}
        description={
          selectedPlaylist.storageSource === 'local' || selectedPlaylist.id.startsWith('loc_')
            ? 'This removes the local playlist and all its videos from QueueDay.'
            : 'This permanently deletes this playlist and all its videos from your YouTube account. This action cannot be undone.'
        }
        items={[selectedPlaylist.title]}
        confirmLabel="Delete Entire Playlist"
        isDestructive
        isBusy={isBusy}
        onConfirm={async () => {
          await onDeleteEntirePlaylist(selectedPlaylist.id);
          setPendingDeleteEntire(false);
        }}
        onCancel={() => setPendingDeleteEntire(false)}
      />
    </div>
  );
}
