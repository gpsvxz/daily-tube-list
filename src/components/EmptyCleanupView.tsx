import { useMemo, useState } from 'react';
import { CheckSquare, FolderOpen, RefreshCw, Square, Trash2 } from 'lucide-react';
import { estimateDeleteEmptyPlaylistsCost } from '../lib/apiCost';
import type { QuotaUsageSummary, StorageMode, YouTubePlaylistSummary } from '../types';
import { ConfirmModal } from './ConfirmModal';

interface EmptyCleanupViewProps {
  playlists: YouTubePlaylistSummary[];
  storageMode?: StorageMode;
  quotaUsage?: QuotaUsageSummary | null;
  isLoading: boolean;
  isDeleting: boolean;
  onRefresh: () => void;
  onDeleteEmptyPlaylists: (playlistIds: string[]) => Promise<void>;
}

export function EmptyCleanupView({
  playlists,
  storageMode = 'local',
  quotaUsage = null,
  isLoading,
  isDeleting,
  onRefresh,
  onDeleteEmptyPlaylists,
}: EmptyCleanupViewProps) {
  const emptyPlaylists = useMemo(
    () => playlists.filter((p) => p.itemCount === 0),
    [playlists]
  );

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const validSelectedIds = useMemo(
    () => selectedIds.filter((id) => emptyPlaylists.some((p) => p.id === id)),
    [selectedIds, emptyPlaylists]
  );

  const allSelected =
    emptyPlaylists.length > 0 && validSelectedIds.length === emptyPlaylists.length;

  const toggleAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(emptyPlaylists.map((p) => p.id));
    }
  };

  const toggleOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const selectedPlaylists = useMemo(
    () => emptyPlaylists.filter((p) => validSelectedIds.includes(p.id)),
    [emptyPlaylists, validSelectedIds]
  );
  const selectedTitles = selectedPlaylists.map((p) => p.title);
  const deleteApiCost = useMemo(
    () => estimateDeleteEmptyPlaylistsCost(selectedPlaylists, playlists),
    [selectedPlaylists, playlists]
  );

  const handleConfirmedDelete = async () => {
    await onDeleteEmptyPlaylists(validSelectedIds);
    setSelectedIds([]);
    setConfirmOpen(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Empty Playlist Cleanup
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Zero-video playlists detected across your{' '}
            {storageMode === 'local' ? 'Local Queues' : 'YouTube account'}. Playlists with 1 or
            more videos are never eligible for removal here.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
            Scan Playlists
          </button>

          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            disabled={validSelectedIds.length === 0 || isDeleting}
            className="inline-flex h-10 items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-red-600 disabled:opacity-40"
          >
            <Trash2 className="h-4 w-4" />
            Delete Empty ({validSelectedIds.length})
          </button>
        </div>
      </div>

      {emptyPlaylists.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <FolderOpen className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-slate-900">
            No Empty Playlists Found
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600">
            All {playlists.length} playlists in your{' '}
            {storageMode === 'local' ? 'Local Queues' : 'YouTube account'} currently contain
            videos. Empty playlists will appear here automatically after you finish watching and
            moving all items out of a daily playlist.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3">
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
                  ? `Deselect all ${emptyPlaylists.length} empty playlists`
                  : `Select all ${emptyPlaylists.length} empty playlists`}
              </span>
            </button>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {validSelectedIds.length} selected
            </span>
          </div>

          <ul className="divide-y divide-slate-200">
            {emptyPlaylists.map((pl) => {
              const checked = validSelectedIds.includes(pl.id);
              const createdDate = pl.publishedAt
                ? new Date(pl.publishedAt).toLocaleDateString()
                : 'Unknown date';

              return (
                <li
                  key={pl.id}
                  className="flex items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-slate-50"
                >
                  <button
                    type="button"
                    onClick={() => toggleOne(pl.id)}
                    className="flex min-w-0 flex-1 items-center gap-4 text-left"
                  >
                    {checked ? (
                      <CheckSquare className="h-4 w-4 shrink-0 text-red-600" />
                    ) : (
                      <Square className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">{pl.title}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        <span className="font-mono tabular-nums">0 videos</span>
                        <span className="mx-1.5" aria-hidden="true">
                          ·
                        </span>
                        <span className="capitalize">{pl.privacyStatus}</span>
                        <span className="mx-1.5" aria-hidden="true">
                          ·
                        </span>
                        <span>Created {createdDate}</span>
                        {pl.isDailyGenerated && (
                          <>
                            <span className="mx-1.5" aria-hidden="true">
                              ·
                            </span>
                            <span>Daily Digest</span>
                          </>
                        )}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedIds([pl.id]);
                      setConfirmOpen(true);
                    }}
                    disabled={isDeleting}
                    className="h-9 whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-red-600 transition-colors hover:border-red-200 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <ConfirmModal
        isOpen={confirmOpen}
        title={deleteApiCost.title}
        description={deleteApiCost.description}
        items={selectedTitles}
        confirmLabel={
          deleteApiCost.confirmLabel ||
          `Delete ${selectedTitles.length} Playlist${selectedTitles.length === 1 ? '' : 's'}`
        }
        apiCost={deleteApiCost}
        quotaUsage={quotaUsage}
        isDestructive
        isBusy={isDeleting}
        onConfirm={handleConfirmedDelete}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
