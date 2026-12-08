import type { YouTubePlaylistSummary } from '../types';

export type PlaylistSortOption =
  | 'default'
  | 'title_asc'
  | 'title_desc'
  | 'newest_updated'
  | 'oldest_updated'
  | 'newest_created'
  | 'oldest_created'
  | 'most_videos'
  | 'fewest_videos'
  | 'local_first'
  | 'youtube_first';

export const PLAYLIST_SORT_OPTIONS: Array<{ value: PlaylistSortOption; label: string }> = [
  { value: 'default', label: 'Default (Pinned + Sync)' },
  { value: 'title_asc', label: 'Alphabetical (A–Z)' },
  { value: 'title_desc', label: 'Alphabetical (Z–A)' },
  { value: 'newest_updated', label: 'Newest updated' },
  { value: 'oldest_updated', label: 'Oldest updated' },
  { value: 'newest_created', label: 'Newest created' },
  { value: 'oldest_created', label: 'Oldest created' },
  { value: 'most_videos', label: 'Most videos' },
  { value: 'fewest_videos', label: 'Fewest videos' },
  { value: 'local_first', label: 'Local queues first' },
  { value: 'youtube_first', label: 'YouTube playlists first' },
];

export function isValidPlaylistSortOption(value: string | null): value is PlaylistSortOption {
  return PLAYLIST_SORT_OPTIONS.some((opt) => opt.value === value);
}

function safeTimestamp(iso?: string): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function getUpdatedTimestamp(pl: YouTubePlaylistSummary): number {
  return Math.max(safeTimestamp(pl.updatedAt), safeTimestamp(pl.publishedAt));
}

function getCreatedTimestamp(pl: YouTubePlaylistSummary): number {
  return safeTimestamp(pl.publishedAt) || safeTimestamp(pl.updatedAt);
}

function isLocalSource(pl: YouTubePlaylistSummary): boolean {
  return (
    pl.storageSource === 'local' ||
    pl.id.startsWith('loc_') ||
    pl.id.startsWith('local_')
  );
}

export function sortPlaylists(
  playlists: YouTubePlaylistSummary[],
  sortBy: PlaylistSortOption,
  pinnedPlaylistIds: string[] = []
): YouTubePlaylistSummary[] {
  if (sortBy === 'default') {
    return [...playlists];
  }

  const pinnedSet = new Set(pinnedPlaylistIds);
  const originalIdx = new Map(playlists.map((p, idx) => [p.id, idx]));

  const copy = [...playlists];
  copy.sort((a, b) => {
    const aPinned = pinnedSet.has(a.id);
    const bPinned = pinnedSet.has(b.id);
    if (aPinned && !bPinned) return -1;
    if (!aPinned && bPinned) return 1;

    let diff = 0;
    switch (sortBy) {
      case 'title_asc':
        diff = a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
        break;
      case 'title_desc':
        diff = b.title.localeCompare(a.title, undefined, { sensitivity: 'base', numeric: true });
        break;
      case 'newest_updated':
        diff = getUpdatedTimestamp(b) - getUpdatedTimestamp(a);
        break;
      case 'oldest_updated':
        diff = getUpdatedTimestamp(a) - getUpdatedTimestamp(b);
        break;
      case 'newest_created':
        diff = getCreatedTimestamp(b) - getCreatedTimestamp(a);
        break;
      case 'oldest_created':
        diff = getCreatedTimestamp(a) - getCreatedTimestamp(b);
        break;
      case 'most_videos':
        diff = (b.itemCount ?? 0) - (a.itemCount ?? 0);
        break;
      case 'fewest_videos':
        diff = (a.itemCount ?? 0) - (b.itemCount ?? 0);
        break;
      case 'local_first': {
        const aLocal = isLocalSource(a) ? 0 : 1;
        const bLocal = isLocalSource(b) ? 0 : 1;
        diff = aLocal - bLocal;
        if (diff === 0) {
          diff = a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
        }
        break;
      }
      case 'youtube_first': {
        const aYt = isLocalSource(a) ? 1 : 0;
        const bYt = isLocalSource(b) ? 1 : 0;
        diff = aYt - bYt;
        if (diff === 0) {
          diff = a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
        }
        break;
      }
    }

    if (diff !== 0) return diff;
    return (originalIdx.get(a.id) ?? 0) - (originalIdx.get(b.id) ?? 0);
  });

  return copy;
}
