import { useEffect, useState } from 'react';
import { ArrowRight, FolderPlus, Loader2, X } from 'lucide-react';
import type { YouTubePlaylistSummary, YouTubeVideoItem } from '../types';

interface MoveVideosModalProps {
  isOpen: boolean;
  itemsToMove: YouTubeVideoItem[];
  sourcePlaylistTitle: string;
  destinationOptions: YouTubePlaylistSummary[];
  initialDestinationId: string;
  autoCleanupEmptySource: boolean;
  totalSourceItemsCount: number;
  isBusy: boolean;
  onCreatePlaylist: (title: string) => Promise<YouTubePlaylistSummary | null>;
  onConfirm: (destinationPlaylistId: string) => Promise<void>;
  onCancel: () => void;
}

export function MoveVideosModal({
  isOpen,
  itemsToMove,
  sourcePlaylistTitle,
  destinationOptions,
  initialDestinationId,
  autoCleanupEmptySource,
  totalSourceItemsCount,
  isBusy,
  onCreatePlaylist,
  onConfirm,
  onCancel,
}: MoveVideosModalProps) {
  const [selectedDestId, setSelectedDestId] = useState(initialDestinationId);
  const [creatingNew, setCreatingNew] = useState(false);
  const [newTitle, setNewTitle] = useState('Watched Archive');
  const [creatingBusy, setCreatingBusy] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setSelectedDestId(initialDestinationId || destinationOptions[0]?.id || '');
      setCreatingNew(destinationOptions.length === 0);
    }
  }, [isOpen, initialDestinationId, destinationOptions]);

  if (!isOpen || itemsToMove.length === 0) return null;

  const selectedPlaylist = destinationOptions.find((p) => p.id === selectedDestId);
  const willEmptySource =
    autoCleanupEmptySource && itemsToMove.length >= totalSourceItemsCount;

  const handleCreateNew = async () => {
    if (!newTitle.trim()) return;
    setCreatingBusy(true);
    try {
      const created = await onCreatePlaylist(newTitle.trim());
      if (created) {
        setSelectedDestId(created.id);
        setCreatingNew(false);
      }
    } finally {
      setCreatingBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="move-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="move-modal-title"
              className="font-display text-lg font-semibold text-slate-900"
            >
              Move {itemsToMove.length} video{itemsToMove.length === 1 ? '' : 's'} to another
              playlist
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Choose the destination playlist below. The video{itemsToMove.length === 1 ? '' : 's'}{' '}
              will be added there and removed from &ldquo;{sourcePlaylistTitle}&rdquo;.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close move dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Destination Playlist Picker */}
        <div className="mt-5 space-y-3">
          <div className="flex items-center justify-between">
            <label
              htmlFor="move-modal-target"
              className="text-xs font-semibold text-slate-700"
            >
              Destination Playlist
            </label>
            <button
              type="button"
              onClick={() => setCreatingNew((v) => !v)}
              className="inline-flex items-center gap-1 text-xs font-medium text-red-600 hover:text-red-700"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              {creatingNew ? 'Choose Existing' : 'Create New Playlist'}
            </button>
          </div>

          {creatingNew ? (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="New destination playlist title..."
                className="h-10 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCreateNew}
                disabled={creatingBusy || !newTitle.trim()}
                className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {creatingBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Create
              </button>
            </div>
          ) : (
            <select
              id="move-modal-target"
              value={selectedDestId}
              onChange={(e) => setSelectedDestId(e.target.value)}
              className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
            >
              {destinationOptions.map((pl) => {
                const isPlLocal = pl.storageSource === 'local' || pl.id.startsWith('local_');
                return (
                  <option key={pl.id} value={pl.id}>
                    {isPlLocal ? '[Local] ' : '[YouTube] '} {pl.title} ({pl.itemCount} videos)
                  </option>
                );
              })}
            </select>
          )}
        </div>

        {/* Affected Video List */}
        <div className="mt-4 max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="mb-1.5 text-xs font-medium text-slate-500">
            Selected video{itemsToMove.length === 1 ? '' : 's'} ({itemsToMove.length})
          </p>
          <ul className="space-y-1 text-sm text-slate-800">
            {itemsToMove.map((item) => (
              <li key={item.playlistItemId} className="truncate font-medium">
                · {item.title}
              </li>
            ))}
          </ul>
        </div>

        {willEmptySource && (
          <p className="mt-3 text-xs font-medium text-amber-800">
            Auto-cleanup is enabled: because no videos will remain in &ldquo;{sourcePlaylistTitle}
            &rdquo;, the empty source playlist will also be deleted.
          </p>
        )}

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            className="h-10 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!selectedDestId || isBusy || creatingNew}
            onClick={() => void onConfirm(selectedDestId)}
            className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-40"
          >
            {isBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowRight className="h-4 w-4" />
            )}
            Move to {selectedPlaylist ? `"${selectedPlaylist.title}"` : 'Playlist'}
          </button>
        </div>
      </div>
    </div>
  );
}
